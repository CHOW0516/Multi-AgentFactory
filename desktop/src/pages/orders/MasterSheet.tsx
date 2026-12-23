import "./master-sheet.css";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { apiFetch } from "../../api/client";
import type { MaterialStatusOut, OrderState, Page } from "../../api/types";
import { formatDate, formatNumber, nameLabel } from "../../components/format";
import { PageHeader } from "../../components/PageHeader";
import { QueryState } from "../../components/QueryState";
import { Select } from "../../components/Select";
import { orderLabel, orderTone } from "../../components/StatusBadge";
import { useText } from "../../i18n/locale";
import { Icon } from "../../shell/icons";

type MasterRecord = {
  order_id: string;
  order_number: string;
  po_number: string | null;
  customer: string | null;
  customer_hint?: string | null;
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

const pageSize = 50;
const closedStates: OrderState[] = ["COMPLETED", "CANCELLED", "DECLINED", "REJECTED"]; // these hold no material any more

const designShort: Record<keyof typeof designLabels, string> = {
  new_dfm: "New DFM", reused_design: "Reused", reuse_selected: "In review", new_dfm_pending: "In progress", legacy_dfm: "Earlier DFM", not_recorded: "—",
};

/** One order on one line. What does not fit is in the tooltip of its cell, and on the order page. */
function MasterRow({ row }: { row: MasterRecord }) {
  const t = useText();
  const path = `/orders/${row.order_id}`;
  const [firstLine, ...otherLines] = row.lines;
  const partOf = (line: MasterRecord["lines"][number]) => `${line.part ?? "—"}${line.revision ? ` ${line.revision}` : ""}`;
  const holdsMaterial = row.materials.length > 0 && !closedStates.includes(row.status);
  const ready = row.materials.filter((item) => Number(item.held) >= Number(item.needed)).length;
  const materialNotes = [
    ...row.materials.map((item) => `${item.material_code}: ${t("Held {held} of {needed} needed", { held: formatNumber(item.held), needed: formatNumber(item.needed) })} ${item.unit}`),
    ...(row.purchase_requests.length ? [`${t("Purchase requests")}: ${row.purchase_requests.map(nameLabel).join(", ")}`] : []),
  ].join("\n");
  const scheduleNotes = [
    row.plan_count === 1 ? t("1 plan option") : t("{count} plan options", { count: row.plan_count }),
    ...(row.reply_status ? [`${t("Customer reply")}: ${nameLabel(row.reply_status)}`] : []),
  ].join("\n");
  return <tr>
    <th scope="row">
      <Link to={path}>{row.order_number}</Link>
      {row.issues.length ? <span className="error-text" role="img" aria-label={row.issues.map((issue) => t(issue)).join(" ")} title={row.issues.map((issue) => t(issue)).join("\n")}> <Icon name="warning" size={13} /></span> : null}
    </th>
    <td title={row.customer ?? (row.customer_hint ? `${t("Customer not matched yet")}: ${row.customer_hint}` : undefined)}>
      {row.customer ?? (row.customer_hint ? <span className="muted">{row.customer_hint}</span> : "—")}
    </td>
    <td title={row.po_number ?? undefined}>{row.po_number ?? "—"}</td>
    <td title={row.lines.map((line) => `${partOf(line)} × ${formatNumber(line.quantity)}`).join("\n")}>
      {firstLine ? partOf(firstLine) : "—"}{otherLines.length ? ` +${otherLines.length}` : ""}
    </td>
    <td className="numeric">{firstLine ? formatNumber(row.lines.reduce((sum, line) => sum + Number(line.quantity), 0)) : "—"}</td>
    <td>{formatDate(row.due_date)}</td>
    <td><span className="master-status" data-tone={orderTone(row.status)}>{orderLabel(row.status)}</span></td>
    <td title={t(designLabels[row.design_method])}>
      {row.drawing_id && row.drawing_revision
        ? <Link to={`${path}?stage=designing`}>{t(designShort[row.design_method])} · {row.drawing_revision}</Link> : t(designShort[row.design_method])}
    </td>
    <td className="numeric" title={(holdsMaterial && materialNotes) || undefined}>{holdsMaterial ? `${ready} / ${row.materials.length}` : "—"}</td>
    <td title={scheduleNotes}>{row.approval_status ? nameLabel(row.approval_status) : "—"}</td>
    <td className="numeric">{row.production_slots ? `${row.production_slots_done} / ${row.production_slots}` : "—"}</td>
  </tr>;
}

// A column with a sort name can be sorted; the server sorts all orders, not only this page.
const columns: { label: string; sort?: string; note?: string; numeric?: boolean }[] = [
  { label: "Order", sort: "order" }, { label: "Customer", sort: "customer" }, { label: "PO", sort: "po" }, { label: "Part", sort: "part" },
  { label: "Quantity", sort: "quantity", numeric: true }, { label: "Due", sort: "due" }, { label: "Status", sort: "status" },
  { label: "Design" }, { label: "Materials", note: "Materials fully held", numeric: true }, { label: "Plan" },
  { label: "Production", note: "Machine steps finished", numeric: true },
];

/** What "Sort by" offers. The value is the column and its direction; empty is newest first. */
const sortChoices = [
  { value: "", label: "Newest first" },
  { value: "due up", label: "Due date: soonest first" }, { value: "due down", label: "Due date: latest first" },
  { value: "customer up", label: "Customer: A to Z" }, { value: "customer down", label: "Customer: Z to A" },
  { value: "status up", label: "Status: first step first" }, { value: "status down", label: "Status: last step first" },
  { value: "quantity down", label: "Quantity: largest first" }, { value: "quantity up", label: "Quantity: smallest first" },
  { value: "order up", label: "Order number: low to high" }, { value: "order down", label: "Order number: high to low" },
  { value: "po up", label: "PO number: A to Z" }, { value: "po down", label: "PO number: Z to A" },
  { value: "part up", label: "Part: A to Z" }, { value: "part down", label: "Part: Z to A" },
];

export function MasterSheet() {
  const t = useText();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [sorting, setSorting] = useState<{ column: string; descending: boolean } | null>(null); // null: newest first
  const params = new URLSearchParams({ page: String(page), page_size: String(pageSize), search });
  if (sorting) {
    params.set("sort", sorting.column);
    params.set("descending", String(sorting.descending));
  }
  const query = useQuery({
    queryKey: ["orders", "master-sheet", page, search, sorting],
    queryFn: () => apiFetch<Page<MasterRecord>>(`/master-sheet?${params}`),
    placeholderData: keepPreviousData,
  });
  const total = query.data?.total ?? 0;

  // A new order of rows, or another page, starts at the top again.
  const scrollBox = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (scrollBox.current) scrollBox.current.scrollTop = 0;
  }, [page, sorting]);

  /** First press sorts up, the second sorts down, the third goes back to newest first. */
  function pressHeading(column: string) {
    if (sorting?.column !== column) setSorting({ column, descending: false });
    else setSorting(sorting.descending ? null : { column, descending: true });
    setPage(1);
  }

  return <div>
    <PageHeader title={t("Master Sheet")} subtitle={query.data ? t("{count} orders", { count: total }) : undefined}
      actions={<Link className="button" to="/orders">{t("Orders")}</Link>} />
    <div className="orders-search-row" role="search">
      <input type="search" maxLength={120} aria-label={t("Search")} value={search} placeholder={t("Order, PO or customer")} onChange={(event) => {
        setSearch(event.target.value);
        setPage(1);
      }} />
      <label className="master-sort">{t("Sort by")}
        <Select value={sorting ? `${sorting.column} ${sorting.descending ? "down" : "up"}` : ""} onChange={(event) => {
          const [column, direction] = event.target.value.split(" ");
          setSorting(column ? { column, descending: direction === "down" } : null);
          setPage(1);
        }}>
          {sortChoices.map((choice) => <option key={choice.value} value={choice.value}>{t(choice.label)}</option>)}
        </Select>
      </label>
    </div>
    <QueryState query={query}>{(data) => data.items.length ? <>
      <div className="table-scroll master-scroll" ref={scrollBox}>
        <table className="master-sheet" aria-busy={query.isPlaceholderData || undefined}>
          <thead><tr>{columns.map(({ label, sort, note, numeric }) => (
            <th key={label} scope="col" className={numeric ? "numeric" : undefined} title={note && t(note)}
              aria-sort={sort && sorting?.column === sort ? (sorting.descending ? "descending" : "ascending") : undefined}>
              {sort ? <button type="button" className="sort-button" onClick={() => pressHeading(sort)}>
                {t(label)}{sorting?.column === sort ? <Icon name={sorting.descending ? "chevron-down" : "chevron-up"} size={12} /> : null}
              </button> : t(label)}
            </th>
          ))}</tr></thead>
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
