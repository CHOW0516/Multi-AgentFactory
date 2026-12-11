import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { apiFetch } from "../../api/client";
import type { MaterialStatusOut, OrderState, Page } from "../../api/types";
import { formatDate, nameLabel } from "../../components/format";
import { PageHeader } from "../../components/PageHeader";
import { QueryState } from "../../components/QueryState";
import { OrderStatusBadge } from "../../components/StatusBadge";
import { useText } from "../../i18n/locale";

type MasterRecord = {
  order_id: string;
  order_number: string;
  po_number: string | null;
  customer: string | null;
  due_date: string | null;
  status: OrderState;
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

export function MasterSheet() {
  const t = useText();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const params = new URLSearchParams({ page: String(page), search });
  const query = useQuery({
    queryKey: ["orders", "master-sheet", page, search],
    queryFn: () => apiFetch<Page<MasterRecord>>(`/master-sheet?${params}`),
  });

  return <div className="stack">
    <PageHeader title={t("Master Sheet")} actions={<Link className="button" to="/orders">{t("Orders")}</Link>} />
    <label className="field">
      {t("Search")}
      <input value={search} placeholder={t("Order, PO or customer")} onChange={(event) => {
        setSearch(event.target.value);
        setPage(1);
      }} />
    </label>
    <QueryState query={query}>{(data) => <>
      <div className="table-scroll">
        <table className="field-table">
          <thead><tr>
            {["Order", "PO review", "Design", "Materials", "Schedule", "Production"].map((label) => <th key={label}>{t(label)}</th>)}
          </tr></thead>
          <tbody>{data.items.map((row) => {
            const path = `/orders/${row.order_id}`;
            return <tr key={row.order_id}>
              <th scope="row"><Link to={path}>{row.order_number}</Link><br /><OrderStatusBadge state={row.status} /></th>
              <td>{row.po_number ?? "—"}<br />{row.customer}<br />{formatDate(row.due_date)}
                <ul>{row.lines.map((line, index) => <li key={`${line.line_number}-${index}`}>
                  {line.part ?? "—"} {line.revision ? `· ${line.revision}` : ""} × {line.quantity}
                </li>)}</ul>
              </td>
              <td>{t(designLabels[row.design_method])}
                {row.drawing_id && row.drawing_revision ? <><br /><Link to={`${path}?stage=designing`}>
                  {t("Recorded revision")} {row.drawing_revision}
                </Link></> : null}
                {row.source_order_id ? <><br /><Link to={`/orders/${row.source_order_id}?stage=designing`}>{t("Source order")}</Link></> : null}
              </td>
              <td>
                {row.materials.length ? <ul>{row.materials.map((item) => <li key={item.material_id}>
                  {item.material_code} · {t("Held {held} of {needed} needed", { held: item.held, needed: item.needed })} {item.unit}
                </li>)}</ul> : "—"}
                {row.purchase_requests.length ? <div>{t("Purchase requests")} · {row.purchase_requests.map(nameLabel).join(", ")}</div> : null}
              </td>
              <td>{t("{count} plan options", { count: row.plan_count })}
                {row.approval_status ? <><br />{t("Approval")} · {nameLabel(row.approval_status)}</> : null}
                {row.reply_status ? <><br />{t("Customer reply")} · {nameLabel(row.reply_status)}</> : null}
              </td>
              <td>{row.production_slots ? `${row.production_slots_done} / ${row.production_slots}` : "—"}
                {row.issues.map((issue) => <p key={issue} className="error-text">{issue}</p>)}
              </td>
            </tr>;
          })}</tbody>
        </table>
      </div>
      {!data.items.length ? <p>{t("No orders found.")}</p> : null}
      <div className="row">
        <button className="button" type="button" disabled={page === 1} onClick={() => setPage(page - 1)}>{t("Previous")}</button>
        <button className="button" type="button" disabled={page * data.page_size >= data.total}
          onClick={() => setPage(page + 1)}>{t("Next")}</button>
      </div>
    </>}</QueryState>
  </div>;
}
