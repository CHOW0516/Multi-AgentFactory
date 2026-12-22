// The last steps of an order: check the finished parts, deliver them (in parts if needed) and print
// the delivery note. The store records the material used on the Materials page.
import "./fulfilment.css";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { apiFetch } from "../../api/client";
import type { DeliveryOut, FulfilmentLine, FulfilmentOut, OrderDetail } from "../../api/types";
import { Dialog } from "../../components/Dialog";
import { formatDate, formatDateTime, formatNumber, todayIso } from "../../components/format";
import { QueryState } from "../../components/QueryState";
import { useCan } from "../../components/roles";
import { useText } from "../../i18n/locale";

const OPEN_STATES = ["IN_PRODUCTION", "FINAL_CHECK", "READY_TO_DELIVER"];

export function hasFulfilment(status: string): boolean {
  return OPEN_STATES.includes(status) || status === "COMPLETED";
}

type Form = "check" | "delivery" | "close";
type Request = { path: string; method?: "POST" | "DELETE"; body?: unknown };

export function partName(line: FulfilmentLine): string {
  return [line.part_number ?? `#${line.line_number}`, line.revision].filter(Boolean).join(" · ");
}

function toCheck(line: FulfilmentLine): number { return Math.max(0, Number(line.ordered) - Number(line.good)); }
function toDeliver(line: FulfilmentLine): number { return Math.max(0, Number(line.good) - Number(line.delivered)); }

export function Fulfilment({ order }: { order: OrderDetail }) {
  const t = useText();
  const queryClient = useQueryClient();
  const canCheck = useCan("orders.check");
  const canDeliver = useCan("orders.deliver");
  const canClose = useCan("orders.manage");
  const [form, setForm] = useState<Form | null>(null);
  const [printing, setPrinting] = useState<DeliveryOut | null>(null);
  const query = useQuery({
    queryKey: ["orders", order.id, "fulfilment"],
    queryFn: () => apiFetch<FulfilmentOut>(`/orders/${order.id}/fulfilment`),
  });
  const save = useMutation({
    mutationFn: ({ path, method = "POST", body }: Request) =>
      apiFetch<FulfilmentOut>(`/orders/${order.id}/${path}`, { method, body }),
    onSuccess: () => {
      setForm(null);
      void queryClient.invalidateQueries({ queryKey: ["orders"] });
    },
  });

  function openForm(next: Form) {
    save.reset();
    setForm(next);
  }

  return (
    <section className="card compact" aria-label={t("Check and delivery")} data-testid="fulfilment">
      <h2 className="section-title">{t("Check and delivery")}</h2>
      <QueryState query={query}>
        {(data) => {
          const open = OPEN_STATES.includes(data.status);
          const finishing = data.status === "FINAL_CHECK" || data.status === "READY_TO_DELIVER";
          const partOf = (lineId: string) => data.lines.filter((line) => line.order_line_id === lineId).map(partName).join("");
          return (
            <>
              <table className="field-table">
                <thead><tr>
                  <th>{t("Part")}</th><th className="align-right">{t("Ordered")}</th><th className="align-right">{t("Good parts")}</th>
                  <th className="align-right">{t("Bad parts")}</th><th className="align-right">{t("Delivered")}</th>
                </tr></thead>
                <tbody>
                  {data.lines.map((line) => (
                    <tr key={line.order_line_id}>
                      <td className="mono">{partName(line)}</td>
                      <td className="align-right">{formatNumber(line.ordered)}</td>
                      <td className="align-right">{formatNumber(line.good)}</td>
                      <td className="align-right">{formatNumber(line.rejected)}</td>
                      <td className="align-right">{formatNumber(line.delivered)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="small muted" data-testid="material-recorded">
                {data.material_recorded ? t("Material used: recorded.")
                  : t("Material used: not recorded yet. The store records it under Materials, Material used.")}
              </p>
              {open ? (
                <div className="fulfilment-actions">
                  {canCheck && data.lines.some((line) => toCheck(line) > 0) ? (
                    <button type="button" className="button button-primary" onClick={() => openForm("check")}>{t("Record check")}</button>
                  ) : null}
                  {canDeliver && data.lines.some((line) => toDeliver(line) > 0) ? (
                    <button type="button" className="button button-primary" onClick={() => openForm("delivery")}>{t("Record delivery")}</button>
                  ) : null}
                  {canClose && finishing && data.lines.some((line) => Number(line.delivered) > 0)
                    && data.lines.some((line) => Number(line.delivered) < Number(line.ordered)) ? (
                    <button type="button" className="button" onClick={() => openForm("close")}>{t("Close with fewer parts")}</button>
                  ) : null}
                </div>
              ) : null}
              {data.checks.length ? (
                <>
                  <h3 className="fulfilment-heading">{t("Checks")}</h3>
                  <ul className="fulfilment-list">
                    {data.checks.map((check) => (
                      <li key={check.id}>
                        <span>
                          <strong className="mono">{partOf(check.order_line_id)}</strong>{" "}
                          {t("{good} good, {bad} bad", { good: formatNumber(check.good_quantity), bad: formatNumber(check.rejected_quantity) })}
                          {check.note ? ` · ${check.note}` : ""}
                          <small className="muted">{[check.checked_by, formatDateTime(check.created_at)].filter(Boolean).join(" · ")}</small>
                        </span>
                        {open && canCheck ? (
                          <button type="button" className="button button-small" disabled={save.isPending}
                            onClick={() => save.mutate({ path: `checks/${check.id}`, method: "DELETE" })}>{t("Remove")}</button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </>
              ) : null}
              {data.deliveries.length ? (
                <>
                  <h3 className="fulfilment-heading">{t("Deliveries")}</h3>
                  <ul className="fulfilment-list">
                    {data.deliveries.map((delivery) => (
                      <li key={delivery.id} data-cancelled={delivery.cancelled_at ? "" : undefined}>
                        <span>
                          <strong className="mono">{delivery.delivery_number}</strong>{" "}
                          {delivery.lines.map((line) => `${partOf(line.order_line_id)}: ${formatNumber(line.quantity)}`).join(", ")}
                          {delivery.cancelled_at ? ` · ${t("Cancelled")}` : ""}
                          {delivery.note ? ` · ${delivery.note}` : ""}
                          <small className="muted">{[formatDate(delivery.delivered_on), delivery.created_by].filter(Boolean).join(" · ")}</small>
                        </span>
                        {!delivery.cancelled_at ? (
                          <span className="fulfilment-actions">
                            <button type="button" className="button button-small" onClick={() => setPrinting(delivery)}>{t("Delivery note")}</button>
                            {open && canDeliver ? (
                              <button type="button" className="button button-small" disabled={save.isPending}
                                onClick={() => save.mutate({ path: `deliveries/${delivery.id}/cancel` })}>{t("Cancel delivery")}</button>
                            ) : null}
                          </span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </>
              ) : null}
              {save.isError && !form ? <p className="error-text" role="alert">{save.error.message}</p> : null}
              {form === "check" ? (
                <CheckForm lines={data.lines} saving={save.isPending} error={save.error?.message} onClose={() => setForm(null)}
                  onSave={(body) => save.mutate({ path: "checks", body })} />
              ) : null}
              {form === "delivery" ? (
                <DeliveryForm lines={data.lines} saving={save.isPending} error={save.error?.message} onClose={() => setForm(null)}
                  onSave={(body) => save.mutate({ path: "deliveries", body })} />
              ) : null}
              {form === "close" ? (
                <CloseForm saving={save.isPending} error={save.error?.message} onClose={() => setForm(null)}
                  onSave={(reason) => save.mutate({ path: "close-short", body: { reason } })} />
              ) : null}
              {printing ? <DeliveryNote order={order} delivery={printing} lines={data.lines} onClose={() => setPrinting(null)} /> : null}
            </>
          );
        }}
      </QueryState>
    </section>
  );
}

interface FormProps { lines: FulfilmentLine[]; saving: boolean; error?: string; onClose: () => void; onSave: (body: unknown) => void }

function FormFooter({ saving, onClose, onSave, disabled }: { saving: boolean; onClose: () => void; onSave: () => void; disabled?: boolean }) {
  const t = useText();
  return (
    <>
      <button type="button" className="button" onClick={onClose}>{t("Cancel")}</button>
      <button type="button" className="button button-primary" disabled={saving || disabled} onClick={onSave}>{saving ? t("Saving…") : t("Save")}</button>
    </>
  );
}

function CheckForm({ lines, saving, error, onClose, onSave }: FormProps) {
  const t = useText();
  const open = lines.filter((line) => toCheck(line) > 0);
  const [good, setGood] = useState<Record<string, string>>(() => Object.fromEntries(open.map((line) => [line.order_line_id, String(toCheck(line))])));
  const [bad, setBad] = useState<Record<string, string>>({});
  const [note, setNote] = useState("");
  const submit = () => onSave({
    note: note.trim() || null,
    lines: open.map((line) => ({
      order_line_id: line.order_line_id, good_quantity: good[line.order_line_id] || "0", rejected_quantity: bad[line.order_line_id] || "0",
    })),
  });
  return (
    <Dialog open title={t("Record check")} onClose={onClose} testId="check-dialog"
      footer={<FormFooter saving={saving} onClose={onClose} onSave={submit} />}>
      <p className="small muted">{t("Count the finished parts. Bad parts must be made again and checked again.")}</p>
      {open.map((line) => (
        <div className="grid-2" key={line.order_line_id}>
          <label className="field">{t("Good parts")} · {partName(line)}
            <input type="number" min="0" step="any" value={good[line.order_line_id] ?? ""}
              onChange={(event) => setGood({ ...good, [line.order_line_id]: event.target.value })} />
          </label>
          <label className="field">{t("Bad parts")} · {partName(line)}
            <input type="number" min="0" step="any" value={bad[line.order_line_id] ?? ""} placeholder="0"
              onChange={(event) => setBad({ ...bad, [line.order_line_id]: event.target.value })} />
          </label>
        </div>
      ))}
      <label className="field">{t("Note (optional)")}
        <input value={note} maxLength={500} onChange={(event) => setNote(event.target.value)} />
      </label>
      {error ? <p className="error-text" role="alert">{error}</p> : null}
    </Dialog>
  );
}

function DeliveryForm({ lines, saving, error, onClose, onSave }: FormProps) {
  const t = useText();
  const open = lines.filter((line) => toDeliver(line) > 0);
  const [quantities, setQuantities] = useState<Record<string, string>>(() => Object.fromEntries(open.map((line) => [line.order_line_id, String(toDeliver(line))])));
  const [day, setDay] = useState(todayIso());
  const [note, setNote] = useState("");
  const chosen = open.filter((line) => Number(quantities[line.order_line_id]) > 0);
  const submit = () => onSave({
    delivered_on: day, note: note.trim() || null,
    lines: chosen.map((line) => ({ order_line_id: line.order_line_id, quantity: quantities[line.order_line_id] })),
  });
  return (
    <Dialog open title={t("Record delivery")} onClose={onClose} testId="delivery-dialog"
      footer={<FormFooter saving={saving} disabled={!chosen.length || !day} onClose={onClose} onSave={submit} />}>
      <p className="small muted">{t("Enter what leaves now. You can deliver the rest later. A finished order cannot be changed.")}</p>
      {open.map((line) => (
        <label className="field" key={line.order_line_id}>{t("Quantity")} · {partName(line)} ({t("{count} ready", { count: formatNumber(toDeliver(line)) })})
          <input type="number" min="0" step="any" value={quantities[line.order_line_id] ?? ""}
            onChange={(event) => setQuantities({ ...quantities, [line.order_line_id]: event.target.value })} />
        </label>
      ))}
      <label className="field">{t("Delivery date")}
        <input type="date" value={day} onChange={(event) => setDay(event.target.value)} />
      </label>
      <label className="field">{t("Note (optional)")}
        <input value={note} maxLength={500} onChange={(event) => setNote(event.target.value)} />
      </label>
      {error ? <p className="error-text" role="alert">{error}</p> : null}
    </Dialog>
  );
}

function CloseForm({ saving, error, onClose, onSave }: { saving: boolean; error?: string; onClose: () => void; onSave: (reason: string) => void }) {
  const t = useText();
  const [reason, setReason] = useState("");
  return (
    <Dialog open title={t("Close with fewer parts")} onClose={onClose} testId="close-short-dialog"
      footer={<FormFooter saving={saving} disabled={!reason.trim()} onClose={onClose} onSave={() => onSave(reason.trim())} />}>
      <p className="small muted">{t("Use this only when the customer accepts fewer parts. The order becomes completed.")}</p>
      <label className="field">{t("Reason")}
        <textarea value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} />
      </label>
      {error ? <p className="error-text" role="alert">{error}</p> : null}
    </Dialog>
  );
}

function DeliveryNote({ order, delivery, lines, onClose }: { order: OrderDetail; delivery: DeliveryOut; lines: FulfilmentLine[]; onClose: () => void }) {
  const t = useText();
  return (
    <Dialog open title={t("Delivery note")} onClose={onClose} testId="delivery-note-dialog" footer={
      <>
        <button type="button" className="button" onClick={onClose}>{t("Close")}</button>
        <button type="button" className="button button-primary" onClick={() => window.print()}>{t("Print")}</button>
      </>
    }>
      <div className="delivery-note">
        <h1>{t("Delivery note")}</h1>
        <dl>
          <dt>{t("Number")}</dt><dd>{delivery.delivery_number}</dd>
          <dt>{t("Delivery date")}</dt><dd>{formatDate(delivery.delivered_on)}</dd>
          <dt>{t("Customer")}</dt><dd>{order.customer_name ?? "—"}</dd>
          <dt>{t("Delivery address")}</dt><dd>{order.delivery_address ?? "—"}</dd>
          <dt>{t("PO")}</dt><dd>{order.po_number ?? "—"}</dd>
        </dl>
        <table>
          <thead><tr><th>#</th><th>{t("Part")}</th><th>{t("Rev")}</th><th>{t("Quantity")}</th></tr></thead>
          <tbody>
            {lines.map((line) => {
              const quantity = delivery.lines.find((item) => item.order_line_id === line.order_line_id)?.quantity;
              return quantity ? (
                <tr key={line.order_line_id}><td>{line.line_number}</td><td>{line.part_number ?? "—"}</td><td>{line.revision ?? "—"}</td><td>{formatNumber(quantity)}</td></tr>
              ) : null;
            })}
          </tbody>
        </table>
        {delivery.note ? <p>{delivery.note}</p> : null}
        <div className="delivery-note-signatures"><span>{t("Delivered by")}</span><span>{t("Received by")}</span></div>
      </div>
    </Dialog>
  );
}
