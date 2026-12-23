import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "../../api/client";
import type { FactoryMemoryOut } from "../../api/types";
import { DataTable, type Column } from "../../components/DataTable";
import { formatDateTime } from "../../components/format";
import { useCan } from "../../components/roles";
import { useText } from "../../i18n/locale";
import { RowActions } from "./RowActions";

const SCOPES: Record<string, string> = {
  customer: "Customer", machine: "Machine", part: "Part", policy: "Business rules", general: "Whole factory",
};
const MOST = 50; // the server gives no more at once

/** The rules people told Ping to keep. Ping and the agents follow them, so a wrong one must be easy to remove. */
export function MemoriesTab() {
  const t = useText();
  const canRemove = useCan("settings.manage");
  const memories = useQuery({ queryKey: ["memories"], queryFn: () => apiFetch<FactoryMemoryOut[]>(`/memories?limit=${MOST}`) });
  const columns: Column<FactoryMemoryOut>[] = [
    { key: "summary", header: "What to remember", render: (row) => row.summary },
    { key: "scope", header: "About", sortValue: (row) => `${row.scope_type} ${row.scope_key}`, render: (row) => <>{t(SCOPES[row.scope_type] ?? "Whole factory")}
      {row.scope_key !== "factory" ? <div className="small muted">{row.scope_key}</div> : null}</> },
    { key: "writer", header: "Written by", render: (row) => row.created_by_name ?? t("System") },
    { key: "when", header: "When", render: (row) => formatDateTime(row.created_at), sortValue: (row) => row.created_at },
    { key: "actions", header: "", hidden: !canRemove, render: (row) => (
      <RowActions path={`/memories/${row.id}`} invalidate="memories" name={row.summary.slice(0, 60)} verb="Remove"
        title={t("Remove this memory?")} message={t("Ping and the agents will no longer follow it: {text}", { text: row.summary })} />
    ) },
  ];
  return (
    <div className="stack">
      <p className="small muted">{t("Ping and the agents follow these when they answer and plan. Remove one that is wrong or out of date.")}</p>
      <DataTable columns={columns} rows={memories.data} rowKey={(row) => row.id} isLoading={memories.isPending} error={memories.error}
        onRetry={() => void memories.refetch()} caption={t("What Ping remembers")}
        emptyText="Ping remembers nothing yet. Tell it in the chat, for example: Remember that this customer never accepts part deliveries." />
      {memories.data?.length === MOST ? <p className="small muted">{t("Only {count} memories are shown.", { count: MOST })}</p> : null}
    </div>
  );
}
