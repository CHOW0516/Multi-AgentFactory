import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { apiFetch } from "../../api/client";
import type { DesignMatch, DesignPlan, MachineOut, MaterialOut, OrderLineOut } from "../../api/types";
import { useCan } from "../../components/roles";
import { PdfViewer } from "../../components/PdfViewer";
import { QueryState } from "../../components/QueryState";
import { Select } from "../../components/Select";
import { useText } from "../../i18n/locale";

const notes = [
  ["manufacturing_steps", "Manufacturing steps"],
  ["tooling", "Tooling or fixtures"],
  ["tolerances", "Critical tolerances"],
  ["finishes", "Finishes"],
  ["inspection", "Inspection requirements"],
  ["missing_information", "Missing information"],
  ["proposed_changes", "Changes requiring customer approval"],
] as const;

const checks = [
  ["drawings_reviewed", "I reviewed the drawings and specifications"],
  ["missing_resolved", "Missing information has been resolved"],
  ["customer_approved", "Customer approval has been recorded"],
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

function PreviousDfm({ orderId, matches, canDecide }: { orderId: string; matches: DesignMatch[]; canDecide: boolean }) {
  const t = useText();
  const client = useQueryClient();
  const [selected, setSelected] = useState(matchKey(matches[0]));
  const match = matches.find((item) => matchKey(item) === selected) ?? matches[0];
  const details = { drawing_id: match.drawing_id, source_order_id: match.source_order_id };
  const query = new URLSearchParams(details);
  const decide = useMutation({
    mutationFn: (reuse: boolean) => apiFetch(`/orders/${orderId}/design/reuse`, {
      method: "POST", body: { reuse, ...details },
    }),
    onSuccess: () => client.invalidateQueries({ queryKey: ["orders"] }),
  });
  return <section className="stack" aria-label={t("Previous DFM")}>
    <h4>{t("Previous DFM")}</h4>
    {matches.length > 1 ? <label className="field">
      {t("Select a previous drawing")}
      <Select value={matchKey(match)} onChange={(event) => setSelected(event.target.value)} disabled={decide.isPending}>
        {matches.map((item) => <option key={matchKey(item)} value={matchKey(item)}>
          {item.file_name} · {t("Recorded revision")} {item.revision} · {item.source_order_number}
        </option>)}
      </Select>
    </label> : null}
    <div><strong>{t("Previous drawing")}</strong> {match.file_name}</div>
    <div><strong>{t("Recorded revision")}</strong> {match.revision}</div>
    <div><strong>{t("Source order")}</strong> {match.source_order_number}</div>
    <PdfViewer path={`/orders/${orderId}/design/reuse/drawing?${query}`} title={match.file_name} />
    {canDecide ? <div className="stack">
      <strong>{t("Use this existing design?")}</strong>
      <div className="row" role="group" aria-label={t("Use this existing design?")} data-guide="dfm-choice">
        <button type="button" className="button button-primary" disabled={decide.isPending} onClick={() => decide.mutate(true)}>
          {t("Use existing design")}
        </button>
        <button type="button" className="button" disabled={decide.isPending} onClick={() => decide.mutate(false)}>
          {t("Start new DFM")}
        </button>
      </div>
      {decide.isError ? <p className="error-text" role="alert">{decide.error.message}</p> : null}
    </div> : null}
  </section>;
}

function Drawings({ orderId, editable, reviewedId, onReview }: {
  orderId: string; editable: boolean; reviewedId?: string | null; onReview: (id: string) => void;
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
      return client.invalidateQueries({ queryKey });
    },
  });
  return (
    <section className="stack" aria-label={t("Drawings")}>
      <h4>{t("Drawings")}</h4>
      {editable ? <label className="stack">
        {t("Upload drawing")}
        <input type="file" accept=".pdf,.png,.jpg,.jpeg" disabled={upload.isPending}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) upload.mutate(file);
          }} />
      </label> : null}
      {upload.isError ? <p className="error-text" role="alert">{upload.error.message}</p> : null}
      <QueryState query={drawings} rows={1}>{(files) => {
        if (!files.length) return <p className="muted">{t("No drawings attached.")}</p>;
        const file = files.find((item) => item.id === selected) ?? files[0];
        return <>
          <Select aria-label={t("Drawings")} value={file.id} onChange={(event) => setSelected(event.target.value)}>
            {files.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </Select>
          <PdfViewer path={`${path}/${file.id}`} title={file.name} />
          {editable ? <button className="button" type="button" disabled={reviewedId === file.id} onClick={() => onReview(file.id)}>
            {t(reviewedId === file.id ? "Selected drawing for DFM" : "Select as reviewed drawing")}
          </button> : null}
        </>;
      }}</QueryState>
    </section>
  );
}

function DesignForm({ orderId, initial, lines, editable }: {
  orderId: string; initial: DesignPlan; lines: OrderLineOut[]; editable: boolean;
}) {
  const t = useText();
  const queryClient = useQueryClient();
  const [plan, setPlan] = useState(initial);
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
  // Drafts save themselves shortly after typing stops, so leaving the page loses nothing.
  const lastSaved = useRef(JSON.stringify(initial));
  const autosave = useMutation({
    mutationFn: (draft: DesignPlan) => apiFetch<DesignPlan>(`/orders/${orderId}/design`, {
      method: "PATCH", body: { ...draft, complete: false },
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
  const save = useMutation({
    mutationFn: (complete: boolean) => apiFetch<DesignPlan>(`/orders/${orderId}/design`, {
      method: "PATCH", body: { ...plan, complete },
    }),
    onSuccess: (record) => {
      setPlan(record);
      queryClient.setQueryData(["orders", orderId, "design"], record);
      void queryClient.invalidateQueries({ queryKey: ["orders"] });
    },
  });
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
      material_id: material.id, code: material.code, unit: material.unit, grade: "", size: "", quantity: "1",
    }] });
    setMaterialId("");
  }
  const record = editable ? plan : initial;
  return (
    <div className="stack">
      <Drawings orderId={orderId} editable={editable} reviewedId={record.drawing_id}
        onReview={(drawing_id) => setPlan((current) => current.drawing_id === drawing_id ? current : ({
          ...current, drawing_id, drawing_revision: "", drawings_reviewed: false,
        }))} />
      <label className="stack">
        {t("Recorded revision")}
        <input value={record.drawing_revision ?? ""} readOnly={!editable} maxLength={200}
          onChange={(event) => setPlan({ ...plan, drawing_revision: event.target.value })} />
      </label>
      <div className="grid-2">
        {notes.map(([key, label]) => (
          <label className="stack" key={key}>
            <span>{t(label)}</span>
            <textarea value={record[key]} rows={2} readOnly={!editable} maxLength={4000}
              onChange={(event) => setPlan({ ...plan, [key]: event.target.value })} />
          </label>
        ))}
      </div>
      <div className="stack">
        <strong>{t("Schedule routing")}</strong>
        <div className="table-scroll">
          <table className="field-table">
            <thead><tr>
              <th>{t("Part and step")}</th><th>{t("Machine type")}</th>
              <th>{t("Setup (minutes)")}</th><th>{t("Cycle (seconds per part)")}</th>
              {editable ? <th>{t("Actions")}</th> : null}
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
                        min={key === "setup_minutes" ? 0 : undefined} value={route[key]}
                        onChange={(event) => {
                          const value = key === "setup_minutes" ? event.target.valueAsNumber : event.target.value;
                          setPlan({ ...plan, routes: plan.routes.map((item, i) => i === index ? { ...item, [key]: value } : item) });
                        }} />
                    ) : route[key]}</td>
                  ))}
                  {editable ? <td><button type="button" className="button"
                    aria-label={`${t("Remove step")} ${route.part_number} ${route.step_number}`}
                    onClick={() => setPlan({ ...plan, routes: plan.routes.filter((_, i) => i !== index) })}>
                    {t("Remove step")}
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
      </div>
      <div className="stack">
        <strong>{t("Material list")}</strong>
        <div className="table-scroll">
          <table className="field-table">
            <thead><tr>
              <th>{t("Material")}</th><th>{t("Grade")}</th><th>{t("Size")}</th><th>{t("Quantity")}</th>
              {editable ? <th>{t("Actions")}</th> : null}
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
                        onChange={(event) => {
                          const value = event.target.value;
                          setPlan({ ...plan, materials: plan.materials.map((item, i) =>
                            i === index ? { ...item, [key]: value } : item,
                          ) });
                        }} />
                    ) : row[key]}</td>
                  ))}
                  {editable ? <td><button type="button" className="button"
                    aria-label={`${t("Remove material")} ${row.code}`}
                    onClick={() => setPlan({ ...plan, materials: plan.materials.filter((_, i) => i !== index) })}>
                    {t("Remove material")}
                  </button></td> : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {editable && availableMaterials.length ? <div className="row">
          <Select aria-label={t("Material")} value={materialId} onChange={(event) => setMaterialId(event.target.value)}>
            <option value="">{t("Choose an inventory material")}</option>
            {availableMaterials.map((item) => <option key={item.id} value={item.id}>{item.code} · {item.name}</option>)}
          </Select>
          <button type="button" className="button" disabled={!materialId} onClick={addMaterial}>{t("Add material")}</button>
        </div> : null}
      </div>
      {checks.map(([key, label]) => (
        <label className="row" key={key}>
          <input type="checkbox" checked={record[key]} disabled={!editable}
            onChange={(event) => setPlan({ ...plan, [key]: event.target.checked })} />
          {t(label)}
        </label>
      ))}
      {save.isError ? (problemList(save.error.message) ? (
        <div role="alert" className="error-text" data-testid="dfm-problems">
          <strong>{t("Before completing DFM:")}</strong>
          <ul>{problemList(save.error.message)!.map((problem) => <li key={problem}>{problem}</li>)}</ul>
        </div>
      ) : <p role="alert" className="error-text">{save.error.message}</p>) : null}
      {save.isSuccess && !save.variables ? <p role="status">{t("DFM draft saved.")}</p> : null}
      {editable ? <p className="small muted" role="status" data-testid="dfm-autosave">
        {autosave.isPending ? t("Saving draft…") : autosave.isError ? t("Draft not saved: {error}", { error: autosave.error.message })
          : autosave.isSuccess ? t("Draft saved") : ""}
      </p> : null}
      {editable ? <div className="row">
        <button type="button" className="button" disabled={save.isPending} onClick={() => save.mutate(false)}>{t("Save draft")}</button>
        <button type="button" className="button button-primary" data-guide="design-complete" disabled={save.isPending} onClick={() => save.mutate(true)}>{t("Complete DFM")}</button>
      </div> : null}
    </div>
  );
}

export function DesignReview({ orderId, lines, active, matches, selection }: {
  orderId: string; lines: OrderLineOut[]; active: boolean; matches: DesignMatch[]; selection?: DesignMatch | null;
}) {
  const t = useText();
  const canPlan = useCan("master_data.manage");
  const canApprove = useCan("approvals.decide");
  const canDecide = useCan("orders.review", "approvals.decide", "master_data.manage");
  const client = useQueryClient();
  const editable = active && !selection && (canPlan || canApprove);
  const baseKey = ["orders", orderId, "design"];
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
  if (matches.length) return <PreviousDfm orderId={orderId} matches={matches} canDecide={canDecide} />;
  return <QueryState query={query}>{(plan) => plan ? (
    <section className="stack" aria-label={t("DFM form")}>
      <h4>{t("DFM form")}</h4>
      <DesignForm key={selection ? matchKey(selection) : orderId} orderId={orderId} lines={lines} initial={plan} editable={editable} />
      {selection && canDecide ? <div className="stack">
        <div className="row">
          <button type="button" className="button button-primary" data-guide="design-complete"
            disabled={finishReuse.isPending} onClick={() => finishReuse.mutate(true)}>{t("Continue to Materials")}</button>
          <button type="button" className="button" disabled={finishReuse.isPending}
            onClick={() => finishReuse.mutate(false)}>{t("Start new DFM")}</button>
        </div>
        {finishReuse.isError ? <p className="error-text" role="alert">{finishReuse.error.message}</p> : null}
      </div> : null}
    </section>
  ) : <p className="muted">{t("No DFM record for this order.")}</p>}</QueryState>;
}
