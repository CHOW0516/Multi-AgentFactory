import { Select } from "../../components/Select";
import { DatePicker } from "../../components/DatePicker";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { apiFetch } from "../../api/client";
import type { CustomerOut, OrderState, OrderSummary, Page } from "../../api/types";
import { DataTable, type Column } from "../../components/DataTable";
import { formatDate } from "../../components/format";
import { PageHeader } from "../../components/PageHeader";
import { MasterSheet } from "./MasterSheet";
import { useCan } from "../../components/roles";
import { OrderStatusBadge, orderGroup, orderLabel, orderTone } from "../../components/StatusBadge";
import { Icon } from "../../shell/icons";
import { STAGE_LABELS, STAGE_STATE_ICONS, STAGE_STATE_LABELS } from "../order-detail/OrderProgress";
import { UploadPoDrawer } from "./UploadPoDrawer";
import { useText } from "../../i18n/locale";

/** A name people can read and say: "Coral Sdn Bhd · PO CORAL-PO-20277". The order code shows underneath. */
const GROUP_KEY = "orders-group-by-customer";

function customerKey(order: Pick<OrderSummary, "customer_name">): string {
  return (order.customer_name ?? "").trim().toLowerCase();
}

/** Orders of one customer together (A to Z, orders without a customer last), keeping the list order inside each. */
export function groupedByCustomer<Row extends Pick<OrderSummary, "customer_name">>(orders: Row[]): Row[] {
  return orders
    .map((order, index) => ({ order, index }))
    .sort((first, second) => {
      const [left, right] = [customerKey(first.order), customerKey(second.order)];
      if (left !== right) return !left ? 1 : !right ? -1 : left.localeCompare(right);
      return first.index - second.index;
    })
    .map(({ order }) => order);
}

export function orderTitle(order: Pick<OrderSummary, "customer_name" | "po_number" | "order_number">): string {
  const parts = [order.customer_name, order.po_number ? `PO ${order.po_number}` : null].filter(Boolean);
  return parts.length ? parts.join(" · ") : order.order_number;
}

export const ORDER_STATES: OrderState[] = [
  "RECEIVED", "EXTRACTED", "NEEDS_FIELD_CHECK", "DESIGNING", "VERIFIED", "PLANNED", "WAITING_APPROVAL",
  "RECHECKING", "CONFIRMED", "REPLY_DRAFTED", "IN_PRODUCTION", "COMPLETED",
  "DECLINED", "REPLAN_NEEDED", "SCHEDULE_BLOCKED", "FAILED", "WAITING_CUSTOMER", "CANCELLED", "SENDER_REVIEW", "NOT_PO",
];

interface OrderFilters { status: string; customerId: string; dueBefore: string; lateRiskOnly: boolean; search: string }

export function buildOrdersQuery(filters: OrderFilters): string {
  const query = new URLSearchParams({ page_size: "200" });
  if (filters.status) query.set("status", filters.status);
  if (filters.customerId) query.set("customer_id", filters.customerId);
  if (filters.dueBefore) query.set("due_to", filters.dueBefore);
  if (filters.lateRiskOnly) query.set("late_risk", "true");
  return `/orders?${query.toString()}`;
}

export function CompactStageCell({ order }: { order: OrderSummary }) {
  const t = useText();
  const stage = order.stage;
  if (!stage) return <span className="muted">—</span>;
  const stateText = t(STAGE_STATE_LABELS[stage.state]);
  const primary = stage.current_stage
    ? t(STAGE_LABELS[stage.current_stage])
    : (stage.label ? t(stage.label) : stateText);
  const secondaryLabel = stage.current_stage !== null && stage.label ? stage.label : null;
  return (
    <div className="orders-stage-cell" data-stage-state={stage.state} data-testid={`order-stage-${order.id}`}>
      <span className="stage-state-pill">
        <Icon name={STAGE_STATE_ICONS[stage.state]} size={14} />
        <strong>{primary}</strong>
        {stage.current_stage !== null ? <>{" "}<span className="muted">· {stateText}</span></> : null}
      </span>
      {secondaryLabel ? <small className="orders-stage-label">{secondaryLabel}</small> : null}
      {stage.blocker ? <small className="orders-stage-blocker">{stage.blocker}</small> : null}
    </div>
  );
}

export function OrdersPage() {
  const t = useText();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const canUpload = useCan("orders.review");
  const canSeeProposals = useCan("assistant.actions", "email.send");
  const [uploadOpen, setUploadOpen] = useState(false);
  const [search, setSearch] = useState("");
  const filters: OrderFilters = {
    status: orderGroup(searchParams.get("status") ?? ""),
    customerId: searchParams.get("customer_id") ?? "",
    dueBefore: searchParams.get("due_to") ?? "",
    lateRiskOnly: searchParams.get("late_risk") === "true",
    search,
  };
  const needsDecisionOnly = searchParams.get("needs_decision") === "1";
  const [groupByCustomer, setGroupByCustomer] = useState(() => localStorage.getItem(GROUP_KEY) === "on");
  const toggleGroup = (on: boolean) => { setGroupByCustomer(on); localStorage.setItem(GROUP_KEY, on ? "on" : "off"); };
  // All quick views share one population so a late production order counts in both.
  const ordersPath = buildOrdersQuery({ ...filters, status: "", lateRiskOnly: false });
  const ordersQuery = useQuery({
    queryKey: ["orders", "browse", ordersPath],
    enabled: searchParams.get("view") !== "master-sheet",
    queryFn: async ({ signal }) => {
      const first = await apiFetch<Page<OrderSummary>>(ordersPath, { signal });
      const items = new Map(first.items.map(order => [order.id, order]));
      for (let page = 2; page <= Math.ceil(first.total / first.page_size); page++) {
        const batch = await apiFetch<Page<OrderSummary>>(`${ordersPath}&page=${page}`, { signal });
        if (!batch.items.length) break;
        for (const order of batch.items) items.set(order.id, order);
      }
      return [...items.values()];
    },
  });
  const customersQuery = useQuery({ queryKey: ["customers"], queryFn: () => apiFetch<CustomerOut[] | Page<CustomerOut>>("/customers") });
  const customers = Array.isArray(customersQuery.data) ? customersQuery.data : customersQuery.data?.items ?? [];

  const allItems = useMemo(() => {
    const search = filters.search.trim().toLowerCase();
    return (ordersQuery.data ?? []).filter(order => !search || [order.order_number, order.po_number, order.customer_name]
      .some(value => value?.toLowerCase().includes(search)));
  }, [ordersQuery.data, filters.search]);
  const counts = useMemo(() => {
    let waiting = 0;
    let late = 0;
    let inProd = 0;
    let done = 0;
    for (const order of allItems) {
      if (order.stage?.state === "waiting") waiting++;
      if (order.late_risk) late++;
      if (orderGroup(order.status) === "IN_PRODUCTION") inProd++;
      if (order.status === "COMPLETED") done++;
    }
    return { total: allItems.length, waiting, late, inProd, done };
  }, [allItems]);

  const rows = useMemo(() => {
    let items = allItems;
    if (needsDecisionOnly) {
      items = items.filter((order) => order.stage?.state === "waiting");
    }
    if (filters.status) items = items.filter(order => orderGroup(order.status) === filters.status);
    if (filters.lateRiskOnly) items = items.filter(order => order.late_risk);
    return groupByCustomer ? groupedByCustomer(items) : items;
  }, [allItems, filters.status, filters.lateRiskOnly, needsDecisionOnly, groupByCustomer]);
  // First order of each customer gets a divider line when grouped.
  const groupStarts = useMemo(() => new Set(groupByCustomer
    ? rows.filter((order, index) => index === 0 || customerKey(rows[index - 1]) !== customerKey(order)).map((order) => order.id)
    : []), [rows, groupByCustomer]);

  const columns: Column<OrderSummary>[] = [
    { key: "order", header: "Order", render: (order) => (
      <span className="order-name">
        <strong>{orderTitle(order)}</strong>
        <span className="small muted" data-testid="order-code">{order.order_number}</span>
      </span>
    ), sortValue: (order) => orderTitle(order) },
    { key: "stage", header: "Stage", render: (order) => <CompactStageCell order={order} />, sortValue: (order) => order.stage?.current_stage ?? "" },
    { key: "status", header: "Status", render: (order) => <OrderStatusBadge state={order.status} />, sortValue: (order) => ORDER_STATES.findIndex(state => state === orderGroup(order.status)) },
    { key: "due", header: "Due", render: (order) => formatDate(order.due_date), sortValue: (order) => order.due_date ?? "9999" },
    { key: "promised", header: "Promised", render: (order) => formatDate(order.promised_date) },
    { key: "risk", header: "Late risk", render: (order) => (order.late_risk ? <span className="badge badge-problem">{t("At risk")}</span> : <span className="muted">—</span>) },
  ];

  function update(change: Partial<OrderFilters>, decision = needsDecisionOnly) {
    const next = new URLSearchParams(searchParams);
    const values = { ...filters, ...change };
    for (const [key, value] of Object.entries({
      status: values.status, customer_id: values.customerId, due_to: values.dueBefore,
      late_risk: values.lateRiskOnly ? "true" : "", needs_decision: decision ? "1" : "",
    })) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    setSearchParams(next, { replace: true });
  }

  const showAll = !needsDecisionOnly && !filters.lateRiskOnly && !filters.status;

  function applySegment(segment: "all" | "decision" | "risk" | "production" | "completed") {
    update({
      status: segment === "production" ? "IN_PRODUCTION" : segment === "completed" ? "COMPLETED" : "",
      lateRiskOnly: segment === "risk",
    }, segment === "decision");
  }

  if (searchParams.get("view") === "master-sheet") return <MasterSheet />;
  return (
    <div>
      <PageHeader title={t("Orders")} subtitle={t("{count} orders", { count: ordersQuery.isPending ? "…" : rows.length })}
        actions={<>
          <Link to="/orders?view=master-sheet" className="button">{t("Master Sheet")}</Link>
          {canSeeProposals && needsDecisionOnly ? (
            <Link to="/approvals?view=chat" className="button">{t("Pending proposals")}</Link>
          ) : null}
          {canUpload ? <button type="button" className="button button-primary" onClick={() => setUploadOpen(true)}>{t("Upload PO")}</button> : null}
        </>} />
      <div className="segment-bar" role="group" aria-label={t("Quick order views")}>
        <button type="button" className="segment-pill" aria-pressed={showAll} onClick={() => applySegment("all")}>
          {t("All")} <span className="segment-pill-count">{counts.total}</span>
        </button>
        <button type="button" className="segment-pill" aria-pressed={needsDecisionOnly} onClick={() => applySegment("decision")}>
          {t("Needs decision")} <span className="segment-pill-count">{counts.waiting}</span>
        </button>
        <button type="button" className="segment-pill" aria-pressed={filters.lateRiskOnly} onClick={() => applySegment("risk")}>
          {t("Late risk")} <span className="segment-pill-count">{counts.late}</span>
        </button>
        <button type="button" className="segment-pill" aria-pressed={filters.status === "IN_PRODUCTION"} onClick={() => applySegment("production")}>
          {t("In production")} <span className="segment-pill-count">{counts.inProd}</span>
        </button>
        <button type="button" className="segment-pill" aria-pressed={filters.status === "COMPLETED"} onClick={() => applySegment("completed")}>
          {t("Completed")} <span className="segment-pill-count">{counts.done}</span>
        </button>
      </div>
      <div className="filter-bar" role="search">
        <div className="field">
          <label htmlFor="order-search">{t("Search")}</label>
          <input id="order-search" placeholder={t("Order, PO or customer")} value={filters.search} onChange={(event) => setSearch(event.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="order-status">{t("Status")}</label>
          <Select id="order-status" value={filters.status} onChange={(event) => update({ status: event.target.value })}>
            <option value="">{t("All")}</option>
            {ORDER_STATES.map((state) => <option key={state} value={state}>{orderLabel(state)}</option>)}
          </Select>
        </div>
        <div className="field">
          <label htmlFor="order-customer">{t("Customer")}</label>
          <Select id="order-customer" value={filters.customerId} onChange={(event) => update({ customerId: event.target.value })}>
            <option value="">{t("All")}</option>
            {customers.map((customer) => <option key={customer.id} value={customer.id}>{customer.name}</option>)}
          </Select>
        </div>
        <div className="field">
          <label htmlFor="order-due">{t("Due by")}</label>
          <DatePicker id="order-due" value={filters.dueBefore} onChange={(dueBefore) => update({ dueBefore })} />
        </div>
        <label className="row small">
          <input type="checkbox" checked={needsDecisionOnly} data-testid="filter-needs-decision"
            onChange={(event) => update({}, event.target.checked)} />
          {t("Needs decision")}
        </label>
        <label className="row small">
          <input type="checkbox" checked={groupByCustomer} data-testid="group-by-customer"
            onChange={(event) => toggleGroup(event.target.checked)} />
          {t("Group by customer")}
        </label>
        <label className="row small">
          <input type="checkbox" checked={filters.lateRiskOnly} onChange={(event) => update({ lateRiskOnly: event.target.checked })} />
          {t("Late risk only")}
        </label>
      </div>
      <DataTable columns={columns} rows={rows} rowKey={(order) => order.id}
        onRowClick={(order) => navigate(`/orders/${order.id}`)}
        rowClassName={(order) => [
          (order.stage?.state === "waiting" || orderTone(order.status) === "action") ? "row-action" : order.late_risk ? "row-warning" : "",
          groupStarts.has(order.id) ? "row-group-start" : "",
        ].join(" ").trim()}
        isLoading={ordersQuery.isPending} error={ordersQuery.error} onRetry={() => void ordersQuery.refetch()}
        emptyText={t("No orders match these filters.")} caption={t("Orders")} />
      <UploadPoDrawer open={uploadOpen} onClose={() => setUploadOpen(false)} />
    </div>
  );
}
