// Ordering material from suppliers: the supply summary, the "Order more" form, and the purchase table
// with Mark as sent / Change date / Mark received / Cancel.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { apiFetch } from "../../api/client";
import type { MaterialOut, MaterialSupplyOut, OrderNeed, PurchaseReason, PurchaseRequestIn, PurchaseRequestOut } from "../../api/types";
import { DataTable, type Column } from "../../components/DataTable";
import { DatePicker } from "../../components/DatePicker";
import { Dialog } from "../../components/Dialog";
import { addDays, formatDate, formatMoney, todayIso, typedNumber } from "../../components/format";
import { Select } from "../../components/Select";
import { useCan } from "../../components/roles";
import { errorText } from "../../components/server-text";
import { formatLocale, useText } from "../../i18n/locale";
import { Icon } from "../../shell/icons";

// Quantities show up to 3 decimals and no trailing zeros: "2 m", "2.5 m".
function amount(value: string | number | null | undefined) {
  if (value === null || value === undefined || value === "") return "—";
  return Number(value).toLocaleString(formatLocale(), { maximumFractionDigits: 3 });
}

const STATUS_LABELS: Record<string, string> = { draft: "Draft", sent: "Ordered", received: "Received", cancelled: "Cancelled" };
const PURCHASE_STEPS = ["draft", "sent", "received"];

function refreshPurchases(queryClient: ReturnType<typeof useQueryClient>) {
  void queryClient.invalidateQueries({ queryKey: ["materials"] });
  void queryClient.invalidateQueries({ queryKey: ["stock-movements"] });
  void queryClient.invalidateQueries({ queryKey: ["purchase-requests"] });
}

function SupplyRow({ label, parts, scale, unit }: {
  label: string; scale: number; unit: string; parts: { kind: string; label: string; value: number }[];
}) {
  const shown = parts.filter((part) => part.value > 0);
  return (
    <div className="supply-row">
      <strong>{label}</strong>
      <div>
        <div className="supply-bar" aria-hidden="true">
          {shown.map((part) => <i key={part.kind} data-kind={part.kind} style={{ width: `${(part.value / scale) * 100}%` }} />)}
        </div>
        <ul>{shown.map((part) => <li key={part.kind} data-kind={part.kind}><i />{part.label} <b>{amount(part.value)} {unit}</b></li>)}</ul>
      </div>
    </div>
  );
}

export function SupplySummary({ material, supply }: { material: MaterialOut; supply: MaterialSupplyOut }) {
  const t = useText();
  const canSeeOrders = useCan("orders.view");
  const [showAll, setShowAll] = useState(false);
  const unit = material.unit;
  const needed = Number(supply.needed_by_orders);
  const coming = Number(supply.on_order) + Number(supply.in_draft);
  const short = Math.max(needed + Number(supply.min_stock) - Number(supply.available) - coming, 0);
  const scale = Math.max(needed + Number(supply.min_stock), Math.max(0, Number(supply.available)) + coming + short) || 1;
  const visibleOrders = showAll ? supply.orders : supply.orders.slice(0, 5);
  const orderColumns: Column<OrderNeed>[] = [
    { key: "order", header: "Order", render: (need) => canSeeOrders ? <Link to={`/orders/${need.order_id}`}>{need.order_number}</Link> : need.order_number },
    { key: "needed", header: "Still needs", render: (need) => `${amount(need.needed)} ${unit}` },
    { key: "due", header: "Due", render: (need) => formatDate(need.due_date) },
  ];
  return (
    <section className="stack" aria-label={t("Supply")} data-testid="supply-summary">
      <div className="card compact supply-balance" data-short={short > 0 || undefined}>
        <header>
          <h2 className="section-title">{t("Need against supply")}</h2>
          <strong className={short > 0 ? "mismatch" : "supply-covered"}>
            <Icon name={short > 0 ? "warning" : "check"} size={16} /> {short > 0 ? `${t("Short")} ${amount(short)} ${unit}` : t("Covered")}
          </strong>
        </header>
        <SupplyRow label={t("Need")} scale={scale} unit={unit} parts={[
          { kind: "orders", label: t("Needed by open orders"), value: needed },
          { kind: "minimum", label: t("Minimum"), value: Number(supply.min_stock) },
        ]} />
        <SupplyRow label={t("Have")} scale={scale} unit={unit} parts={[
          { kind: "free", label: t("Available"), value: Math.max(0, Number(supply.available)) },
          { kind: "coming", label: t("On the way"), value: Number(supply.on_order) },
          { kind: "draft", label: t("Drafted, not sent"), value: Number(supply.in_draft) },
          { kind: "short", label: t("Short"), value: short },
        ]} />
        <p className="small muted">
          {Number(supply.suggested_quantity) > 0
            ? t("Suggest ordering {quantity} {unit}", { quantity: amount(supply.suggested_quantity), unit }) : t("No need to order")}
          {supply.next_arrival ? <> · {supply.next_arrival < todayIso()
            ? <span className="mismatch">{t("Should have arrived {date}", { date: formatDate(supply.next_arrival) })}</span>
            : t("Next arrives {date}", { date: formatDate(supply.next_arrival) })}</> : null}
        </p>
      </div>
      {supply.orders.length > 0 ? (
        <details className="card compact">
          <summary><strong>{t("Orders that need it")}</strong> <span className="small muted">({supply.orders.length})</span></summary>
          <DataTable columns={orderColumns} rows={visibleOrders} rowKey={(need) => need.order_id} caption={t("Orders that need it")} />
          {supply.orders.length > 5 ? (
            <button type="button" className="button button-small" onClick={() => setShowAll(!showAll)}>
              {showAll ? t("Show fewer") : t("Show all {count}", { count: supply.orders.length })}
            </button>
          ) : null}
        </details>
      ) : null}
    </section>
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
    mutationKey: ["purchase-request"],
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
    save.reset();
    const amount = typedNumber(quantity);
    if (quantity.trim() && Number.isNaN(amount)) { setProblem(t("Enter a plain number, like 1500 or 2.5.")); return; }
    if (!(amount > 0)) { setProblem(t("Enter a quantity more than zero.")); return; }
    if (send && !supplierId) { setProblem(t("Choose a supplier before ordering.")); return; }
    setProblem(null);
    if (!queryClient.isMutating({ mutationKey: ["purchase-request"] })) save.mutate(send);
  }

  return (
    <form className="card compact stack" data-guide="field:order-more-form" aria-label={t("Order more")} noValidate
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        submit(((event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value !== "draft");
      }}>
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
        <DatePicker id="purchase-expected" min={todayIso()} value={expectedOn} onChange={setExpectedOn} />
        <span className="small muted">{t("Today plus the supplier's lead time. Change it if the supplier gives a date.")}</span>
        {neededBy && expectedOn && expectedOn > neededBy
          ? <span className="error-text">{t("This arrives after it is needed.")}</span> : null}
      </div>
      {problem ? <p className="error-text" role="alert">{problem}</p> : null}
      {save.isError ? <p className="error-text" role="alert">{t("Could not save:")} {errorText(save.error)}</p> : null}
      <div className="page-actions">
        <button type="submit" className="button button-primary" disabled={save.isPending}>{t("Ordered from supplier")}</button>
        {/* A submit button too, so a wrong date in the form stops a draft as well. */}
        <button type="submit" value="draft" className="button" disabled={save.isPending}>{t("Save as draft")}</button>
        <button type="button" className="button" onClick={onDone}>{t("Close")}</button>
      </div>
    </form>
  );
}

/** Why Ping wants to buy this: the need against what was usable, with the numbers it saw when it drafted the purchase. */
function PurchaseWhy({ request, onClose }: { request: PurchaseRequestOut & { reason: PurchaseReason }; onClose: () => void }) {
  const t = useText();
  const { reason } = request;
  const unit = request.material_unit ?? "";
  const needed = Number(reason.needed);
  const forOthers = Math.max(Number(reason.stock) - Number(reason.usable), 0);
  const isOrder = reason.kind === "order";
  return (
    <Dialog open title={t("Why Ping wants to order {quantity} {unit} of {code}", { quantity: amount(request.quantity), unit, code: request.material_code ?? "" })}
      onClose={onClose} testId="purchase-why" footer={<button type="button" className="button" onClick={onClose}>{t("Close")}</button>}>
      <div className="stack">
        <SupplyRow label={t("Need")} scale={needed} unit={unit} parts={[
          isOrder ? { kind: "orders", label: t("Needed by {order}", { order: request.order_number ?? "" }), value: needed }
            : { kind: "minimum", label: t("Minimum"), value: needed },
        ]} />
        <SupplyRow label={t("Have")} scale={needed} unit={unit} parts={[
          { kind: "free", label: t("Usable"), value: Number(reason.usable) },
          { kind: "coming", label: t("Already ordered"), value: Number(reason.already_ordered) },
          { kind: "short", label: t("To order"), value: Number(request.quantity) },
        ]} />
        <dl className="purchase-why-facts">
          <dt>{t("In stock")}</dt>
          <dd>{amount(reason.stock)} {unit}{forOthers > 0 ? ` · ${t("{quantity} {unit} reserved for other orders", { quantity: amount(forOthers), unit })}` : ""}</dd>
          {request.needed_by ? <><dt>{t("Needed by")}</dt><dd>{formatDate(request.needed_by)}</dd></> : null}
          <dt>{t("Supplier")}</dt>
          <dd>{request.supplier_name ?? t("No supplier")}{request.supplier_name && reason.lead_time_days !== null
            ? ` · ${t("fastest, {days} days", { days: reason.lead_time_days })}` : ""}</dd>
        </dl>
        <p className="small muted">{t("Numbers from {date}, when Ping drafted this. Nothing is ordered until a person approves it.", { date: formatDate(request.created_at) })}</p>
      </div>
    </Dialog>
  );
}

type Editing = { id: string; kind: "date" | "receive" | "cancel"; value: string; supplierId?: string } | null;

export function PurchaseTable({ requests, showMaterial, isLoading, error, onRetry }: {
  requests: PurchaseRequestOut[]; showMaterial: boolean; isLoading?: boolean; error?: Error | null; onRetry?: () => void;
}) {
  const t = useText();
  const queryClient = useQueryClient();
  const canEdit = useCan("materials.manage");
  const canSeeOrders = useCan("orders.view");
  const [editing, setEditing] = useState<Editing>(null);
  const [quantityProblem, setQuantityProblem] = useState(false);
  const [explained, setExplained] = useState<(PurchaseRequestOut & { reason: PurchaseReason }) | null>(null);
  const draft = editing?.kind === "date" ? requests.find(row => row.id === editing.id && row.status === "draft") : undefined;
  const missingSupplier = draft && !draft.supplier_id ? draft.material_id : undefined;
  const supply = useQuery({
    queryKey: ["materials", missingSupplier, "supply"],
    enabled: Boolean(missingSupplier),
    queryFn: () => apiFetch<MaterialSupplyOut>(`/materials/${missingSupplier}/supply`),
  });

  const act = useMutation({
    mutationFn: ({ id, action, body }: { id: string; action: "send" | "receive" | "cancel"; body?: object }) =>
      apiFetch<PurchaseRequestOut>(`/purchase-requests/${id}/${action}`, { method: "POST", body: body ?? {} }),
    onSuccess: () => { setEditing(null); refreshPurchases(queryClient); },
  });

  function arrival(request: PurchaseRequestOut) {
    if (request.status === "received") return <span>{t("Arrived")} {formatDate(request.received_at)}</span>;
    if (request.status === "draft") return (
      <span className="muted">{t("Not sent yet")}{request.arrival_if_sent_today
        ? <span className="small"> · {t("about {date} if sent today", { date: formatDate(request.arrival_if_sent_today) })}</span> : null}</span>
    );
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

  function edit(next: Editing) {
    act.reset();
    setQuantityProblem(false);
    setEditing(next);
  }

  function actions(request: PurchaseRequestOut) {
    if (!canEdit || (request.status !== "draft" && request.status !== "sent")) return null;
    if (editing?.id === request.id) {
      if (editing.kind === "cancel") return (
        <span className="page-actions">
          <button type="button" className="button button-small button-danger" disabled={act.isPending}
            onClick={() => act.mutate({ id: request.id, action: "cancel" })}>{t("Yes, cancel it")}</button>
          <button type="button" className="button button-small" onClick={() => edit(null)}>{t("Keep")}</button>
        </span>
      );
      const isReceive = editing.kind === "receive";
      return (
        // A form, so a wrong date is refused instead of silently saving the old one, and Enter works.
        <form className="page-actions purchase-edit" noValidate onSubmit={(event) => {
          event.preventDefault();
          const problem = isReceive && !(typedNumber(editing.value) > 0);
          setQuantityProblem(problem);
          act.reset();
          if (problem) return;
          act.mutate(isReceive
            ? { id: request.id, action: "receive", body: { quantity: editing.value.trim() } }
            : { id: request.id, action: "send", body: { expected_on: editing.value || null, supplier_id: editing.supplierId } });
        }}>
          {missingSupplier && (supply.data?.suppliers.length ? (
            <Select aria-label={t("Supplier")} value={editing.supplierId ?? ""}
              onChange={event => setEditing({ ...editing, supplierId: event.target.value })}>
              <option value="">{t("Choose…")}</option>
              {supply.data.suppliers.map(choice => <option key={choice.supplier_id} value={choice.supplier_id}>
                {choice.supplier_name} · {t("{days} days", { days: choice.lead_time_days })}
              </option>)}
            </Select>
          ) : <span className="small muted">{supply.isPending ? "…" : supply.error ? errorText(supply.error) : t("Add a supplier for this material first")}</span>)}
          {isReceive
            ? <input aria-label={t("Quantity received")} inputMode="decimal" style={{ width: 90 }} value={editing.value}
                onChange={(event) => setEditing({ ...editing, value: event.target.value })} />
            : <DatePicker aria-label={t("Expected arrival")} min={todayIso()} value={editing.value} onChange={(value) => setEditing({ ...editing, value })} />}
          <button type="submit" className="button button-small button-primary" disabled={act.isPending || (!!missingSupplier && !editing.supplierId) || (!editing.value && (isReceive || request.status !== "draft"))}>
            {isReceive ? t("Receive") : request.status === "draft" ? t("Mark as sent") : t("Save date")}
          </button>
          <button type="button" className="button button-small" onClick={() => edit(null)}>{t("Back")}</button>
          {isReceive && quantityProblem ? <span className="error-text" role="alert">{t("Enter a quantity more than zero, like 1500 or 2.5.")}</span> : null}
        </form>
      );
    }
    return (
      <span className="page-actions">
        {request.status === "draft" ? (
          <button type="button" className="button button-small button-primary" disabled={act.isPending}
            onClick={() => edit({ id: request.id, kind: "date", value: request.expected_arrival ?? "" })}>{t("Approve purchase")}</button>
        ) : (
          <button type="button" className="button button-small"
            onClick={() => edit({ id: request.id, kind: "date", value: request.expected_arrival ?? "" })}>{t("Change date")}</button>
        )}
        {request.status === "sent" && <button type="button" className="button button-small"
          onClick={() => edit({ id: request.id, kind: "receive", value: String(Number(request.quantity)) })}>{t("Mark received")}</button>}
        <button type="button" className="button button-small" onClick={() => edit({ id: request.id, kind: "cancel", value: "" })}>{t("Cancel")}</button>
      </span>
    );
  }

  const columns: Column<PurchaseRequestOut>[] = [
    { key: "made", header: "Made", render: (request) => (
      <span>{formatDate(request.created_at)}{request.made_by
        ? <span className={request.made_by === "Ping" ? "badge badge-action" : "small muted"} style={{ marginLeft: 6 }}>
            {request.made_by === "Ping" ? t("by Ping") : t("by {name}", { name: request.made_by })}</span> : null}</span>
    ), sortValue: (request) => request.created_at ?? "" },
    { key: "material", header: "Material", hidden: !showMaterial, render: (request) => <span className="nowrap">{request.material_code ?? "—"}</span>, sortValue: (request) => request.material_code ?? "" },
    { key: "supplier", header: "Supplier", render: (request) => request.supplier_name ?? <span className="muted">{t("No supplier")}</span> },
    { key: "quantity", header: "Quantity", align: "right", render: (request) => (
      <span>{amount(request.quantity)} {request.material_unit ?? ""}
        {request.received_quantity && Number(request.received_quantity) !== Number(request.quantity)
          ? <span className="small muted"> ({t("got")} {amount(request.received_quantity)})</span> : null}</span>
    ), sortValue: (request) => Number(request.quantity) },
    { key: "why", header: "Why", hidden: !requests.some((request) => request.reason), render: (request) => {
      const { reason } = request;
      return reason ? (
        <button type="button" className="link-button" onClick={() => setExplained({ ...request, reason })}>
          {t(reason.kind === "order" ? "Needs {needed}, has {usable}" : "Minimum {needed}, has {usable}",
            { needed: amount(reason.needed), usable: amount(reason.usable) })}
        </button>
      ) : "—";
    } },
    { key: "order", header: "For order", render: (request) => !request.order_number ? "—"
      : canSeeOrders ? <Link className="nowrap" to={`/orders/${request.order_id}`}>{request.order_number}</Link> : request.order_number },
    { key: "needed", header: "Needed by", render: (request) => formatDate(request.needed_by), sortValue: (request) => request.needed_by ?? "9999" },
    { key: "status", header: "Status", render: (request) => (
      <><span className={request.status === "draft" ? "badge badge-warn" : request.is_late ? "badge badge-problem" : "badge"}>
        {t(STATUS_LABELS[request.status] ?? request.status)}</span>
      {PURCHASE_STEPS.includes(request.status) ? (
        <span className="purchase-track" aria-hidden="true">
          {PURCHASE_STEPS.map((step, index) => <i key={step} data-done={index <= PURCHASE_STEPS.indexOf(request.status) || undefined} />)}
        </span>
      ) : null}</>
    ) },
    { key: "arrival", header: "Expected arrival", render: arrival, sortValue: (request) => request.expected_arrival ?? request.received_at ?? "9999" },
    { key: "actions", header: "", hidden: !canEdit, render: actions },
  ];

  return (
    <>
      <DataTable columns={columns} rows={requests} rowKey={(request) => request.id} isLoading={isLoading} error={error}
        onRetry={onRetry} emptyText={t("No purchases yet. Ping drafts one here when an order is short, or press Order more.")} caption={t("Purchase history")} />
      {explained ? <PurchaseWhy request={explained} onClose={() => setExplained(null)} /> : null}
      {act.isError ? <p className="error-text" role="alert">{t("Could not save:")} {errorText(act.error)}</p> : null}
    </>
  );
}
