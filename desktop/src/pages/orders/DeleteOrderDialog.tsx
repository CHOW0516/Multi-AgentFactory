// Asks before a completed order is deleted. There is no way back, so the dialog says what goes and what stays.
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "../../api/client";
import type { OrderSummary } from "../../api/types";
import { Dialog } from "../../components/Dialog";
import { serverText } from "../../components/server-text";
import { useText } from "../../i18n/locale";

export function DeleteOrderDialog({ order, onClose }: { order: OrderSummary; onClose: () => void }) {
  const t = useText();
  const queryClient = useQueryClient();
  const deletion = useMutation({
    mutationFn: () => apiFetch<void>(`/orders/${order.id}`, { method: "DELETE" }),
    onSuccess: () => {
      onClose();
      void queryClient.invalidateQueries();
    },
  });
  return (
    <Dialog open title={t("Delete {order}?", { order: order.order_number })} onClose={onClose} testId="delete-order-dialog" footer={
      <>
        <button type="button" className="button" onClick={onClose}>{t("Keep order")}</button>
        <button type="button" className="button button-danger" data-testid="delete-order-submit"
          disabled={deletion.isPending} onClick={() => deletion.mutate()}>
          {t("Delete order")}
        </button>
      </>
    }>
      <p>{[order.customer_name, order.po_number].filter(Boolean).join(" · ")}</p>
      <p>{t("This cannot be undone. The order, its chats and its place in the reports are removed, and a repeat order can no longer reuse its design.")}</p>
      <p className="small muted">{t("Stock amounts do not change. History keeps a record of who deleted it.")}</p>
      {deletion.isError ? <p className="error-text" role="alert">{serverText(deletion.error.message)}</p> : null}
    </Dialog>
  );
}
