import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { apiFetch } from "../../api/client";
import type { DesignMatch, DesignPlan, MachineOut, MaterialOut, OrderLineOut, StatedMaterial, StatedMaterials, StockChoice } from "../../api/types";
import { formatNumber, typedNumber } from "../../components/format";
import { useCan } from "../../components/roles";
import { QueryState } from "../../components/QueryState";
import { isDiameter, sizeText, specificationFromCode } from "../../components/material-size";
import { Select } from "../../components/Select";
import { StatedMaterialNotes } from "./StatedMaterialNotes";
import { errorText, serverText } from "../../components/server-text";
import { useText } from "../../i18n/locale";
import { nameText } from "../../i18n/names";
import type { ShownDrawing } from "./po-sheet";

const notes = [
  ["manufacturing_steps", "Manufacturing steps"],
  ["tooling", "Tooling or fixtures"],
  ["tolerances", "Critical tolerances"],
  ["finishes", "Finishes"],
  ["inspection", "Inspection requirements"],
  ["missing_information", "Missing information"],
  ["proposed_changes", "Proposed changes"],
] as const;

const GRADES = ["A", "B", "C"];
const AUTOSAVE_MILLISECONDS = 2000;

/** "100 x 50 x 10" <-> ["100", "50", "10"]: length, width, thickness in mm. */
export function sizeParts(size: string): [string, string, string] {
  const parts = size.split(/\s*[x×*]\s*/i).map((part) => part.replace(/[^0-9.]/g, ""));
  return [parts[0] ?? "", parts[1] ?? "", parts[2] ?? ""];
}
export function joinSize(parts: string[]): string {
  const kept = parts.map((part) => part.trim());
  while (kept.length && !kept[kept.length - 1]) kept.pop();  // drop empty boxes at the end only, so positions stay
  return kept.join(" x ");
}

/** "Rev B", "Revision: b" and "B" are the same revision. Keep in step with normalized_revision in design.py. */
export function revisionCode(revision?: string | null): string {
  return (revision ?? "").trim().toUpperCase().replace(/^REV(?:ISION)?(?:[\s.:#-]+(?=\S)|(?=[A-Z0-9]{1,2}$))/, "");
}

/** What is already known goes in by itself: the revision confirmed in PO review, and the grade and size in each
 *  material code. Nothing a person entered is replaced. */
function withKnownFields(plan: DesignPlan, confirmedRevision: string): DesignPlan {
  return {
    ...plan,
    drawing_revision: plan.drawing_revision?.trim() ? plan.drawing_revision : confirmedRevision,
    materials: plan.materials.map((row) => {
      const known = specificationFromCode(row.code);
      return { ...row, grade: row.grade || known.grade, size: row.size || known.size };
    }),
  };
}

/** A drawing that agrees with the material can say more than its code, such as the temper (6061-T6). It replaces only
 *  empty boxes and values that came from the code. */
function withDrawingMaterial(plan: DesignPlan, items: StatedMaterial[]): DesignPlan {
  const known = new Map(items.filter((item) => item.source === "drawing" && item.status === "match")
    .flatMap((item) => item.saved.map((row) => [row.material_id, row] as const)));
  return {
    ...plan,
    materials: plan.materials.map((row) => {
      const printed = known.get(row.material_id);
      if (!printed) return row;
      const code = specificationFromCode(row.code);
      return {
        ...row,
        grade: !row.grade || row.grade === code.grade ? printed.grade : row.grade,
        size: !row.size || row.size === code.size ? printed.size : row.size,
      };
    }),
  };
}

/** "Before completing DFM: a; b." -> ["a", "b"], so each problem gets its own line. */
function problemList(message: string): string[] | null {
  const prefix = "Before completing DFM: ";
  return message.startsWith(prefix) ? message.slice(prefix.length).replace(/\.$/, "").split("; ") : null;
}

interface Drawing {
  id: string;
  name: string;
}

function matchKey(match: DesignMatch): string {
  return `${match.source_order_id}:${match.drawing_id}`;
}

function PreviousDfm({ orderId, matches, canDecide, onStartNew, onDecision, onDrawing, onOpenFile }: {
  orderId: string; matches: DesignMatch[]; canDecide: boolean; onStartNew?: () => void; onDecision?: () => void;
  onDrawing: (drawing: ShownDrawing) => void; onOpenFile?: () => void;
}) {
  const t = useText();
  const client = useQueryClient();
  const choiceId = useId();
  const [selected, setSelected] = useState<string | null>(null);
  const [shownId, setShownId] = useState<string | null>(null);
  const chosen = matches.length === 1 ? matches[0] : matches.find((item) => matchKey(item) === selected);
  const shown = matches.find((item) => matchKey(item) === shownId) ?? matches[0];
  useEffect(() => {
    onDrawing({
      name: shown.file_name, revision: shown.revision,
      path: `/orders/${orderId}/design/reuse/drawing?${new URLSearchParams({ drawing_id: shown.drawing_id, source_order_id: shown.source_order_id })}`,
    });
  }, [orderId, shown.drawing_id, shown.source_order_id, shown.file_name, shown.revision, onDrawing]);
  const decide = useMutation({
    mutationFn: (reuse: boolean) => {
      const match = chosen ?? matches[0];
      return apiFetch(`/orders/${orderId}/design/reuse`, {
        method: "POST", body: { reuse, drawing_id: match.drawing_id, source_order_id: match.source_order_id },
      });
    },
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["orders"] });
      onDecision?.();
    },
  });
  return <section className="stack" aria-label={t("Previous DFM")}>
    <ul className="dfm-matches" aria-label={t("Previous drawings")}>
      {matches.map((item) => {
        const key = matchKey(item);
        const description = <span className="dfm-match-text">
          <strong>{item.file_name}</strong>
          <span className="small muted">{t("Revision {revision}", { revision: item.revision })} · {item.source_order_number}</span>
        </span>;
        return <li className="dfm-match" key={key} data-selected={chosen === item || undefined}>
          {canDecide && matches.length > 1 ? <label className="dfm-match-choice">
            <input type="radio" name={choiceId} checked={chosen === item} disabled={decide.isPending}
              onChange={() => { setSelected(key); setShownId(key); }} />
            {description}
          </label> : description}
          <button type="button" className="button button-small" aria-pressed={matches.length > 1 ? shown === item : undefined}
            aria-label={t("Preview {drawing}", { drawing: item.file_name })}
            onClick={() => { setShownId(key); onOpenFile?.(); }}>{t("Preview")}</button>
        </li>;
      })}
    </ul>
    {canDecide ? <>
      <div className="row" role="group" aria-label={t("Previous DFM")} data-guide="dfm-choice">
        <button type="button" className="button button-primary" disabled={!chosen || decide.isPending} onClick={() => decide.mutate(true)}>
          {t("Reuse design")}
        </button>
        <button type="button" className="button" disabled={decide.isPending}
          onClick={() => onStartNew ? onStartNew() : decide.mutate(false)}>
          {t("Start new DFM")}
        </button>
      </div>
      {decide.isError ? <p className="error-text" role="alert">{errorText(decide.error)}</p> : null}
    </> : null}
  </section>;
}

function Drawings({ orderId, editable, reviewedId, saved, onReview, onDrawing, children }: {
  orderId: string; editable: boolean; reviewedId?: string | null; saved: DesignPlan; onReview: (id: string) => void;
  onDrawing: (drawing: ShownDrawing | null) => void; children: ReactNode;
}) {
  const t = useText();
  const client = useQueryClient();
  const [selected, setSelected] = useState(reviewedId ?? "");
  const path = `/orders/${orderId}/design/drawings`;
  const queryKey = ["orders", orderId, "design-drawings"];
  const drawings = useQuery({ queryKey, queryFn: () => apiFetch<Drawing[]>(path) });
  const upload = useMutation({
    mutationFn: (file: File) => {
      const body = new FormData();
      body.append("file", file);
      return apiFetch<Drawing>(path, { method: "POST", body });
    },
    onSuccess: (drawing) => {
      setSelected(drawing.id);
      onReview(drawing.id);
      return client.invalidateQueries({ queryKey: ["orders", orderId] });
    },
  });
  const files = drawings.data ?? [];
  const file = files.find((item) => item.id === selected) ?? files[0];
  const shownRevision = file && file.id === saved.drawing_id ? saved.drawing_revision : null; // it was read from that drawing only
  useEffect(() => {
    onDrawing(file ? { path: `${path}/${file.id}`, name: file.name, revision: shownRevision } : null);
  }, [path, file?.id, file?.name, shownRevision, onDrawing]);
  return (
    <section className="stack dfm-drawing" aria-label={t("Drawing")}>
      <div className="dfm-drawing-controls">
        <h3>{t("Drawing")}</h3>
        {editable ? <label className="button button-small dfm-upload" data-guide="field:upload-drawing">
          {t(upload.isPending ? "Uploading…" : "Upload drawing")}
          <input type="file" className="visually-hidden" accept=".pdf,.png,.jpg,.jpeg" disabled={upload.isPending}
            onChange={(event) => {
              const chosen = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (chosen) upload.mutate(chosen);
            }} />
        </label> : null}
      </div>
      {upload.isError ? <p className="error-text" role="alert">{errorText(upload.error)}</p> : null}
      <QueryState query={drawings} rows={1}>{() => file ? (
        <div className="dfm-drawing-controls">
          {files.length > 1 ? <Select aria-label={t("Drawing")} value={file.id} onChange={(event) => setSelected(event.target.value)}>
            {files.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </Select> : <strong className="dfm-match-text">{file.name}</strong>}
          {editable ? <button className="button button-small" type="button" disabled={reviewedId === file.id} onClick={() => onReview(file.id)}>
            {t(reviewedId === file.id ? "Drawing selected" : "Select for review")}
          </button> : null}
        </div>
      ) : <p className="muted dfm-drawing-empty">{t("No drawings attached.")}</p>}</QueryState>
      {children}
    </section>
  );
}

/** For an order without a design record: what was ordered, so the step still helps. */
export function NoDesign({ lines, skipped }: { lines: OrderLineOut[]; skipped?: boolean }) {
  const t = useText();
  return <section className="stack" aria-label={t("Parts on this order")}>
    {skipped ? <p className="muted dfm-drawing-empty">{t("It went on from PO review without a design review. The purchase order is shown here instead.")}</p> : null}
    <h3 className="dfm-heading">{t("Parts on this order")}</h3>
    <table className="field-table">
      <thead><tr><th>{t("Part")}</th><th>{t("Rev")}</th><th className="align-right">{t("Quantity")}</th></tr></thead>
      <tbody>{lines.map((line) => <tr key={line.id}>
        <td>{line.part_number_text ?? "—"}</td><td>{line.revision_text ?? "—"}</td><td className="align-right">{formatNumber(line.quantity)}</td>
      </tr>)}</tbody>
    </table>
  </section>;
}

function DesignForm({ orderId, initial, lines, editable, reusing, onDrawing }: {
  orderId: string; initial: DesignPlan; lines: OrderLineOut[]; editable: boolean; reusing: boolean; onDrawing: (drawing: ShownDrawing | null) => void;
}) {
  const t = useText();
  const queryClient = useQueryClient();
  const revisions = [...new Set(lines.map((line) => revisionCode(line.revision_text)).filter(Boolean))];
  const confirmedRevision = revisions.length === 1 ? revisions[0] : "";
  const [firstPlan] = useState(() => editable ? withKnownFields(initial, confirmedRevision) : initial);
  const [plan, setPlan] = useState(firstPlan);
  const parts = [...new Map(lines.filter((line) => line.part_id).map((line) => [
    line.part_id!, line.part_number_text ?? line.part_id!,
  ])).entries()];
  const [partId, setPartId] = useState(parts[0]?.[0] ?? "");
  const [materialId, setMaterialId] = useState("");
  const catalog = useQuery({
    queryKey: ["materials"],
    queryFn: () => apiFetch<MaterialOut[]>("/materials"),
    enabled: editable,
  });
  const availableMaterials = (catalog.data ?? []).filter((item) => !plan.materials.some((row) => row.material_id === item.id));
  const machines = useQuery({ queryKey: ["machines"], queryFn: () => apiFetch<MachineOut[]>("/machines"), enabled: editable });
  const machineTypes = new Map<string, string[]>();
  for (const machine of machines.data ?? []) machineTypes.set(machine.machine_type, [...(machineTypes.get(machine.machine_type) ?? []), machine.code]);
  const [editor] = useState(() => crypto.randomUUID()); // tells this window's saves from another window's
  // Drafts save themselves shortly after typing stops, so leaving the page loses nothing.
  const lastSaved = useRef(JSON.stringify(firstPlan));
  const autosave = useMutation({
    mutationFn: (draft: DesignPlan) => apiFetch<DesignPlan>(`/orders/${orderId}/design`, {
      method: "PATCH", body: { ...draft, complete: false, editor },
    }),
    onSuccess: (record, draft) => {
      lastSaved.current = JSON.stringify(draft);
      queryClient.setQueryData(["orders", orderId, "design"], record);
    },
  });
  useEffect(() => {
    if (!editable || JSON.stringify(plan) === lastSaved.current) return;
    const timer = setTimeout(() => autosave.mutate(plan), AUTOSAVE_MILLISECONDS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan, editable]);
  // Leaving the page before the timer runs saves the last words too.
  const unsaved = useRef<DesignPlan | null>(null);
  unsaved.current = editable && JSON.stringify(plan) !== lastSaved.current ? plan : null;
  useEffect(() => () => { if (unsaved.current) autosave.mutate(unsaved.current); },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []);
  const save = useMutation({
    mutationFn: (complete: boolean) => apiFetch<DesignPlan>(`/orders/${orderId}/design`, {
      method: "PATCH", body: { ...plan, complete, editor },
    }),
    onSuccess: (record) => {
      lastSaved.current = JSON.stringify(record);
      setPlan(record);
      queryClient.setQueryData(["orders", orderId, "design"], record);
      void queryClient.invalidateQueries({ queryKey: ["orders"] });
    },
    onError: () => {
      if (!revisionMismatch) return;
      void queryClient.invalidateQueries({ queryKey: ["orders", orderId, "guide"] });  // Ping names the same reason
      revisionBox.current?.scrollIntoView?.({ block: "center" });
      revisionBox.current?.focus({ preventScroll: true });
    },
  });
  // The material as the customer printed it. Only reading a new drawing uses AI, and the server does that once per file.
  // A reused drawing belongs to another order, so only the PO is compared then.
  const drawingId = reusing ? "" : plan.drawing_id ?? "";
  const statedKey = (id: string) => ["orders", orderId, "stated-materials", id];
  const stated = useQuery({
    queryKey: statedKey(drawingId),
    queryFn: () => apiFetch<StatedMaterials>(`/orders/${orderId}/design/stated-materials${drawingId ? `?drawing_id=${drawingId}` : ""}`),
    enabled: editable || reusing,
  });
  const readDrawing = useMutation({
    mutationFn: (id: string) => apiFetch<StatedMaterials>(`/orders/${orderId}/design/drawings/${id}/read-material`, { method: "POST" }),
    onSuccess: (result, id) => {
      queryClient.setQueryData(statedKey(id), result);
      setPlan((current) => current.drawing_id === id ? withDrawingMaterial(current, result.items) : current);
    },
  });
  function reviewDrawing(drawing_id: string) {
    if (plan.drawing_id === drawing_id) return;
    setPlan((current) => ({ ...current, drawing_id, drawing_revision: confirmedRevision, drawings_reviewed: false }));
    readDrawing.mutate(drawing_id);
  }
  function applyStated(item: StatedMaterial, choice: StockChoice) {
    const savedIds = item.saved.map((row) => row.material_id);
    const at = plan.materials.findIndex((row) => savedIds.includes(row.material_id));
    // Metres stay the same for another alloy; kilograms do not, so a person enters that quantity.
    const quantity = at < 0 ? "1" : plan.materials[at].unit === choice.unit && choice.unit !== "kg" ? plan.materials[at].quantity : "";
    const row = { ...choice, quantity };
    setPlan({ ...plan, materials: at < 0 ? [...plan.materials, row] : plan.materials.map((old, index) => index === at ? row : old) });
  }
  function addStep() {
    const part = parts.find(([id]) => id === partId);
    if (!part) return;
    const nextStep = 1 + Math.max(0, ...plan.routes.filter((row) => row.part_id === partId).map((row) => row.step_number));
    setPlan({ ...plan, routes: [...plan.routes, {
      part_id: partId, part_number: part[1], step_number: nextStep, machine_type: "",
      setup_minutes: 0, cycle_seconds_per_part: "0",
    }] });
  }
  function addMaterial() {
    const material = availableMaterials.find((row) => row.id === materialId);
    if (!material) return;
    setPlan({ ...plan, materials: [...plan.materials, {
      material_id: material.id, code: material.code, unit: material.unit, ...specificationFromCode(material.code), quantity: "1",
    }] });
    setMaterialId("");
  }
  const record = editable ? plan : initial;
  const revisionHintId = useId();
  const revisionBox = useRef<HTMLInputElement>(null);
  const enteredRevision = revisionCode(record.drawing_revision);
  const revisionMismatch = Boolean(confirmedRevision && enteredRevision && enteredRevision !== confirmedRevision);
  const showMismatch = save.isError && revisionMismatch;
  const problems = save.isError ? problemList(save.error.message) : null;
  const draftStatus = autosave.isPending || (save.isPending && !save.variables) ? t("Saving draft…")
    : autosave.isError && !(save.isSuccess && !save.variables) ? t("Draft not saved: {error}", { error: errorText(autosave.error) })
    : autosave.isSuccess || (save.isSuccess && !save.variables) ? t("Draft saved") : "";

  function check(key: "drawings_reviewed" | "missing_resolved" | "customer_approved", label: string) {
    return <label className="dfm-check">
      <input type="checkbox" checked={record[key]} disabled={!editable}
        onChange={(event) => setPlan({ ...plan, [key]: event.target.checked })} />
      {t(label)}
    </label>;
  }

  return (
    <div className="stack dfm-form" data-editable={editable || undefined}>
          <Drawings orderId={orderId} editable={editable} reviewedId={record.drawing_id} saved={initial} onDrawing={onDrawing}
            onReview={reviewDrawing}>
            <div className="dfm-review-fields">
              <label className="field" data-guide="design-revision">
                {t("Revision")}
                <input ref={revisionBox} aria-invalid={showMismatch || undefined} value={record.drawing_revision ?? ""} readOnly={!editable} maxLength={200}
                  aria-describedby={editable ? revisionHintId : undefined}
                  onChange={(event) => setPlan({ ...plan, drawing_revision: event.target.value })} />
              </label>
              {editable && <small className={showMismatch ? "error-text" : "muted"} id={revisionHintId}>
                {showMismatch ? t("PO review confirmed revision {revision}. Check the drawing, then correct this box or upload the right drawing.", { revision: confirmedRevision })
                  : confirmedRevision && enteredRevision === confirmedRevision
                  ? t("PO review confirmed revision {revision}. Check that the drawing shows the same.", { revision: confirmedRevision })
                  : confirmedRevision ? t("Match PO review revision {revision}.", { revision: confirmedRevision })
                  : t("Enter the revision shown on the drawing.")}
              </small>}
            </div>
            {check("drawings_reviewed", "I reviewed the drawings and specifications")}
          </Drawings>
          <div className="grid-2 dfm-section">
            {notes.filter(([key]) => editable || record[key]).map(([key, label]) => (
              <div className="dfm-note" key={key}>
                <label className="field">
                  <span>{t(label)}</span>
                  <textarea value={record[key]} rows={2} readOnly={!editable} maxLength={4000}
                    onChange={(event) => setPlan({ ...plan, [key]: event.target.value })} />
                </label>
                {key === "missing_information" && check("missing_resolved", "Missing information has been resolved")}
                {key === "proposed_changes" && check("customer_approved", "Customer approval has been recorded")}
              </div>
            ))}
          </div>
      <section className="stack dfm-section" aria-label={t("Routing")}>
        <h3>{t("Routing")}</h3>
        <div className="table-scroll dfm-table-scroll">
          <table className="field-table">
            <thead><tr>
              <th>{t("Part and step")}</th><th>{t("Machine type")}</th>
              <th>{t("Setup (minutes)")}</th><th>{t("Cycle (seconds per part)")}</th>
              {editable ? <th><span className="visually-hidden">{t("Actions")}</span></th> : null}
            </tr></thead>
            <tbody>
              {record.routes.map((route, index) => (
                <tr key={`${route.part_id}:${route.step_number}`}>
                  <th scope="row">{route.part_number} · {route.step_number}</th>
                  {([
                    ["machine_type", "Machine type"], ["setup_minutes", "Setup (minutes)"],
                    ["cycle_seconds_per_part", "Cycle (seconds per part)"],
                  ] as const).map(([key, label]) => (
                    <td key={key}>{editable && key === "machine_type" ? (
                      <Select aria-label={`${route.part_number} ${route.step_number} ${t(label)}`} value={route.machine_type}
                        onChange={(event) => setPlan({ ...plan, routes: plan.routes.map((item, i) => i === index ? { ...item, machine_type: event.target.value } : item) })}>
                        <option value="">{t("Choose a machine type")}</option>
                        {route.machine_type && !machineTypes.has(route.machine_type)
                          ? <option value={route.machine_type}>{route.machine_type} ({t("not on the floor")})</option> : null}
                        {[...machineTypes].map(([type, codes]) => <option key={type} value={type}>{type} ({codes.join(", ")})</option>)}
                      </Select>
                    ) : editable ? (
                      <input aria-label={`${route.part_number} ${route.step_number} ${t(label)}`}
                        type={key === "setup_minutes" ? "number" : "text"}
                        inputMode={key === "cycle_seconds_per_part" ? "decimal" : undefined}
                        min={key === "setup_minutes" ? 0 : undefined} value={Number.isNaN(route[key]) ? "" : route[key]}
                        aria-invalid={!(typedNumber(String(route[key])) >= 0) || (key === "setup_minutes" && route[key] % 1 !== 0) || undefined}
                        onChange={(event) => {
                          const value = key === "setup_minutes" ? event.target.valueAsNumber : event.target.value;
                          setPlan({ ...plan, routes: plan.routes.map((item, i) => i === index ? { ...item, [key]: value } : item) });
                        }} />
                    ) : route[key]}</td>
                  ))}
                  {editable ? <td><button type="button" className="icon-button" title={t("Remove step")}
                    aria-label={`${t("Remove step")} ${route.part_number} ${route.step_number}`}
                    onClick={() => setPlan({ ...plan, routes: plan.routes.filter((_, i) => i !== index) })}>
                    ×
                  </button></td> : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {editable && parts.length ? <div className="row">
          <Select aria-label={t("Part")} value={partId} onChange={(event) => setPartId(event.target.value)}>
            {parts.map(([id, number]) => <option key={id} value={id}>{number}</option>)}
          </Select>
          <button type="button" className="button" onClick={addStep}>{t("Add step")}</button>
        </div> : null}
      </section>
      <section className="stack dfm-section" aria-label={t("Materials")}>
        <h3>{t("Materials")}</h3>
        <div className="table-scroll dfm-table-scroll">
          <table className="field-table">
            <thead><tr>
              <th>{t("Material")}</th><th>{t("Grade")}</th><th>{t("Size")}</th><th>{t("Quantity")}</th>
              {editable ? <th><span className="visually-hidden">{t("Actions")}</span></th> : null}
            </tr></thead>
            <tbody>
              {record.materials.map((row, index) => (
                <tr key={row.material_id}>
                  <th scope="row">{row.code} ({row.unit})</th>
                  {(["grade", "size", "quantity"] as const).map((key) => (
                    <td key={key}>{editable && key === "grade" ? (
                      <Select aria-label={`${row.code} ${t("Grade")}`} value={row.grade}
                        onChange={(event) => setPlan({ ...plan, materials: plan.materials.map((item, i) => i === index ? { ...item, grade: event.target.value } : item) })}>
                        <option value="">{t("Choose a grade")}</option>
                        {[...new Set([...GRADES, ...(row.grade ? [row.grade] : [])])].map((grade) => <option key={grade} value={grade}>{grade}</option>)}
                      </Select>
                    ) : editable && key === "size" && isDiameter(row.code, row.size) ? (
                      <span className="size-boxes">
                        <span aria-hidden="true">Ø</span>
                        <span className="size-box">
                          <input aria-label={`${row.code} ${t("Diameter (mm)")}`} inputMode="decimal" value={row.size.replace(/[^0-9.]/g, "")}
                            onChange={(event) => {
                              const size = event.target.value.replace(/[^0-9.]/g, "");
                              setPlan({ ...plan, materials: plan.materials.map((item, i) => i === index ? { ...item, size } : item) });
                            }} />
                        </span>
                        <span className="small muted">mm</span>
                      </span>
                    ) : editable && key === "size" ? (
                      <span className="size-boxes">
                        {sizeParts(row.size).map((part, at, all) => (
                          <span key={at} className="size-box">
                            {at > 0 ? <span aria-hidden="true">×</span> : null}
                            <input aria-label={`${row.code} ${t(["Length (mm)", "Width (mm)", "Thickness (mm)"][at])}`}
                              inputMode="decimal" value={part} placeholder={t(["L", "W", "T"][at])}
                              onChange={(event) => {
                                const next = [...all];
                                next[at] = event.target.value.replace(/[^0-9.]/g, "");
                                setPlan({ ...plan, materials: plan.materials.map((item, i) => i === index ? { ...item, size: joinSize(next) } : item) });
                              }} />
                          </span>
                        ))}
                        <span className="small muted">mm</span>
                      </span>
                    ) : editable ? (
                      <input aria-label={`${row.code} ${t(key === "grade" ? "Grade" : key === "size" ? "Size" : "Quantity")}`}
                        inputMode={key === "quantity" ? "decimal" : "text"} value={row[key]}
                        aria-invalid={(key === "quantity" && !(typedNumber(row[key]) > 0)) || undefined}
                        onChange={(event) => {
                          const value = event.target.value;
                          setPlan({ ...plan, materials: plan.materials.map((item, i) =>
                            i === index ? { ...item, [key]: value } : item,
                          ) });
                        }} />
                    ) : key === "size" ? sizeText(row.code, row.size) : row[key]}</td>
                  ))}
                  {editable ? <td><button type="button" className="icon-button" title={t("Remove material")}
                    aria-label={`${t("Remove material")} ${row.code}`}
                    onClick={() => setPlan({ ...plan, materials: plan.materials.filter((_, i) => i !== index) })}>
                    ×
                  </button></td> : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {(editable || reusing) && stated.data?.items.length ? <StatedMaterialNotes items={stated.data.items}
          usedIds={record.materials.map((row) => row.material_id)} onUse={editable ? applyStated : undefined} /> : null}
        {editable && readDrawing.isPending ? <p className="small muted" role="status">{t("Reading the material from the drawing…")}</p>
          : editable && stated.data?.needs_drawing && drawingId && (stated.data.drawing_read
            ? !stated.data.items.some((item) => item.source === "drawing") && <p className="small muted">{t("The drawing does not state a material.")}</p>
            : <div className="row">
              {readDrawing.isError ? <p className="error-text" role="alert">{errorText(readDrawing.error)}</p> : null}
              <button type="button" className="button button-small" onClick={() => readDrawing.mutate(drawingId)}>
                {t(readDrawing.isError ? "Try again" : "Read material from the drawing")}
              </button>
            </div>)}
        {editable && !stated.data?.items.length && record.materials.some((row) => specificationFromCode(row.code).grade)
          ? <small className="muted">{t("Grade and size come from the material code. Check them against the drawing.")}</small> : null}
        {editable && availableMaterials.length ? <div className="row">
          <Select aria-label={t("Material")} value={materialId} onChange={(event) => setMaterialId(event.target.value)}>
            <option value="">{t("Choose an inventory material")}</option>
            {availableMaterials.map((item) => <option key={item.id} value={item.id}>{item.code} · {nameText(item.name)}</option>)}
          </Select>
          <button type="button" className="button" disabled={!materialId} onClick={addMaterial}>{t("Add material")}</button>
        </div> : null}
      </section>
      {save.isError ? (problems ? (
        <ul role="alert" className="error-text dfm-problems" data-testid="dfm-problems">
          {problems.map((problem) => <li key={problem}>{serverText(problem)}</li>)}
        </ul>
      ) : <p role="alert" className="error-text">{errorText(save.error)}</p>) : null}
      {editable ? <div className="row">
        <button type="button" className="button" disabled={save.isPending} onClick={() => save.mutate(false)}>{t("Save draft")}</button>
        <button type="button" className="button button-primary" data-guide="design-complete" disabled={save.isPending} onClick={() => save.mutate(true)}>{t("Continue to Materials")}</button>
        <span className="small muted" role="status" data-testid="dfm-autosave">{draftStatus}</span>
      </div> : null}
    </div>
  );
}

export function DesignReview({ orderId, lines, active, matches, selection, heading, onDrawing, onOpenFile }: {
  orderId: string; lines: OrderLineOut[]; active: boolean; matches: DesignMatch[]; selection?: DesignMatch | null; heading?: ReactNode;
  /** The drawing to show beside the review, and the wish to see its file. */
  onDrawing?: (drawing: ShownDrawing | null) => void; onOpenFile?: () => void;
}) {
  const t = useText();
  const canPlan = useCan("master_data.manage");
  const canApprove = useCan("approvals.decide");
  const canDecide = useCan("orders.review", "approvals.decide", "master_data.manage");
  const client = useQueryClient();
  const [showPrevious, setShowPrevious] = useState(false);
  const [ownDrawing, setOwnDrawing] = useState<ShownDrawing | null>(null);
  const [previousDrawing, setPreviousDrawing] = useState<ShownDrawing | null>(null);
  const editable = active && !selection && (canPlan || canApprove);
  const baseKey = ["orders", orderId, "design"];
  const previous = useQuery({
    queryKey: ["orders", orderId, "previous-designs"],
    queryFn: () => apiFetch<DesignMatch[]>(`/orders/${orderId}/design/reuse/matches`),
    enabled: active && canDecide && !matches.length,
  });
  const query = useQuery({
    queryKey: selection ? [...baseKey, matchKey(selection)] : baseKey,
    queryFn: () => apiFetch<DesignPlan | null>(`/orders/${orderId}/design`),
    enabled: !matches.length,
  });
  const finishReuse = useMutation({
    mutationFn: (useDesign: boolean) => useDesign
      ? apiFetch(`/orders/${orderId}/design/reuse/complete`, { method: "POST" })
      : apiFetch(`/orders/${orderId}/design/reuse`, { method: "POST", body: { reuse: false } }),
    onSuccess: () => client.invalidateQueries({ queryKey: ["orders"] }),
  });
  const savedMatches = active && canDecide ? previous.data ?? [] : [];
  const reviewingPrevious = showPrevious && savedMatches.length > 0;
  const shownDrawing = matches.length || reviewingPrevious ? previousDrawing : ownDrawing;
  useEffect(() => { onDrawing?.(shownDrawing); }, [shownDrawing, onDrawing]);
  useEffect(() => () => onDrawing?.(null), [onDrawing]);
  if (matches.length) return <>{heading}<PreviousDfm orderId={orderId} matches={matches} canDecide={canDecide}
    onDrawing={setPreviousDrawing} onOpenFile={onOpenFile} /></>;
  return <>
    {heading}
    {reviewingPrevious && <PreviousDfm orderId={orderId} matches={savedMatches} canDecide onDrawing={setPreviousDrawing} onOpenFile={onOpenFile}
        onStartNew={selection ? undefined : () => setShowPrevious(false)}
        onDecision={() => setShowPrevious(false)} />}
    <div hidden={reviewingPrevious}>
      <QueryState query={query}>{(plan) => plan ? (
        <section className="stack" aria-label={t("DFM details")}>
          {savedMatches.length > 0 && <div className="row">
            <button type="button" className="button button-small" onClick={() => setShowPrevious(true)}>
              {t("Back to previous designs")}
            </button>
          </div>}
          <DesignForm key={selection ? matchKey(selection) : orderId} orderId={orderId} lines={lines} initial={plan} editable={editable} reusing={active && Boolean(selection)} onDrawing={setOwnDrawing} />
          {selection && canDecide ? <div className="stack">
            <div className="row">
              <button type="button" className="button button-primary" data-guide="design-complete"
                disabled={finishReuse.isPending} onClick={() => finishReuse.mutate(true)}>{t("Continue to Materials")}</button>
              <button type="button" className="button" disabled={finishReuse.isPending}
                onClick={() => finishReuse.mutate(false)}>{t("Start new DFM")}</button>
            </div>
            {finishReuse.isError ? <p className="error-text" role="alert">{errorText(finishReuse.error)}</p> : null}
          </div> : null}
        </section>
      ) : <div className="stack">
        <p className="muted">{t("No DFM record for this order.")}</p>
        <NoDesign lines={lines} />
      </div>}</QueryState>
    </div>
  </>;
}
