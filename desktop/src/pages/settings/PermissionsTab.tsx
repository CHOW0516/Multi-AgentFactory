// Admin only: which department may see or do what. Each change saves at once and is audited by the server.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "../../api/client";
import type { PermissionsOut } from "../../api/types";
import { DataTable, type Column } from "../../components/DataTable";
import { nameLabel } from "../../components/format";
import { errorText } from "../../components/server-text";
import { useText } from "../../i18n/locale";

type CapabilityRow = PermissionsOut["capabilities"][number];
const QUERY_KEY = ["admin-permissions"];

export function PermissionsTab() {
  const t = useText();
  const queryClient = useQueryClient();
  const permissionsQuery = useQuery({ queryKey: QUERY_KEY, queryFn: () => apiFetch<PermissionsOut>("/admin/permissions") });
  const save = useMutation({
    mutationFn: ({ role, capabilities }: { role: string; capabilities: string[] }) =>
      apiFetch<PermissionsOut>(`/admin/permissions/${role}`, { method: "PUT", body: { capabilities } }),
    onSuccess: (data) => queryClient.setQueryData(QUERY_KEY, data),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
  });
  const data = permissionsQuery.data;

  function toggle(role: string, key: string, granted: boolean) {
    // Not disabled while saving, so keyboard focus stays on the checkbox; one change at a time.
    if (!data || save.isPending) return;
    const current = data.grants[role] ?? [];
    const capabilities = granted ? [...current, key] : current.filter((item) => item !== key);
    save.mutate({ role, capabilities });
  }

  const columns: Column<CapabilityRow>[] = [
    {
      key: "capability",
      header: "Permission",
      render: (row) => <div><strong>{t(row.description)}</strong><div className="small muted"><code>{row.key}</code></div></div>,
    },
    ...(data?.departments ?? []).map((role): Column<CapabilityRow> => ({
      key: role,
      header: nameLabel(role),
      render: (row) => row.admin_only
        ? <span className="small muted">{t("Admin only")}</span>
        : (
          <input type="checkbox" aria-label={t("{department}: {permission}", { department: t(nameLabel(role)), permission: t(row.description) })}
            checked={(data?.grants[role] ?? []).includes(row.key)} aria-busy={save.isPending}
            onChange={(event) => toggle(role, row.key, event.target.checked)} />
        ),
    })),
  ];

  return (
    <div className="stack">
      <p className="small muted">{t("Choose what each department can see and do. Admins can always do everything. Changes apply to signed-in users within a minute and are recorded in History.")}</p>
      {save.isError && <span role="alert" className="error-text">{t(errorText(save.error))}</span>}
      <DataTable columns={columns} rows={data?.capabilities} rowKey={(row) => row.key} isLoading={permissionsQuery.isPending}
        error={permissionsQuery.error} onRetry={() => void permissionsQuery.refetch()} caption={t("Department permissions")} />
    </div>
  );
}
