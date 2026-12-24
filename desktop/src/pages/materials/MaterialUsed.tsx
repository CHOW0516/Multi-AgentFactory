// A finished order takes its planned material out of stock by itself. The store corrects it here when the real amount was different.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { apiFetch } from "../../api/client";
import type { OrderMaterialUse } from "../../api/types";
import { QueryState } from "../../components/QueryState";
import { useCan } from "../../components/roles";
import { errorText } from "../../components/server-text";
import { useText } from "../../i18n/locale";
import { nameText } from "../../i18n/names";

export function MaterialUsedTab() {
  const t = useText();
  const query = useQuery({ queryKey: ["materials", "used"], queryFn: () => apiFetch<OrderMaterialUse[]>("/material-use") });
  return (
    <QueryState query={query}>
      {(orders) => orders.length ? (
        <div className="stack">
          <p className="small muted">{t("When an order is completed, its planned material leaves stock by itself. If more or less was really used, correct it here.")}</p>
          {orders.map((order) => <OrderMaterials key={order.order_id} order={order} />)}
        </div>
      ) : <p className="empty-state">{t("No completed order has used material yet.")}</p>}
    </QueryState>
  );
}

function OrderMaterials({ order }: { order: OrderMaterialUse }) {
  const t = useText();
  const queryClient = useQueryClient();
  const canEdit = useCan("materials.manage");
  const [changed, setChanged] = useState<Record<string, string>>({});
  const quantityOf = (materialId: string, used: string) => changed[materialId] ?? String(Number(used));
  const save = useMutation({
    mutationFn: () => apiFetch(`/orders/${order.order_id}/material-use`, {
      method: "POST",
      body: { lines: order.materials.map((material) => ({ material_id: material.material_id, quantity: quantityOf(material.material_id, material.used) })) },
    }),
    onSuccess: async () => {
      void queryClient.invalidateQueries({ queryKey: ["stock-movements"] });
      void queryClient.invalidateQueries({ queryKey: ["orders"] });
      await queryClient.invalidateQueries({ queryKey: ["materials"] });
      setChanged({});
    },
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!save.isPending) save.mutate();
  }
  return (
    <form className="card compact" onSubmit={submit} aria-label={order.order_number} data-testid={`material-used-${order.order_number}`}>
      <h2 className="section-title">{order.order_number}{order.customer_name ? ` · ${order.customer_name}` : ""}</h2>
      <table className="field-table">
        <thead><tr><th>{t("Material")}</th><th className="align-right">{t("Planned use")}</th><th className="align-right">{t("Used")}</th></tr></thead>
        <tbody>
          {order.materials.map((material) => (
            <tr key={material.material_id}>
              <td><strong className="mono">{material.material_code}</strong> {nameText(material.material_name)}</td>
              <td className="align-right">{Number(material.planned)} {material.unit}</td>
              <td className="align-right">
                <input type="number" min="0" step="0.001" required disabled={!canEdit} style={{ width: 120 }}
                  aria-label={`${t("Used")} ${material.material_code}`} value={quantityOf(material.material_id, material.used)}
                  onChange={(event) => setChanged({ ...changed, [material.material_id]: event.target.value })} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {save.isError ? <p className="error-text" role="alert">{errorText(save.error)}</p> : null}
      {canEdit ? (
        <div className="dialog-footer">
          <button type="submit" className="button button-primary" disabled={save.isPending || !Object.keys(changed).length}>{save.isPending ? t("Saving…") : t("Save correction")}</button>
        </div>
      ) : null}
    </form>
  );
}
