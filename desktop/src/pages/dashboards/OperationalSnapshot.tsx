// Real-data operational snapshot cards (docs/plans/dashboard-audit.md).
// Every card is gated by department capability and reads only existing REST endpoints.
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { apiFetch, retryLiveSync, useLiveConnectionStatus } from "../../api/client";
import type {
  ApprovalSummary, AttentionItem, FloorOut, MachineOut, MachineStatus,
  MaterialOut, OrderState, OrderSummary, Page, PurchaseRequestOut, ScheduleOut,
} from "../../api/types";
import { itemsOf } from "../../components/api-helpers";
import { addDays, formatDate, formatNumber, stateLabel, timeSince, todayIso } from "../../components/format";
import { serverText } from "../../components/server-text";
import { ErrorState, LoadingSkeleton, QueryState } from "../../components/QueryState";
import { useCan } from "../../components/roles";
import { DaysLeft } from "../../components/DaysLeft";
import { StageTrack } from "../../components/StageTrack";
import { OrderStatusBadge } from "../../components/StatusBadge";
import { useText } from "../../i18n/locale";
import { Icon } from "../../shell/icons";
import { statusColor } from "../../theme/theme-store";
import { sortApprovals } from "../approvals/ApprovalsPage";
import { proposalLabels, type ActionProposal } from "../approvals/proposal-types";
import { nameText } from "../../i18n/names";

const CLOSED_ORDER_STATES = new Set<OrderState>(["COMPLETED", "CANCELLED", "REJECTED", "DECLINED"]);
const INTAKE_ATTENTION_STATES = new Set<OrderState>([
  "RECEIVED", "EXTRACTED", "SENDER_REVIEW", "NEEDS_FIELD_CHECK",
  "FAILED", "REPLY_DRAFTED", "WAITING_CUSTOMER",
]);
const MACHINE_STATUSES: MachineStatus[] = ["running", "idle", "setup", "down", "maintenance"];

function CardAction({ to, label }: { to: string; label: string }) {
  return (
    <Link className="ops-card-action" to={to}>
      <span>{label}</span>
      <Icon name="chevron-right" size={13} />
    </Link>
  );
}

function MachineAvailabilityCard() {
  const t = useText();
  const query = useQuery({
    queryKey: ["floor"],
    queryFn: () => apiFetch<FloorOut>("/floor"),
    refetchInterval: 30_000,
  });

  return (
    <section className="ops-card" aria-labelledby="ops-machines-heading" data-testid="ops-machines">
      <header className="ops-card-head">
        <h3 id="ops-machines-heading">{t("Machine availability & telemetry")}</h3>
        <CardAction to="/" label={t("Open floor")} />
      </header>
      <QueryState query={query}>
        {(floor) => {
          const machines = floor.machines ?? [];
          if (!machines.length) return <p className="empty-state">{t("No machines configured yet.")}</p>;
          const counts = new Map<MachineStatus, number>();
          for (const machine of machines) counts.set(machine.status, (counts.get(machine.status) ?? 0) + 1);
          const downOrMaint = machines.filter((m) => m.status === "down" || m.status === "maintenance");
          // Telemetry health is kept distinct from machine breakdowns (CONTRACT §5).
          const telemetryIssues = machines.filter(
            (m) => m.telemetry?.state === "stale" || m.telemetry?.state === "disconnected",
          );
          const total = machines.length || 1;
          return (
            <div className="ops-card-body">
              {/* Segmented fleet health bar */}
              <div className="kpi-seg-bar" aria-hidden="true">
                {MACHINE_STATUSES.map((status) => {
                  const count = counts.get(status) ?? 0;
                  if (!count) return null;
                  return (
                    <span
                      key={status}
                      style={{ width: `${(count / total) * 100}%`, background: statusColor(status) }}
                    />
                  );
                })}
              </div>
              <div className="ops-status-pills">
                {MACHINE_STATUSES.map((status) => {
                  const count = counts.get(status) ?? 0;
                  if (count === 0 && status !== "running" && status !== "down") return null;
                  const toneClass = status === "down" && count > 0
                    ? "badge-problem"
                    : status === "running" && count > 0
                      ? "badge-ok"
                      : status === "setup" && count > 0
                        ? "badge-warn"
                        : "";
                  return (
                    <span key={status} className={`badge ${toneClass}`}>
                      {count} {t(stateLabel(status))}
                    </span>
                  );
                })}
              </div>

              {/* Unified Live Fleet & PLC Matrix (zero machine duplication) */}
              <div className="fleet-matrix">
                {machines.slice(0, 8).map((machine) => {
                  const hasTelemetryIssue = machine.telemetry?.state === "stale" || machine.telemetry?.state === "disconnected";
                  const statusTone = machine.status === "down"
                    ? "badge-problem"
                    : machine.status === "setup"
                      ? "badge-warn"
                      : machine.status === "maintenance"
                      ? "badge-action"
                      : machine.status === "running"
                        ? "badge-ok"
                        : "";
                  return (
                    <Link
                      key={machine.id}
                      className="fleet-tile"
                      to={`/?machine=${encodeURIComponent(machine.code)}`}
                      data-status={machine.status}
                    >
                      <div className="fleet-tile-head">
                        <span className="fleet-tile-left">
                          <span className="status-dot" style={{ background: statusColor(machine.status) }} aria-hidden="true" />
                          <strong className="fleet-tile-code">{machine.code}</strong>
                        </span>
                        <span className="fleet-tile-right">{Math.round(machine.utilisation_today ?? 0)}%</span>
                      </div>
                      <div className="fleet-tile-sub">
                        {hasTelemetryIssue ? (
                          <>
                            <span className="badge badge-warn">
                              {machine.telemetry?.state === "disconnected" ? t("Telemetry disconnected") : t("Telemetry stale")}
                            </span>
                            <small>{t("Signal issue — not a breakdown")}</small>
                          </>
                        ) : (
                          <>
                            <span className={`badge ${statusTone}`}>{t(stateLabel(machine.status))}</span>
                            <small>{machine.current_order_number ?? nameText(machine.name)}</small>
                          </>
                        )}
                      </div>
                    </Link>
                  );
                })}
              </div>

              {downOrMaint.length === 0 && telemetryIssues.length === 0 && (
                <p className="muted small" style={{ margin: 0 }}>{t("All machines available with healthy signals.")}</p>
              )}
            </div>
          );
        }}
      </QueryState>
    </section>
  );
}

function DeliveryRiskCard({ ordersQuery }: { ordersQuery: ReturnType<typeof useOrdersSnapshotQuery> }) {
  const t = useText();
  const today = todayIso();

  return (
    <section className="ops-card" aria-labelledby="ops-delivery-heading" data-testid="ops-delivery-risk">
      <header className="ops-card-head">
        <h3 id="ops-delivery-heading">{t("Delivery risk watchlist")}</h3>
        <CardAction to="/orders" label={t("All orders")} />
      </header>
      <QueryState query={ordersQuery}>
        {(page) => {
          const atRisk = page.items
            .filter((order) => {
              if (CLOSED_ORDER_STATES.has(order.status)) return false;
              const target = order.promised_date ?? order.due_date;
              return order.late_risk || Boolean(target && target < today);
            })
            .sort((a, b) => (a.promised_date ?? a.due_date ?? "9999").localeCompare(b.promised_date ?? b.due_date ?? "9999"));
          if (!atRisk.length) return <p className="empty-state">{t("No open orders are currently projected late.")}</p>;
          return (
            <ul className="ops-list">
              {atRisk.slice(0, 6).map((order) => {
                const target = order.promised_date ?? order.due_date;
                const overdue = Boolean(target && target < today);
                return (
                  <li key={order.id}>
                    <span className={`badge ${overdue ? "badge-problem" : "badge-warn"}`}>
                      {overdue ? t("Overdue") : t("At risk")}
                    </span>
                    <span className="ops-row-main">
                      <Link className="ops-row-link mono" to={`/orders/${order.id}`}><strong>{order.order_number}</strong></Link>
                      <small>{order.customer_name ?? order.customer_hint ?? t("Customer")}</small>
                      {order.stage?.current_stage ? <StageTrack stage={order.stage} /> : null}
                    </span>
                    <DaysLeft date={target} />
                  </li>
                );
              })}
            </ul>
          );
        }}
      </QueryState>
    </section>
  );
}

function ClientRequestsCard({ ordersQuery }: { ordersQuery: ReturnType<typeof useOrdersSnapshotQuery> }) {
  const t = useText();
  const attentionQuery = useQuery({
    queryKey: ["attention"],
    queryFn: () => apiFetch<AttentionItem[]>("/attention"),
    refetchInterval: 60_000,
  });

  return (
    <section className="ops-card" aria-labelledby="ops-intake-heading" data-testid="ops-client-requests">
      <header className="ops-card-head">
        <h3 id="ops-intake-heading">{t("Client requests & intake queue")}</h3>
        <CardAction to="/orders" label={t("Review orders")} />
      </header>
      <QueryState query={ordersQuery}>
        {(page) => {
          const waitingOrders = page.items.filter((order) => INTAKE_ATTENTION_STATES.has(order.status));
          const replyItems = (attentionQuery.data ?? []).filter(
            (item) => item.kind === "customer_replied" || item.kind === "customer_silent",
          );
          if (!waitingOrders.length && !replyItems.length) {
            return <p className="empty-state">{t("All orders are moving — no manual steps or replies waiting.")}</p>;
          }
          return (
            <ul className="ops-list">
              {replyItems.slice(0, 3).map((item) => (
                <li key={`reply-${item.kind}-${item.link}-${item.title}`}>
                  <span className={`badge ${item.severity === "high" ? "badge-problem" : "badge-warn"}`}>
                    {item.kind === "customer_replied" ? t("Reply") : t("Waiting")}
                  </span>
                  <span className="ops-row-main">
                    <Link className="ops-row-link" to={item.link}><strong>{t(item.title)}</strong></Link>
                    {item.detail ? <small>{t(item.detail)}</small> : null}
                  </span>
                </li>
              ))}
              {waitingOrders.slice(0, Math.max(1, 6 - Math.min(replyItems.length, 3))).map((order) => (
                <li key={order.id}>
                  <OrderStatusBadge state={order.status} />
                  <span className="ops-row-main">
                    <Link className="ops-row-link mono" to={`/orders/${order.id}`}><strong>{order.order_number}</strong></Link>
                    <small>{order.customer_name ?? order.customer_hint ?? t("Customer")}{order.due_date ? ` — ${t("Due")} ${formatDate(order.due_date)}` : ""}</small>
                  </span>
                </li>
              ))}
            </ul>
          );
        }}
      </QueryState>
    </section>
  );
}

function MaterialShortagesCard() {
  const t = useText();
  const materialsQuery = useQuery({
    queryKey: ["materials"],
    queryFn: () => apiFetch<MaterialOut[] | Page<MaterialOut>>("/materials"),
  });
  const requestsQuery = useQuery({
    queryKey: ["materials", "purchase-requests"],
    queryFn: () => apiFetch<PurchaseRequestOut[] | Page<PurchaseRequestOut>>("/purchase-requests"),
  });

  const isPending = materialsQuery.isPending || requestsQuery.isPending;
  const error = materialsQuery.error ?? requestsQuery.error;
  const materials = itemsOf(materialsQuery.data);
  const byId = new Map(materials.map((m) => [m.id, m]));
  const lowStock = materials.filter((m) => Number(m.available) < Number(m.min_stock));
  const staleCounts = materials.filter((m) => m.warnings.length > 0 && Number(m.available) >= Number(m.min_stock));
  const openPrs = itemsOf(requestsQuery.data).filter((pr) => pr.status === "draft" || pr.status === "sent");

  return (
    <section className="ops-card" aria-labelledby="ops-materials-heading" data-testid="ops-materials">
      <header className="ops-card-head">
        <h3 id="ops-materials-heading">{t("Material shortages & purchase requests")}</h3>
        <CardAction to="/materials" label={t("Open materials")} />
      </header>
      {isPending ? <LoadingSkeleton rows={4} /> : error ? (
        <ErrorState error={error} onRetry={() => { void materialsQuery.refetch(); void requestsQuery.refetch(); }} />
      ) : lowStock.length === 0 && openPrs.length === 0 && staleCounts.length === 0 ? (
        <p className="empty-state">{t("No material shortages or open purchase requests.")}</p>
      ) : (
        <ul className="ops-list">
          {lowStock.slice(0, 4).map((mat) => {
            const avail = Math.max(0, Number(mat.available));
            const min = Math.max(1, Number(mat.min_stock));
            const pct = Math.min(100, Math.round((avail / min) * 100));
            return (
              <li key={mat.id}>
                <span className="badge badge-problem">{t("Low stock")}</span>
                <span className="ops-row-main">
                  <Link className="ops-row-link mono" to={`/materials/${mat.id}`}><strong>{mat.code}</strong></Link>
                  <small className="inline-icon">
                    <span>{formatNumber(mat.available)} / {formatNumber(mat.min_stock)} {mat.unit}</span>
                    {mat.warnings.length > 0 ? (
                      <span className="inline-icon inline-icon-warn">
                        <Icon name="warning" size={12} /> {t("Stale count")}
                      </span>
                    ) : null}
                  </small>
                  <div className="stock-gauge-track" aria-hidden="true" style={{ marginTop: 3 }}>
                    <div className="stock-gauge-fill" data-low="true" style={{ width: `${Math.max(4, pct)}%` }} />
                  </div>
                </span>
              </li>
            );
          })}
          {openPrs.slice(0, 4).map((pr) => {
            const mat = byId.get(pr.material_id);
            return (
              <li key={pr.id}>
                <span className="badge badge-action">{t("PR")} · {t(pr.status)}</span>
                <span className="ops-row-main">
                  <strong className="mono">{mat?.code ?? t("Material")}</strong>
                  <small>{formatNumber(pr.quantity)} {mat?.unit ?? ""} — {t("Needed")} {formatDate(pr.needed_by)}</small>
                </span>
              </li>
            );
          })}
          {lowStock.length === 0 && openPrs.length === 0 && staleCounts.slice(0, 3).map((mat) => (
            <li key={`warn-${mat.id}`}>
              <span className="badge badge-warn">{t("Stale count")}</span>
              <span className="ops-row-main">
                <strong className="mono">{mat.code}</strong>
                <small>{serverText(mat.warnings[0])}</small>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function PendingApprovalsCard({ canSeeApprovals, canSeeProposals }: { canSeeApprovals: boolean; canSeeProposals: boolean }) {
  const t = useText();
  const canSeeOrders = useCan("orders.view");
  const approvalsQuery = useQuery({
    queryKey: ["approvals", "waiting"],
    enabled: canSeeApprovals,
    queryFn: () => apiFetch<ApprovalSummary[] | Page<ApprovalSummary>>("/approvals?status=waiting"),
  });
  const proposalsQuery = useQuery({
    queryKey: ["action-proposals", "pending"],
    enabled: canSeeProposals,
    queryFn: () => apiFetch<ActionProposal[]>("/action-proposals"),
  });

  const isPending = (canSeeApprovals && approvalsQuery.isPending) || (canSeeProposals && proposalsQuery.isPending);
  const error = (canSeeApprovals ? approvalsQuery.error : null) ?? (canSeeProposals ? proposalsQuery.error : null);
  const approvals = canSeeApprovals ? sortApprovals(itemsOf(approvalsQuery.data)) : [];
  const waitedHours = (item: ApprovalSummary) => (Date.now() - Date.parse(item.waiting_since)) / 3_600_000;
  const longestWait = Math.max(1, ...approvals.map(waitedHours));
  const proposals = canSeeProposals ? (proposalsQuery.data ?? []).filter((p) => p.status === "pending") : [];

  return (
    <section className="ops-card" aria-labelledby="ops-approvals-heading" data-testid="ops-approvals">
      <header className="ops-card-head">
        <h3 id="ops-approvals-heading">{t("Pending approvals & proposals")}</h3>
        <CardAction
          to={canSeeApprovals ? (canSeeOrders ? "/orders?needs_decision=1" : "/approvals") : "/approvals?view=chat"}
          label={t(canSeeApprovals ? "Needs decision" : "Open proposals")}
        />
      </header>
      {isPending ? <LoadingSkeleton rows={4} /> : error ? (
        <ErrorState error={error} onRetry={() => {
          if (canSeeApprovals) void approvalsQuery.refetch();
          if (canSeeProposals) void proposalsQuery.refetch();
        }} />
      ) : approvals.length === 0 && proposals.length === 0 ? (
        <p className="empty-state">{t("No approvals or proposals waiting.")}</p>
      ) : (
        <ul className="ops-list">
          {approvals.slice(0, 4).map((item) => (
            <li key={item.id}>
              <span className={`badge ${item.reminded ? "badge-problem" : "badge-warn"}`}>
                {item.approval_type === "replan" ? t("Re-plan") : t("Approval")}
              </span>
              <span className="ops-row-main">
                <Link className="ops-row-link mono" to={canSeeOrders ? `/orders/${item.order_id}?stage=schedule` : `/approvals/${item.id}`}><strong>{item.order_number}</strong></Link>
                <small>
                  {item.customer_name ?? t("Customer")} — {t("Waiting")} {timeSince(item.waiting_since)}
                  {item.reminded ? ` (${t("Overdue reminder")})` : ""}
                </small>
                <span className="wait-bar" data-late={item.reminded || undefined} aria-hidden="true">
                  <i style={{ width: `${Math.max(3, (waitedHours(item) / longestWait) * 100)}%` }} />
                </span>
              </span>
            </li>
          ))}
          {proposals.slice(0, 4).map((proposal) => (
            <li key={proposal.id}>
              <span className={`badge ${proposal.conflicts?.length ? "badge-problem" : "badge-agent"}`}>
                {t(proposalLabels[proposal.kind])}
              </span>
              <span className="ops-row-main">
                <Link className="ops-row-link" to={`/approvals?proposal=${proposal.id}`}><strong>{proposal.target_label}</strong></Link>
                <small>
                  {proposal.conflicts?.length ? t("{count} conflict(s)", { count: proposal.conflicts.length }) : t("Pending review")}
                </small>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ScheduleBottlenecksCard() {
  const t = useText();
  const window = useMemo(() => {
    const start = new Date(`${todayIso()}T00:00:00Z`);
    const end = new Date(`${addDays(todayIso(), 7)}T23:59:59Z`);
    return { startMs: start.getTime(), endMs: end.getTime(), from: start.toISOString(), to: end.toISOString() };
  }, []);

  const scheduleQuery = useQuery({
    queryKey: ["schedule", "next7", window.from, window.to],
    queryFn: () => {
      const params = new URLSearchParams({ from: window.from, to: window.to });
      return apiFetch<ScheduleOut>(`/schedule?${params}`);
    },
  });
  const machinesQuery = useQuery({
    queryKey: ["machines"],
    queryFn: () => apiFetch<MachineOut[]>("/machines"),
  });

  const isPending = scheduleQuery.isPending || machinesQuery.isPending;
  const error = scheduleQuery.error ?? machinesQuery.error;

  const ranked = useMemo(() => {
    const data = scheduleQuery.data;
    if (!data) return [];
    const byId = new Map((machinesQuery.data ?? []).map((m) => [m.id, m]));
    const maintMachines = new Set(data.maintenance.map((w) => w.machine_id));
    const totals = new Map<string, { code: string; hours: number; overtime: number; hasMaintenance: boolean }>();
    for (const slot of data.slots) {
      if (slot.status === "done") continue;
      const start = Math.max(Date.parse(slot.start_at), window.startMs);
      const end = Math.min(Date.parse(slot.end_at), window.endMs);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
      const hours = (end - start) / 3_600_000;
      const machine = byId.get(slot.machine_id);
      const entry = totals.get(slot.machine_id) ?? {
        code: machine?.code ?? slot.machine_id.slice(0, 8),
        hours: 0,
        overtime: 0,
        hasMaintenance: maintMachines.has(slot.machine_id),
      };
      entry.hours += hours;
      if (slot.is_overtime) entry.overtime += hours;
      totals.set(slot.machine_id, entry);
    }
    return [...totals.values()].sort((a, b) => b.hours - a.hours).slice(0, 6);
  }, [scheduleQuery.data, machinesQuery.data, window.startMs, window.endMs]);

  const maxHours = Math.max(1, ranked[0]?.hours ?? 1);

  return (
    <section className="ops-card" aria-labelledby="ops-bottlenecks-heading" data-testid="ops-bottlenecks">
      <header className="ops-card-head">
        <h3 id="ops-bottlenecks-heading">{t("Schedule bottlenecks (next 7 days)")}</h3>
        <CardAction to="/schedule" label={t("Open schedule")} />
      </header>
      {isPending ? <LoadingSkeleton rows={4} /> : error ? (
        <ErrorState error={error} onRetry={() => { void scheduleQuery.refetch(); void machinesQuery.refetch(); }} />
      ) : ranked.length === 0 ? (
        <p className="empty-state">{t("No jobs scheduled in the next 7 days.")}</p>
      ) : (
        <ul className="ops-list ops-bars">
          {ranked.map((row) => {
            const regularHours = Math.max(0, row.hours - row.overtime);
            const regularPct = Math.round((regularHours / maxHours) * 100);
            const otPct = Math.round((row.overtime / maxHours) * 100);
            const maintPct = row.hasMaintenance ? 10 : 0;
            return (
              <li key={row.code}>
                <div className="ops-bar-head">
                  <strong>{row.code}</strong>
                  <span className="small muted">
                    {formatNumber(row.hours, 1)} h
                    {row.overtime > 0 ? ` (${formatNumber(row.overtime, 1)} h ${t("OT")})` : ""}
                    {row.hasMaintenance ? ` — ${t("Maintenance")}` : ""}
                  </span>
                </div>
                <div className="ops-bar-track" aria-hidden="true">
                  {regularPct > 0 ? <div className="ops-bar-fill" style={{ width: `${Math.max(4, regularPct)}%` }} /> : null}
                  {otPct > 0 ? <div className="ops-bar-ot" style={{ width: `${Math.max(4, otPct)}%` }} /> : null}
                  {maintPct > 0 ? <div className="ops-bar-maint" style={{ width: `${maintPct}%` }} /> : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function useOrdersSnapshotQuery(enabled: boolean) {
  return useQuery({
    queryKey: ["orders", "/orders?page_size=200"],
    enabled,
    queryFn: () => apiFetch<Page<OrderSummary>>("/orders?page_size=200"),
  });
}

type SnapshotView = "machines" | "late" | "materials" | "load" | "approvals" | "requests";

export function OperationalSnapshot() {
  const t = useText();
  const [chosen, setChosen] = useState<SnapshotView>("machines");
  const liveStatus = useLiveConnectionStatus();
  const canFloor = useCan("floor.view");
  const canOrders = useCan("orders.view");
  const canMaterials = useCan("materials.view");
  const canApprovals = useCan("approvals.view", "approvals.decide");
  const canProposals = useCan("assistant.actions", "email.send");
  const canSchedule = useCan("schedule.view");
  const ordersQuery = useOrdersSnapshotQuery(canOrders);

  const anyVisible = canFloor || canOrders || canMaterials || canApprovals || canProposals || canSchedule;
  if (!anyVisible) return null;

  const isStaleConnection = liveStatus === "disconnected" || liveStatus === "stale" || liveStatus === "reconnecting";
  const views: { key: SnapshotView; label: string; content: ReactNode }[] = [];
  if (canFloor) views.push({ key: "machines", label: "Machines", content: <MachineAvailabilityCard /> });
  if (canOrders) views.push({ key: "late", label: "Late orders", content: <DeliveryRiskCard ordersQuery={ordersQuery} /> });
  if (canMaterials) views.push({ key: "materials", label: "Short materials", content: <MaterialShortagesCard /> });
  if (canSchedule) views.push({ key: "load", label: "Machine load", content: <ScheduleBottlenecksCard /> });
  if (canApprovals || canProposals) {
    views.push({ key: "approvals", label: "Approvals", content: <PendingApprovalsCard canSeeApprovals={canApprovals} canSeeProposals={canProposals} /> });
  }
  if (canOrders) views.push({ key: "requests", label: "New requests", content: <ClientRequestsCard ordersQuery={ordersQuery} /> });
  const open = views.some((view) => view.key === chosen) ? chosen : views[0].key;

  return (
    <section className="card tabbed-card" aria-label={t("Live operational snapshot")} data-testid="operational-snapshot">
      <div className="card-tabs" role="group" aria-label={t("Live operational snapshot")}>
        {views.map((view) => (
          <button key={view.key} type="button" aria-pressed={open === view.key} onClick={() => setChosen(view.key)}>{t(view.label)}</button>
        ))}
      </div>
      {isStaleConnection && (
        <div className="ops-stale-banner" role="status">
          <span>{t("Live updates are paused — snapshot data may be stale until connection recovers.")}</span>
          <button type="button" className="button button-small" onClick={() => retryLiveSync()}>{t("Retry sync")}</button>
        </div>
      )}
      {views.map((view) => <div key={view.key} hidden={open !== view.key}>{view.content}</div>)}
    </section>
  );
}
