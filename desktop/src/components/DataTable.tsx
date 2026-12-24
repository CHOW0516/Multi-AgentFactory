// Table with a sticky header, click-to-sort columns, loading / error / empty states.
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { EmptyState, ErrorState, LoadingSkeleton } from "./QueryState";
import { Icon } from "../shell/icons";
import { useText } from "../i18n/locale";
import type { ListPlace } from "./list-place";
import { keepsData } from "./server-text";

export interface Column<Row> {
  key: string;
  header: string;
  render: (row: Row) => ReactNode;
  sortValue?: (row: Row) => string | number;
  align?: "left" | "right";
  hidden?: boolean; // e.g. price columns for the store role
}

interface DataTableProps<Row> {
  columns: Column<Row>[];
  rows: Row[] | undefined;
  rowKey: (row: Row) => string;
  onRowClick?: (row: Row) => void;
  rowTestId?: (row: Row) => string;
  rowClassName?: (row: Row) => string;
  isLoading?: boolean;
  error?: unknown;
  onRetry?: () => void;
  emptyText?: string;
  emptyAction?: ReactNode; // a way out, e.g. Clear filters
  place?: ListPlace; // from useListPlace: Back restores the sort and scroll position
  caption?: string;
  guide?: string; // data-guide name of the rows, for Ping's guides
}

export function DataTable<Row>({
  columns, rows, rowKey, onRowClick, rowTestId, rowClassName, isLoading, error, onRetry,
  emptyText = "Nothing here yet.", emptyAction, caption, place, guide,
}: DataTableProps<Row>) {
  const t = useText();
  const visibleColumns = columns.filter((column) => !column.hidden);
  const [sortKey, setSortKey] = useState<string | null>(place?.initial?.sortKey ?? null);
  const [sortAscending, setSortAscending] = useState(place?.initial?.sortAscending ?? true);
  const wrap = useRef<HTMLDivElement>(null);
  const restored = useRef(false);
  const sort = useRef({ sortKey, sortAscending });
  sort.current = { sortKey, sortAscending };

  const sortedRows = useMemo(() => {
    const column = visibleColumns.find((candidate) => candidate.key === sortKey);
    if (!rows || !column?.sortValue) return rows ?? [];
    const valueOf = column.sortValue;
    return [...rows].sort((first, second) => {
      const firstValue = valueOf(first);
      const secondValue = valueOf(second);
      const result = firstValue < secondValue ? -1 : firstValue > secondValue ? 1 : 0;
      return sortAscending ? result : -result;
    });
  }, [rows, sortKey, sortAscending, visibleColumns]);

  const stale = Boolean(error) && sortedRows.length > 0 && keepsData(error); // a failed refresh keeps the rows
  const showsRows = !isLoading && (!error || stale) && sortedRows.length > 0;
  useLayoutEffect(() => {
    const table = wrap.current;
    if (!place || !showsRows || !table) return;
    const page = table.closest<HTMLElement>(".shell-content");
    if (place.initial && !restored.current) {
      table.scrollTop = place.initial.tableTop;
      if (page) page.scrollTop = place.initial.pageTop;
    }
    restored.current = true;
    return () => place.save({ ...sort.current, tableTop: table.scrollTop, pageTop: page?.scrollTop ?? 0 });
  }, [place, showsRows]);

  if (isLoading) return <LoadingSkeleton />;
  if (error && !stale) return <ErrorState error={error} onRetry={onRetry} />;
  if (sortedRows.length === 0) return emptyAction
    ? <div className="empty-with-action"><EmptyState>{t(emptyText)}</EmptyState>{emptyAction}</div>
    : <EmptyState>{t(emptyText)}</EmptyState>;

  function toggleSort(key: string) {
    if (sortKey === key) setSortAscending(!sortAscending);
    else { setSortKey(key); setSortAscending(true); }
  }

  return (
    <>
    {stale ? <ErrorState error={error} stale onRetry={onRetry} /> : null}
    <div className="table-wrap" ref={wrap}>
      <table className="data-table">
        {caption ? <caption className="visually-hidden">{t(caption)}</caption> : null}
        <thead>
          <tr>
            {visibleColumns.map((column) => (
              <th key={column.key} scope="col" className={column.align === "right" ? "align-right" : undefined}
                aria-sort={sortKey === column.key ? (sortAscending ? "ascending" : "descending") : undefined}>
                {column.sortValue ? (
                  <button type="button" className="sort-button" onClick={() => toggleSort(column.key)}>
                    {t(column.header)}<Icon name={sortKey === column.key && !sortAscending ? "chevron-down" : "chevron-up"} size={13} />
                  </button>
                ) : t(column.header)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody data-guide={guide}>
          {sortedRows.map((row) => (
            <tr key={rowKey(row)} data-testid={rowTestId?.(row)}
              className={[onRowClick ? "clickable" : "", rowClassName?.(row) ?? ""].join(" ").trim() || undefined}
              onClick={onRowClick ? () => onRowClick(row) : undefined}
              onKeyDown={onRowClick ? (event) => { if (event.key === "Enter") onRowClick(row); } : undefined}
              tabIndex={onRowClick ? 0 : undefined}>
              {visibleColumns.map((column) => (
                <td key={column.key} className={column.align === "right" ? "align-right" : undefined}>{column.render(row)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    </>
  );
}
