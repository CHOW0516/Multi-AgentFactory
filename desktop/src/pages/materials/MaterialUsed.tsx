// The store records what an order really used. The planned quantity is filled in; change it if more or less was used.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { apiFetch } from "../../api/client";
import type { OrderMaterialUse } from "../../api/types";
import { stateLabel } from "../../components/format";
import { QueryState } from "../../components/QueryState";
import { useCan } from "../../components/roles";
import { useText } from "../../i18n/locale";

export function MaterialUsedTab() {
  const t = useText();
  const query = useQuery({ queryKey: ["materials", "used"], queryFn: () => apiFetch<OrderMaterialUse[]>("/material-use") });
  return (
    <QueryState query={query}>
      {(orders) => orders.length ? (
        <div className="stack">
          <p className="small muted">{t("Record what each order really used. It leaves stock, and what is left is free for other orders.")}</p>
          {orders.map((order) => <OrderMaterials key={order.order_id} order={order} />)}
        </div>
      ) : <p className="empty-state">{t("No order is waiting for its material record.")}</p>}
    </QueryState>
  );
}

function OrderMaterials({ order }: { order: OrderMaterialUse }) {
  const t = useText();
  const queryClient = useQueryClient();
  const canEdit = useCan("materials.manage");
  const [changed, setChanged] = useState<Record<string, string>>({});
  const quantityOf = (materialId: string, needed: string) => changed[materialId] ?? String(Number(needed));
  const save = useMutation({
    mutationFn: () => apiFetch(`/orders/${order.order_id}/material-use`, {
      method: "POST",
      body: { lines: order.materials.map((material) => ({ material_id: material.material_id, quantity: quantityOf(material.material_id, material.needed) })) },
    }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["materials"] });
      void queryClient.invalidateQueries({ queryKey: ["stock-movements"] });
      void queryClient.invalidateQueries({ queryKey: ["orders"] });
    },
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!save.isPending) save.mutate();
  }
  return (
    <form className="card compact" onSubmit={submit} aria-label={order.order_number} data-testid={`material-used-${order.order_number}`}>
      <h2 className="section-title">{order.order_number}{order.customer_name ? ` · ${order.customer_name}` : ""} <span className="badge">{stateLabel(order.status)}</span></h2>
      <table className="field-table">
        <thead><tr><th>{t("Material")}</th><th className="align-right">{t("Planned use")}</th><th className="align-right">{t("Used")}</th></tr></thead>
        <tbody>
          {order.materials.map((material) => (
            <tr key={material.material_id}>
              <td><strong className="mono">{material.material_code}</strong> {material.material_name}</td>
              <td className="align-right">{Number(material.needed)} {material.unit}</td>
              <td className="align-right">
                <input type="number" min="0" step="0.001" required disabled={!canEdit} style={{ width: 120 }}
                  aria-label={`${t("Used")} ${material.material_code}`} value={quantityOf(material.material_id, material.needed)}
                  onChange={(event) => setChanged({ ...changed, [material.material_id]: event.target.value })} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {save.isError ? <p className="error-text" role="alert">{save.error.message}</p> : null}
      {canEdit ? (
        <div className="dialog-footer">
          <button type="submit" className="button button-primary" disabled={save.isPending}>{save.isPending ? t("Saving…") : t("Record material used")}</button>
        </div>
      ) : null}
    </form>
  );
}
