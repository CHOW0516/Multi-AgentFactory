import "./master-sheet.css";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { apiFetch } from "../../api/client";
import type { MaterialStatusOut, OrderState, Page, StageKey, StageState } from "../../api/types";
import { formatDate, formatNumber, nameLabel } from "../../components/format";
import { PageHeader } from "../../components/PageHeader";
import { QueryState } from "../../components/QueryState";
import { OrderStatusBadge } from "../../components/StatusBadge";
import { useText } from "../../i18n/locale";
import { STAGE_STATE_LABELS } from "../order-detail/OrderProgress";

type MasterRecord = {
  order_id: string;
  order_number: string;
  po_number: string | null;
  customer: string | null;
  due_date: string | null;
  status: OrderState;
  current_stage?: StageKey | null;
  stage_states?: Partial<Record<StageKey, StageState>>;
  lines: { line_number: number; part: string | null; revision: string | null; quantity: string }[];
  design_method: keyof typeof designLabels;
  drawing_id: string | null;
  drawing_revision: string | null;
  source_order_id: string | null;
  materials: MaterialStatusOut["needs"];
  purchase_requests: string[];
  plan_count: number;
  approval_status: string | null;
  reply_status: string | null;
  production_slots: number;
  production_slots_done: number;
  issues: string[];
};

const designLabels = {
  new_dfm: "New DFM completed",
  reused_design: "Existing design reused",
  reuse_selected: "Reuse selected · review pending",
  new_dfm_pending: "New DFM in progress",
  legacy_dfm: "Earlier DFM",
  not_recorded: "No design recorded",
};

const materialsShown = 3;

/** One step of one order: its place on the order's progress line, and what was recorded for it. */
function Step({ row, stage, children }: { row: MasterRecord; stage: StageKey; children: ReactNode }) {
  const t = useText();
  const state = row.stage_states?.[stage] ?? "pending";
  return <td data-stage-state={state} data-current={row.current_stage === stage || undefined}>
    <i className="stage-dot" aria-hidden="true" />
    <span className="sr-only">{t(STAGE_STATE_LABELS[state])}</span>
    {children}
  </td>;
}

function Share({ done, total, label }: { done: number; total: number; label: string }) {
  return <progress className="master-share" value={total ? Math.min(done, total) : 1} max={total || 1} aria-label={label} data-full={done >= total || undefined} />;
}

function MasterRow({ row }: { row: MasterRecord }) {
  const t = useText();
  const path = `/orders/${row.order_id}`;
  const moreMaterials = row.materials.length - materialsShown;
  return <tr>
    <th scope="row">
      <Link className="master-number" to={path}>{row.order_number}</Link>
      <span>{row.customer ?? "—"}</span>
      <OrderStatusBadge state={row.status} />
      {row.issues.map((issue) => <p key={issue} className="error-text small">{t(issue)}</p>)}
    </th>
    <Step row={row} stage="po_review">
      <strong>{row.po_number ?? "—"}</strong>
      {row.due_date ? <span>{t("Due")} {formatDate(row.due_date)}</span> : null}
      <ul>{row.lines.map((line, index) => <li key={`${line.line_number}-${index}`}>
        {line.part ?? "—"}{line.revision ? ` · ${line.revision}` : ""} <span className="nowrap">× {formatNumber(line.quantity)}</span>
      </li>)}</ul>
    </Step>
    <Step row={row} stage="designing">
      {row.design_method === "not_recorded" ? <span>{t(designLabels.not_recorded)}</span> : <strong>{t(designLabels[row.design_method])}</strong>}
      {row.drawing_id && row.drawing_revision ? <Link to={`${path}?stage=designing`}>{t("Recorded revision")} {row.drawing_revision}</Link> : null}
      {row.source_order_id ? <Link to={`/orders/${row.source_order_id}?stage=designing`}>{t("Source order")}</Link> : null}
    </Step>
    <Step row={row} stage="materials">
      {row.materials.length ? <ul className="master-materials">{row.materials.slice(0, materialsShown).map((item) => <li key={item.material_id}>
        <div><strong>{item.material_code}</strong><span>{formatNumber(item.held)} / {formatNumber(item.needed)} {item.unit}</span></div>
        <Share done={Number(item.held)} total={Number(item.needed)} label={t("Held {held} of {needed} needed", { held: item.held, needed: item.needed })} />
      </li>)}</ul> : <span>—</span>}
      {moreMaterials > 0 ? <Link to={`${path}?stage=materials`}>{t("and {count} more", { count: moreMaterials })}</Link> : null}
      {row.purchase_requests.length ? <span>{t("Purchase requests")}: {row.purchase_requests.map(nameLabel).join(", ")}</span> : null}
    </Step>
    <Step row={row} stage="schedule">
      {row.plan_count ? <strong>{row.plan_count === 1 ? t("1 plan option") : t("{count} plan options", { count: row.plan_count })}</strong> : <span>{t("No plan yet.")}</span>}
      {row.approval_status ? <span>{t("Approval")}: {nameLabel(row.approval_status)}</span> : null}
      {row.reply_status ? <span>{t("Customer reply")}: {nameLabel(row.reply_status)}</span> : null}
    </Step>
    <Step row={row} stage="production">
      {row.production_slots ? <>
        <div><strong>{row.production_slots_done} / {row.production_slots}</strong> <span>{t("Machine steps")}</span></div>
        <Share done={row.production_slots_done} total={row.production_slots} label={t("Machine steps")} />
      </> : <span>—</span>}
    </Step>
  </tr>;
}

export function MasterSheet() {
  const t = useText();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const params = new URLSearchParams({ page: String(page), search });
  const query = useQuery({
    queryKey: ["orders", "master-sheet", page, search],
    queryFn: () => apiFetch<Page<MasterRecord>>(`/master-sheet?${params}`),
    placeholderData: keepPreviousData,
  });
  const total = query.data?.total ?? 0;

  return <div>
    <PageHeader title={t("Master Sheet")} subtitle={query.data ? t("{count} orders", { count: total }) : undefined}
      actions={<Link className="button" to="/orders">{t("Orders")}</Link>} />
    <div className="orders-search-row" role="search">
      <input type="search" maxLength={120} aria-label={t("Search")} value={search} placeholder={t("Order, PO or customer")} onChange={(event) => {
        setSearch(event.target.value);
        setPage(1);
      }} />
    </div>
    <QueryState query={query}>{(data) => data.items.length ? <>
      <div className="table-scroll master-scroll">
        <table className="master-sheet" aria-busy={query.isPlaceholderData || undefined}>
          <thead><tr>
            {["Order", "PO review", "Design", "Materials", "Schedule", "Production"].map((label) => <th key={label} scope="col">{t(label)}</th>)}
          </tr></thead>
          <tbody>{data.items.map((row) => <MasterRow key={row.order_id} row={row} />)}</tbody>
        </table>
      </div>
      {data.total > data.page_size ? <div className="row master-pages">
        <button className="button" type="button" disabled={page === 1} onClick={() => setPage(page - 1)}>{t("Previous")}</button>
        <span className="muted">{(page - 1) * data.page_size + 1}–{(page - 1) * data.page_size + data.items.length} / {data.total}</span>
        <button className="button" type="button" disabled={page * data.page_size >= data.total}
          onClick={() => setPage(page + 1)}>{t("Next")}</button>
      </div> : null}
    </> : <p className="empty-state">{t("No orders found.")}</p>}</QueryState>
  </div>;
}
