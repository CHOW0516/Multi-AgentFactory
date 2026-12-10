import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { apiFetch } from "../../api/client";
import type { DesignPlan, MaterialOut, OrderLineOut } from "../../api/types";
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

interface Drawing {
  id: string;
  name: string;
}

function Drawings({ orderId, editable }: { orderId: string; editable: boolean }) {
  const t = useText();
  const client = useQueryClient();
  const [selected, setSelected] = useState("");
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
                    <td key={key}>{editable ? (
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
                    <td key={key}>{editable ? (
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
      {save.isError ? <p role="alert" className="error-text">{save.error.message}</p> : null}
      {save.isSuccess && !save.variables ? <p role="status">{t("DFM draft saved.")}</p> : null}
      {editable ? <div className="row">
        <button type="button" className="button" disabled={save.isPending} onClick={() => save.mutate(false)}>{t("Save draft")}</button>
        <button type="button" className="button button-primary" data-guide="design-complete" disabled={save.isPending} onClick={() => save.mutate(true)}>{t("Complete DFM")}</button>
      </div> : null}
    </div>
  );
}

export function DesignReview({ orderId, lines, active }: { orderId: string; lines: OrderLineOut[]; active: boolean }) {
  const t = useText();
  const canPlan = useCan("master_data.manage");
  const canApprove = useCan("approvals.decide");
  const editable = active && (canPlan || canApprove);
  const query = useQuery({
    queryKey: ["orders", orderId, "design"],
    queryFn: () => apiFetch<DesignPlan | null>(`/orders/${orderId}/design`),
  });
  return <QueryState query={query}>{(plan) => plan ? (
    <div className="stack">
      <Drawings key={orderId} orderId={orderId} editable={editable} />
      <DesignForm key={orderId} orderId={orderId} lines={lines} initial={plan} editable={editable} />
    </div>
  ) : <p className="muted">{t("No DFM record for this order.")}</p>}</QueryState>;
}
