// Ordering material from suppliers: the supply summary, the "Order more" form, and the purchase table
// with Mark as sent / Change date / Mark received / Cancel.
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { apiFetch } from "../../api/client";
import type { MaterialOut, MaterialSupplyOut, PurchaseRequestIn, PurchaseRequestOut } from "../../api/types";
import { DataTable, type Column } from "../../components/DataTable";
import { DatePicker } from "../../components/DatePicker";
import { addDays, formatDate, formatMoney, todayIso } from "../../components/format";
import { Select } from "../../components/Select";
import { useCan } from "../../components/roles";
import { formatLocale, useText } from "../../i18n/locale";

// Quantities show up to 3 decimals and no trailing zeros: "2 m", "2.5 m".
function amount(value: string | number | null | undefined) {
  if (value === null || value === undefined || value === "") return "—";
  return Number(value).toLocaleString(formatLocale(), { maximumFractionDigits: 3 });
}

const STATUS_LABELS: Record<string, string> = { draft: "Draft, not sent", sent: "Ordered", received: "Received", cancelled: "Cancelled" };

function refreshPurchases(queryClient: ReturnType<typeof useQueryClient>) {
  void queryClient.invalidateQueries({ queryKey: ["materials"] });
  void queryClient.invalidateQueries({ queryKey: ["stock-movements"] });
  void queryClient.invalidateQueries({ queryKey: ["purchase-requests"] });
}

export function SupplySummary({ material, supply }: { material: MaterialOut; supply: MaterialSupplyOut }) {
  const t = useText();
  const canSeeOrders = useCan("orders.view");
  const unit = material.unit;
  const needed = Number(supply.needed_by_orders);
  const short = needed + Number(supply.min_stock) > Number(supply.available) + Number(supply.on_order) + Number(supply.in_draft);
  return (
    <div className={short ? "banner banner-warning" : "card compact"} data-testid="supply-summary">
      <div>
        {t("Available")} <strong>{amount(supply.available)} {unit}</strong>
        {Number(supply.min_stock) > 0 ? <> · {t("minimum")} {amount(supply.min_stock)} {unit}</> : null}
        {" · "}{t("Needed by open orders")} <strong>{amount(needed)} {unit}</strong>
        {" · "}{t("On order")} <strong>{amount(supply.on_order)} {unit}</strong>
        {supply.next_arrival ? <>, {t("next arrives")} <strong>{formatDate(supply.next_arrival)}</strong></> : null}
        {Number(supply.in_draft) > 0 ? <> · {t("Drafts not sent yet")} <strong>{amount(supply.in_draft)} {unit}</strong></> : null}
      </div>
      {supply.orders.length > 0 ? (
        <div className="small muted">{t("For")}{" "}{supply.orders.map((need, index) => (
          <span key={need.order_id}>{index > 0 ? ", " : ""}
            {canSeeOrders ? <Link to={`/orders/${need.order_id}`}>{need.order_number}</Link> : need.order_number}
            {" "}({amount(need.needed)} {unit}{need.due_date ? `, ${t("due")} ${formatDate(need.due_date)}` : ""})</span>
        ))}</div>
      ) : null}
      {short && Number(supply.suggested_quantity) > 0
        ? <div className="small">{t("Suggest ordering {quantity} {unit}.", { quantity: amount(supply.suggested_quantity), unit })}</div> : null}
    </div>
  );
}

export function OrderMoreForm({ material, supply, onDone }: { material: MaterialOut; supply: MaterialSupplyOut; onDone: () => void }) {
  const t = useText();
  const queryClient = useQueryClient();
  const firstSupplier = supply.suppliers[0];
  const [supplierId, setSupplierId] = useState(firstSupplier?.supplier_id ?? "");
  const [quantity, setQuantity] = useState(Number(supply.suggested_quantity) > 0 ? String(Number(supply.suggested_quantity)) : "");
  const [neededBy, setNeededBy] = useState(supply.suggested_needed_by ?? "");
  const [expectedOn, setExpectedOn] = useState(firstSupplier ? addDays(todayIso(), firstSupplier.lead_time_days) : "");
  const [problem, setProblem] = useState<string | null>(null);
  const supplier = supply.suppliers.find((choice) => choice.supplier_id === supplierId);

  const save = useMutation({
    mutationFn: (send: boolean) => apiFetch<PurchaseRequestOut>("/purchase-requests", {
      method: "POST",
      body: {
        material_id: material.id, supplier_id: supplierId || null, quantity, needed_by: neededBy || null,
        send, expected_on: send && expectedOn ? expectedOn : null,
      } satisfies PurchaseRequestIn,
    }),
    onSuccess: () => { refreshPurchases(queryClient); onDone(); },
  });

  function chooseSupplier(id: string) {
    setSupplierId(id);
    const chosen = supply.suppliers.find((choice) => choice.supplier_id === id);
    setExpectedOn(chosen ? addDays(todayIso(), chosen.lead_time_days) : "");
  }

  function submit(send: boolean) {
    const amount = Number(quantity);
    if (!quantity.trim() || !Number.isFinite(amount) || amount <= 0) { setProblem(t("Enter a quantity more than zero.")); return; }
    if (send && !supplierId) { setProblem(t("Choose a supplier before ordering.")); return; }
    setProblem(null);
    save.mutate(send);
  }

  return (
    <form className="card compact stack" aria-label={t("Order more")} onSubmit={(event: FormEvent) => { event.preventDefault(); submit(true); }} noValidate>
      <h2 className="section-title">{t("Order more {code}", { code: material.code })}</h2>
      <div className="field">
        <label htmlFor="purchase-supplier">{t("Supplier")}</label>
        {supply.suppliers.length === 0 ? (
          <span className="small muted">{t("No supplier sells this material yet. Add one under Settings, then order. You can still save a draft.")}</span>
        ) : (
          <Select id="purchase-supplier" value={supplierId} onChange={(event) => chooseSupplier(event.target.value)}>
            {supply.suppliers.map((choice) => (
              <option key={choice.supplier_id} value={choice.supplier_id}>
                {choice.supplier_name} · {t("{days} days", { days: choice.lead_time_days })}
                {choice.unit_price ? ` · ${formatMoney(choice.unit_price)} / ${material.unit}` : ""}
              </option>
            ))}
          </Select>
        )}
      </div>
      <div className="grid-2">
        <div className="field">
          <label htmlFor="purchase-quantity">{t("Quantity")} ({material.unit})</label>
          <input id="purchase-quantity" inputMode="decimal" value={quantity} onChange={(event) => setQuantity(event.target.value)} />
          {supplier?.unit_price && Number(quantity) > 0
            ? <span className="small muted">{t("About")} {formatMoney(Number(supplier.unit_price) * Number(quantity))}</span> : null}
        </div>
        <div className="field">
          <label htmlFor="purchase-needed">{t("Needed by")}</label>
          <DatePicker id="purchase-needed" value={neededBy} onChange={setNeededBy} />
        </div>
      </div>
      <div className="field">
        <label htmlFor="purchase-expected">{t("Expected arrival")}</label>
        <DatePicker id="purchase-expected" value={expectedOn} onChange={setExpectedOn} />
        <span className="small muted">{t("Today plus the supplier's lead time. Change it if the supplier gives a date.")}</span>
        {neededBy && expectedOn && expectedOn > neededBy
          ? <span className="error-text">{t("This arrives after it is needed.")}</span> : null}
      </div>
      {problem ? <p className="error-text" role="alert">{problem}</p> : null}
      {save.isError ? <p className="error-text" role="alert">{t("Could not save:")} {save.error.message}</p> : null}
      <div className="page-actions">
        <button type="submit" className="button button-primary" disabled={save.isPending}>{t("Ordered from supplier")}</button>
        <button type="button" className="button" disabled={save.isPending} onClick={() => submit(false)}>{t("Save as draft")}</button>
        <button type="button" className="button" onClick={onDone}>{t("Close")}</button>
      </div>
    </form>
  );
}

type Editing = { id: string; kind: "date" | "receive" | "cancel"; value: string } | null;

export function PurchaseTable({ requests, showMaterial, isLoading, error, onRetry }: {
  requests: PurchaseRequestOut[]; showMaterial: boolean; isLoading?: boolean; error?: Error | null; onRetry?: () => void;
}) {
  const t = useText();
  const queryClient = useQueryClient();
  const canEdit = useCan("materials.manage");
  const canSeeOrders = useCan("orders.view");
  const [editing, setEditing] = useState<Editing>(null);

  const act = useMutation({
    mutationFn: ({ id, action, body }: { id: string; action: "send" | "receive" | "cancel"; body?: object }) =>
      apiFetch<PurchaseRequestOut>(`/purchase-requests/${id}/${action}`, { method: "POST", body: body ?? {} }),
    onSuccess: () => { setEditing(null); refreshPurchases(queryClient); },
  });

  function arrival(request: PurchaseRequestOut) {
    if (request.status === "received") return <span>{t("Arrived")} {formatDate(request.received_at)}</span>;
    if (request.status !== "sent") return "—";
    if (!request.expected_arrival) return <span className="muted">{t("Unknown")}</span>;
    return (
      <span className={request.is_late ? "mismatch" : undefined}>
        {formatDate(request.expected_arrival)}
        {request.arrival_is_estimate ? <span className="small muted"> ({t("estimated")})</span> : null}
        {request.is_late ? <> · {t("late")}</> : null}
      </span>
    );
  }

  function actions(request: PurchaseRequestOut) {
    if (!canEdit || (request.status !== "draft" && request.status !== "sent")) return null;
    if (editing?.id === request.id) {
      const done = () => setEditing(null);
      if (editing.kind === "cancel") return (
        <span className="page-actions">
          <button type="button" className="button button-small button-danger" disabled={act.isPending}
            onClick={() => act.mutate({ id: request.id, action: "cancel" })}>{t("Yes, cancel it")}</button>
          <button type="button" className="button button-small" onClick={done}>{t("Keep")}</button>
        </span>
      );
      const isReceive = editing.kind === "receive";
      return (
        <span className="page-actions">
          {isReceive
            ? <input aria-label={t("Quantity received")} inputMode="decimal" style={{ width: 90 }} value={editing.value}
                onChange={(event) => setEditing({ ...editing, value: event.target.value })} />
            : <DatePicker aria-label={t("Expected arrival")} value={editing.value} onChange={(value) => setEditing({ ...editing, value })} />}
          <button type="button" className="button button-small button-primary" disabled={act.isPending || !editing.value}
            onClick={() => act.mutate(isReceive
              ? { id: request.id, action: "receive", body: { quantity: editing.value } }
              : { id: request.id, action: "send", body: { expected_on: editing.value } })}>
            {isReceive ? t("Receive") : request.status === "draft" ? t("Mark as sent") : t("Save date")}
          </button>
          <button type="button" className="button button-small" onClick={done}>{t("Back")}</button>
        </span>
      );
    }
    return (
      <span className="page-actions">
        {request.status === "draft" ? (
          <button type="button" className="button button-small button-primary" disabled={act.isPending || !request.supplier_id}
            title={request.supplier_id ? undefined : t("Add a supplier for this material first")}
            onClick={() => act.mutate({ id: request.id, action: "send" })}>{t("Mark as sent")}</button>
        ) : (
          <button type="button" className="button button-small"
            onClick={() => setEditing({ id: request.id, kind: "date", value: request.expected_arrival ?? "" })}>{t("Change date")}</button>
        )}
        <button type="button" className="button button-small"
          onClick={() => setEditing({ id: request.id, kind: "receive", value: String(Number(request.quantity)) })}>{t("Mark received")}</button>
        <button type="button" className="button button-small" onClick={() => setEditing({ id: request.id, kind: "cancel", value: "" })}>{t("Cancel")}</button>
      </span>
    );
  }

  const columns: Column<PurchaseRequestOut>[] = [
    { key: "made", header: "Made", render: (request) => formatDate(request.created_at), sortValue: (request) => request.created_at ?? "" },
    { key: "material", header: "Material", hidden: !showMaterial, render: (request) => request.material_code ?? "—", sortValue: (request) => request.material_code ?? "" },
    { key: "supplier", header: "Supplier", render: (request) => request.supplier_name ?? <span className="muted">{t("No supplier")}</span> },
    { key: "quantity", header: "Quantity", align: "right", render: (request) => (
      <span>{amount(request.quantity)} {request.material_unit ?? ""}
        {request.received_quantity && Number(request.received_quantity) !== Number(request.quantity)
          ? <span className="small muted"> ({t("got")} {amount(request.received_quantity)})</span> : null}</span>
    ), sortValue: (request) => Number(request.quantity) },
    { key: "order", header: "For order", render: (request) => !request.order_number ? "—"
      : canSeeOrders ? <Link to={`/orders/${request.order_id}`}>{request.order_number}</Link> : request.order_number },
    { key: "needed", header: "Needed by", render: (request) => formatDate(request.needed_by), sortValue: (request) => request.needed_by ?? "9999" },
    { key: "status", header: "Status", render: (request) => (
      <span className={request.status === "draft" ? "badge badge-warn" : request.is_late ? "badge badge-problem" : "badge"}>
        {t(STATUS_LABELS[request.status] ?? request.status)}</span>
    ) },
    { key: "arrival", header: "Expected arrival", render: arrival, sortValue: (request) => request.expected_arrival ?? request.received_at ?? "9999" },
    { key: "actions", header: "", hidden: !canEdit, render: actions },
  ];

  return (
    <>
      <DataTable columns={columns} rows={requests} rowKey={(request) => request.id} isLoading={isLoading} error={error}
        onRetry={onRetry} emptyText={t("No supplier orders yet.")} caption={t("Orders from suppliers")} />
      {act.isError ? <p className="error-text" role="alert">{t("Could not save:")} {act.error.message}</p> : null}
    </>
  );
}
