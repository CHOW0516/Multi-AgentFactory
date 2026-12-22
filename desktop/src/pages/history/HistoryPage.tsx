import { Select } from "../../components/Select";
import { DatePicker } from "../../components/DatePicker";
import { useQuery } from "@tanstack/react-query";
import { Fragment, useState } from "react";
import { USE_MOCKS, apiFetch, downloadFile } from "../../api/client";
import type { AuditEntryOut, Page, UserOut } from "../../api/types";
import { itemsOf } from "../../components/api-helpers";
import { Avatar } from "../../components/Avatar";
import { nameLabel, stateLabel } from "../../components/format";
import { PageHeader } from "../../components/PageHeader";
import { EmptyState, ErrorState, LoadingSkeleton } from "../../components/QueryState";
import { formatLocale, useLocale, useText } from "../../i18n/locale";
import { Icon } from "../../shell/icons";

interface HistoryFilters { actor: string; entity: string; from: string; to: string; text: string }

export function historyQueryString(filters: HistoryFilters, page: number): string {
  const query = new URLSearchParams({ page: String(page), page_size: "50" });
  if (filters.actor.trim()) query.set("actor", filters.actor.trim());
  if (filters.entity) query.set("entity", filters.entity);
  if (filters.from) query.set("from", filters.from);
  if (filters.to) query.set("to", filters.to);
  if (filters.text.trim()) query.set("q", filters.text.trim());
  return query.toString();
}

/** Keys whose value differs between before and after. */
export function changedKeys(before: Record<string, unknown> | null, after: Record<string, unknown> | null): string[] {
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  return [...keys].filter((key) => JSON.stringify(before?.[key]) !== JSON.stringify(after?.[key]));
}

function toCsv(entries: AuditEntryOut[]): string {
  const quote = (value: unknown) => `"${String(value ?? "").replaceAll('"', '""')}"`;
  const header = ["time", "who", "action", "entity", "entity_id", "before", "after"];
  const lines = entries.map((entry) => [entry.created_at, entry.agent ?? entry.user_id, entry.action, entry.entity, entry.entity_id,
    JSON.stringify(entry.before), JSON.stringify(entry.after)].map(quote).join(","));
  return [header.join(","), ...lines].join("\n");
}

function DiffView({ entry }: { entry: AuditEntryOut }) {
  const t = useText();
  const changed = new Set(changedKeys(entry.before, entry.after));
  const render = (values: Record<string, unknown> | null) => (values ? Object.entries(values).map(([key, value]) => (
    <div key={key} className={changed.has(key) ? "changed" : undefined}>{key}: {JSON.stringify(value)}</div>
  )) : <span className="muted">—</span>);
  return (
    <div className="diff">
      <div><div className="small muted">{t("Before")}</div><pre>{render(entry.before)}</pre></div>
      <div><div className="small muted">{t("After")}</div><pre>{render(entry.after)}</pre></div>
    </div>
  );
}

const ACTION_ICONS: Record<string, string> = {
  state_change: "arrow-right", update: "refresh", create: "plus", decision: "approvals", approve: "approvals", stock_movement: "materials",
};

/** The status before and after, when that is what changed. Everything else is under "Changes". */
function StatusChange({ entry }: { entry: AuditEntryOut }) {
  const before = entry.before?.status;
  const after = entry.after?.status;
  if (typeof after !== "string" || before === after) return null;
  return (
    <span className="status-change">
      {typeof before === "string" ? <><span className="badge">{stateLabel(before)}</span><Icon name="arrow-right" size={13} /></> : null}
      <span className="badge badge-action">{stateLabel(after)}</span>
    </span>
  );
}

export function HistoryPage() {
  const t = useText();
  const [filters, setFilters] = useState<HistoryFilters>({ actor: "", entity: "", from: "", to: "", text: "" });
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [exportError, setExportError] = useState(false);
  const queryString = historyQueryString(filters, page);
  const historyQuery = useQuery({ queryKey: ["history", queryString], queryFn: () => apiFetch<Page<AuditEntryOut>>(`/history?${queryString}`) });
  const usersQuery = useQuery({ queryKey: ["users"], queryFn: () => apiFetch<UserOut[]>("/users"), retry: false });
  const userName = (userId: string | null) => usersQuery.data?.find((user) => user.id === userId)?.name ?? "Person";
  const entries = itemsOf(historyQuery.data);
  const total = historyQuery.data?.total ?? 0;
  const [filtersOpen, setFiltersOpen] = useState(false);
  const activeFilters = [filters.actor.trim(), filters.entity, filters.from, filters.to].filter(Boolean).length;
  const timeZone = useLocale((state) => state.timezone);
  const dayFormat = new Intl.DateTimeFormat(formatLocale(), { timeZone, weekday: "long", day: "numeric", month: "long" });
  const timeFormat = new Intl.DateTimeFormat(formatLocale(), { timeZone, hour: "2-digit", minute: "2-digit" });
  const dayOf = (entry: AuditEntryOut) => dayFormat.format(new Date(entry.created_at));
  const update = (change: Partial<HistoryFilters>) => { setFilters((current) => ({ ...current, ...change })); setPage(1); };

  function exportCsv() {
    setExportError(false);
    if (!USE_MOCKS) {
      void downloadFile(`/history/export.csv?${historyQueryString(filters, 1)}`, "history.csv")
        .catch(() => setExportError(true));
      return;
    }
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([toCsv(entries)], { type: "text/csv" }));
    link.download = "history.csv";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  }

  return (
    <div>
      <PageHeader title={t("History")} subtitle={t("Every action by people and agents, with before and after values.")}
        actions={<button type="button" className="button" onClick={exportCsv} disabled={entries.length === 0}>{t("Export CSV")}</button>} />
      {exportError ? <p className="error-text" role="alert">{t("Could not load this.")}</p> : null}
      <div className="orders-search-row" role="search">
        <input id="history-text" type="search" aria-label={t("Text")} placeholder={t("Order number, value…")} value={filters.text} onChange={(event) => update({ text: event.target.value })} />
        <button type="button" className="button" aria-expanded={filtersOpen} aria-controls="history-filters" onClick={() => setFiltersOpen(!filtersOpen)}>
          <Icon name="filter" size={15} />{t("Filters")}
          {activeFilters > 0 ? <span className="segment-pill-count">{activeFilters}</span> : null}
        </button>
      </div>
      <div className="filter-bar" id="history-filters" hidden={!filtersOpen}>
        <div className="field"><label htmlFor="history-actor">{t("User or agent")}</label>
          <input id="history-actor" placeholder={t("e.g. planning")} value={filters.actor} onChange={(event) => update({ actor: event.target.value })} /></div>
        <div className="field"><label htmlFor="history-entity">{t("Record type")}</label>
          <Select id="history-entity" value={filters.entity} onChange={(event) => update({ entity: event.target.value })}>
            <option value="">{t("All")}</option>{["order", "approval", "material", "quotation", "machine", "user", "setting"].map((entity) => <option key={entity} value={entity}>{entity}</option>)}
          </Select></div>
        <div className="field"><label htmlFor="history-from">{t("From")}</label>
          <DatePicker id="history-from" value={filters.from} max={filters.to || undefined} onChange={(from) => update({ from })} /></div>
        <div className="field"><label htmlFor="history-to">{t("To")}</label>
          <DatePicker id="history-to" value={filters.to} min={filters.from || undefined} onChange={(to) => update({ to })} /></div>
      </div>
      {historyQuery.isPending ? <LoadingSkeleton rows={8} /> : historyQuery.isError ? <ErrorState error={historyQuery.error} onRetry={() => void historyQuery.refetch()} />
        : entries.length === 0 ? <EmptyState>{t("Nothing matches these filters.")}</EmptyState> : (
          <div className="table-wrap">
            <table className="data-table">
              <caption className="visually-hidden">{t("Audit log")}</caption>
              <thead><tr><th>{t("When")}</th><th>{t("Who")}</th><th>{t("Action")}</th><th>{t("Record")}</th><th /></tr></thead>
              <tbody>
                {entries.map((entry, index) => (
                  <Fragment key={entry.id}>
                    {index === 0 || dayOf(entries[index - 1]) !== dayOf(entry) ? <tr className="history-day"><th colSpan={5} scope="rowgroup">{dayOf(entry)}</th></tr> : null}
                    <tr>
                      <td className="tabular muted">{timeFormat.format(new Date(entry.created_at))}</td>
                      <td><span className="person">
                        <Avatar name={entry.user_id ? userName(entry.user_id) : t("System")} agent={Boolean(entry.agent)} />
                        {entry.agent ? `${nameLabel(entry.agent)} ${t("agent")}` : entry.user_id ? userName(entry.user_id) : t("System")}
                      </span></td>
                      <td><span className="history-action"><Icon name={ACTION_ICONS[entry.action] ?? "dot"} size={15} />{t(nameLabel(entry.action))}<StatusChange entry={entry} /></span></td>
                      <td>{t(nameLabel(entry.entity))}{entry.entity_id ? <span className="muted small mono"> {entry.entity_id.slice(0, 8)}</span> : null}</td>
                      <td className="align-right">
                        {entry.before || entry.after ? (
                          <button type="button" className="link-button small" aria-expanded={expanded === entry.id}
                            onClick={() => setExpanded(expanded === entry.id ? null : entry.id)}>{expanded === entry.id ? t("Hide") : t("Changes")}</button>
                        ) : null}
                      </td>
                    </tr>
                    {expanded === entry.id ? <tr><td colSpan={5}><DiffView entry={entry} /></td></tr> : null}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      {total > 50 ? (
        <div className="row" style={{ justifyContent: "flex-end", marginTop: 12 }}>
          <button type="button" className="button button-small" disabled={page === 1} onClick={() => setPage(page - 1)}>{t("Previous")}</button>
          <span className="small muted">{t("Page")} {page} {t("of")} {Math.ceil(total / 50)}</span>
          <button type="button" className="button button-small" disabled={page * 50 >= total} onClick={() => setPage(page + 1)}>{t("Next")}</button>
        </div>
      ) : null}
    </div>
  );
}
