import { Select } from "../../components/Select";
import { DatePicker } from "../../components/DatePicker";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { apiFetch } from "../../api/client";
import type { CustomerOut, OrderState, OrderSummary, Page } from "../../api/types";
import { DataTable, type Column } from "../../components/DataTable";
import { formatDate } from "../../components/format";
import { errorText, serverText } from "../../components/server-text";
import { useListPlace, useUrlSearch } from "../../components/list-place";
import { PageHeader } from "../../components/PageHeader";
import { useChangedRows } from "../../components/use-changed-rows";
import { MasterSheet } from "./MasterSheet";
import { useCan } from "../../components/roles";
import { StageTrack } from "../../components/StageTrack";
import { OrderStatusBadge, orderGroup, orderLabel, orderTone } from "../../components/StatusBadge";
import { Icon } from "../../shell/icons";
import { STAGE_LABELS, STAGE_STATE_LABELS } from "../order-detail/OrderProgress";
import { DeleteOrderDialog } from "./DeleteOrderDialog";
import { UploadPoDrawer } from "./UploadPoDrawer";
import { useText } from "../../i18n/locale";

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

export function orderTitle(order: Pick<OrderSummary, "customer_name" | "customer_hint" | "po_number" | "order_number">): string {
  const parts = [order.customer_name || order.customer_hint, order.po_number ? `PO ${order.po_number}` : null].filter(Boolean);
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
    : (stage.label ? serverText(stage.label) : stateText);
  const secondaryLabel = stage.current_stage !== null && stage.label ? serverText(stage.label) : null;
  const finishedBadly = stage.current_stage === null && orderTone(order.status) === "problem";
  const why = [secondaryLabel === primary ? null : secondaryLabel, stage.blocker ? serverText(stage.blocker) : null].filter(Boolean).join(". ");
  return (
    <div className="orders-stage-cell" data-tooltip={why || undefined} data-stage-state={stage.state} data-testid={`order-stage-${order.id}`}>
      <span className="stage-state-pill">
        <strong>{primary}</strong>
        {stage.current_stage !== null ? <>{" "}<span className="muted">· {stateText}</span></> : null}
      </span>
      {finishedBadly ? null : <StageTrack stage={stage} />}
      {secondaryLabel ? <small className="orders-stage-label sr-only">{serverText(secondaryLabel)}</small> : null}
      {stage.blocker ? <small className="orders-stage-blocker sr-only">{serverText(stage.blocker)}</small> : null}
    </div>
  );
}

export function OrdersPage() {
  const t = useText();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const canUpload = useCan("orders.review");
  const canSeeProposals = useCan("assistant.actions", "email.send");
  const canDelete = useCan("orders.manage");
  // In the URL, so that a shortcut (Tutorials page) can open the upload.
  const uploadOpen = canUpload && searchParams.get("upload") === "1";
  const setUploadOpen = (open: boolean) => setSearchParams((current) => {
    const next = new URLSearchParams(current);
    if (open) next.set("upload", "1");
    else next.delete("upload");
    return next;
  }, { replace: true });
  const [deleting, setDeleting] = useState<OrderSummary | null>(null);
  const closeDelete = useCallback(() => setDeleting(null), []); // stable, or the dialog takes the focus again on every render
  const { search, setSearch, term } = useUrlSearch(searchParams, setSearchParams);
  const place = useListPlace("orders");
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
  const ordersPath = buildOrdersQuery({ ...filters, status: "", lateRiskOnly: false })
    + (term ? "&search=" + encodeURIComponent(term) : "");
  const enabled = searchParams.get("view") !== "master-sheet";
  const ordersQuery = useQuery({
    queryKey: ["orders", "browse", ordersPath], enabled,
    queryFn: ({ signal }) => apiFetch<Page<OrderSummary>>(ordersPath, { signal }),
  });
  const first = ordersQuery.data;
  const anchor = first?.items[0]?.id;
  const more = Boolean(enabled && first && anchor && first.total > first.items.length);
  const remaining = useQuery({
    queryKey: ["orders", "browse", ordersPath, "rest", anchor, first?.total],
    enabled: more,
    queryFn: async ({ signal }) => {
      if (!first || !anchor) return [];
      const pages = Math.ceil(first.total / first.page_size);
      const results: OrderSummary[] = [];
      for (let page = 2; page <= pages; page += 3) {
        const batches = await Promise.all(Array.from({ length: Math.min(3, pages - page + 1) }, (_, i) =>
          apiFetch<Page<OrderSummary>>(`${ordersPath}&page=${page + i}&through_id=${anchor}`, { signal })));
        for (const batch of batches) results.push(...batch.items);
      }
      return results;
    },
  });
  const partial = ordersQuery.isPending || (more && !remaining.data) || term !== search.trim();
  const customersQuery = useQuery({ queryKey: ["customers"], queryFn: () => apiFetch<CustomerOut[] | Page<CustomerOut>>("/customers") });
  const customers = Array.isArray(customersQuery.data) ? customersQuery.data : customersQuery.data?.items ?? [];

  const allItems = useMemo(() => {
    const search = filters.search.trim().toLowerCase();
    const unique = new Map((first?.items ?? []).map(row => [row.id, row]));
    if (more) for (const row of remaining.data ?? []) if (!unique.has(row.id)) unique.set(row.id, row);
    return [...unique.values()].filter(order => !search || [order.order_number, order.po_number, order.customer_name, order.customer_hint]
      .some(value => value?.toLowerCase().includes(search)));
  }, [first, more, remaining.data, filters.search]);
  const changedRows = useChangedRows(allItems, {
    scope: ordersPath, ready: !partial,
    rowKey: (order) => order.id,
    signature: (order) => [order.status, order.stage?.current_stage, order.stage?.state, order.stage?.blocker,
      order.due_date, order.promised_date, order.late_risk].join("|"),
  });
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
        {!order.customer_name && order.customer_hint
          ? <strong className="order-name-hint" title={order.customer_hint}>{order.customer_hint}</strong>
          : <strong>{order.customer_name || order.order_number}</strong>}
        <span className="small muted nowrap" data-testid="order-code">{order.order_number}</span>
        {!order.customer_name && order.customer_hint ? <span className="small muted">{t("Customer not matched yet")}</span> : null}
      </span>
    ), sortValue: (order) => orderTitle(order) },
    { key: "po", header: "Customer PO", render: (order) => order.po_number ?? <span className="muted">—</span>, sortValue: (order) => order.po_number ?? "" },
    { key: "stage", header: "Stage", render: (order) => <CompactStageCell order={order} />, sortValue: (order) => order.stage?.current_stage ?? "" },
    { key: "status", header: "Status", render: (order) => <OrderStatusBadge state={order.status} />, sortValue: (order) => ORDER_STATES.findIndex(state => state === orderGroup(order.status)) },
    { key: "due", header: "Due", render: (order) => <span className="nowrap">{formatDate(order.due_date)}</span>, sortValue: (order) => order.due_date ?? "9999" },
    { key: "promised", header: "Promised", render: (order) => <span className="nowrap">{formatDate(order.promised_date)}</span> },
    { key: "risk", header: "Late risk", render: (order) => (order.late_risk ? <span className="badge badge-problem">{t("At risk")}</span> : <span className="muted">—</span>) },
    { key: "delete", header: "Actions", hidden: !canDelete || !rows.some((order) => order.status === "COMPLETED"),
      render: (order) => order.status === "COMPLETED" ? (
        // The row itself opens the order, on a click and on Enter.
        <button type="button" className="button button-small" data-testid={`delete-order-${order.id}`}
          aria-label={t("Delete {order}", { order: order.order_number })}
          onClick={(event) => { event.stopPropagation(); setDeleting(order); }}
          onKeyDown={(event) => event.stopPropagation()}>{t("Delete")}</button>
      ) : null },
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

  const hiddenFilters = [filters.status && filters.status !== "IN_PRODUCTION" && filters.status !== "COMPLETED",
    filters.customerId, filters.dueBefore].filter(Boolean).length;
  const [filtersOpen, setFiltersOpen] = useState(hiddenFilters > 0);
  const filtered = Boolean(search.trim() || filters.status || filters.customerId || filters.dueBefore || filters.lateRiskOnly || needsDecisionOnly);
  function clearFilters() {
    setSearch("");
    update({ status: "", customerId: "", dueBefore: "", lateRiskOnly: false }, false);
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
      <PageHeader title={t("Orders")} subtitle={t("{count} orders", { count: partial ? "…" : rows.length })}
        actions={<>
          <Link to="/orders?view=master-sheet" className="button">{t("Master Sheet")}</Link>
          {canSeeProposals && needsDecisionOnly ? (
            <Link to="/approvals?view=chat" className="button">{t("Pending proposals")}</Link>
          ) : null}
          {canUpload ? <button type="button" className="button button-primary" data-guide="upload-po" onClick={() => setUploadOpen(true)}>{t("Upload PO")}</button> : null}
        </>} />
      <div className="orders-tools">
        <div className="segment-bar" role="group" aria-label={t("Quick order views")}>
          <button type="button" className="segment-pill" aria-pressed={showAll} onClick={() => applySegment("all")}>
            {t("All")} <span className="segment-pill-count">{partial ? "…" : counts.total}</span>
          </button>
          <button type="button" className="segment-pill" aria-pressed={needsDecisionOnly} onClick={() => applySegment("decision")}>
            {t("Needs decision")} <span className="segment-pill-count">{partial ? "…" : counts.waiting}</span>
          </button>
          <button type="button" className="segment-pill" aria-pressed={filters.lateRiskOnly} onClick={() => applySegment("risk")}>
            {t("Late risk")} <span className="segment-pill-count">{partial ? "…" : counts.late}</span>
          </button>
          <button type="button" className="segment-pill" aria-pressed={filters.status === "IN_PRODUCTION"} onClick={() => applySegment("production")}>
            {t("In production")} <span className="segment-pill-count">{partial ? "…" : counts.inProd}</span>
          </button>
          <button type="button" className="segment-pill" aria-pressed={filters.status === "COMPLETED"} onClick={() => applySegment("completed")}>
            {t("Completed")} <span className="segment-pill-count">{partial ? "…" : counts.done}</span>
          </button>
        </div>
        <div className="orders-search-row" role="search">
          <input id="order-search" type="search" data-guide="field:order-search" maxLength={300} aria-label={t("Search")} placeholder={t("Order, PO or customer")}
            value={search} onChange={(event) => setSearch(event.target.value)} />
          <button type="button" className="button" aria-expanded={filtersOpen} aria-controls="order-filters"
            onClick={() => setFiltersOpen(!filtersOpen)}>
            <Icon name="filter" size={15} />{t("Filters")}
            {hiddenFilters > 0 ? <span className="segment-pill-count">{hiddenFilters}</span> : null}
          </button>
          {filtered && rows.length > 0 ? <button type="button" className="link-button small" onClick={clearFilters}>{t("Clear filters")}</button> : null}
        </div>
      </div>
      <div className="filter-bar" id="order-filters" hidden={!filtersOpen}>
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
        <div className="filter-checks">
          <label className="row small">
            <input type="checkbox" checked={groupByCustomer} data-testid="group-by-customer"
              onChange={(event) => toggleGroup(event.target.checked)} />
            {t("Group by customer")}
          </label>
        </div>
      </div>
      {more && remaining.isError && <p role="alert">{errorText(remaining.error)}{" "}
        <button className="button" onClick={() => void remaining.refetch()}>{t("Retry")}</button></p>}
      <DataTable columns={columns} rows={rows} rowKey={(order) => order.id}
        onRowClick={(order) => navigate(`/orders/${order.id}`)}
        rowClassName={(order) => [
          (order.stage?.state === "waiting" || orderTone(order.status) === "action") ? "row-action" : order.late_risk ? "row-warning" : "",
          groupStarts.has(order.id) ? "row-group-start" : "",
          changedRows.has(order.id) ? "row-changed" : "",
        ].join(" ").trim()}
        isLoading={ordersQuery.isPending} error={ordersQuery.error} onRetry={() => void ordersQuery.refetch()}
        place={place}
        emptyAction={filtered ? <button type="button" className="button" onClick={clearFilters}>{t("Clear filters")}</button> : undefined}
        emptyText={t("No orders match these filters.")} caption={t("Orders")} guide="order-rows" />
      {deleting ? <DeleteOrderDialog order={deleting} onClose={closeDelete} /> : null}
      <UploadPoDrawer open={uploadOpen} onClose={() => setUploadOpen(false)} />
    </div>
  );
}
