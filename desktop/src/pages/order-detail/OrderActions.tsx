// Order actions that depend on the order's state: release an unknown sender's PO, record the
// customer's answer to a counter-offer, retry a failed step, or cancel the order.
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { apiFetch } from "../../api/client";
import type { OrderDetail } from "../../api/types";
import { Dialog } from "../../components/Dialog";
import { useCan } from "../../components/roles";
import { errorText } from "../../components/server-text";
import { useText } from "../../i18n/locale";

const CLOSED = ["COMPLETED", "REJECTED", "DECLINED", "CANCELLED", "NOT_PO"];

export function OrderActions({ order }: { order: OrderDetail }) {
  const t = useText();
  const queryClient = useQueryClient();
  const isSales = useCan("orders.review");
  const canRetry = useCan("orders.manage");
  const canCancelAny = useCan("orders.cancel");
  const [cancelOpen, setCancelOpen] = useState(false);
  const [reason, setReason] = useState("");

  const action = useMutation({
    mutationFn: ({ path, body }: { path: string; body?: unknown }) =>
      apiFetch(`/orders/${order.id}/${path}`, { method: "POST", body }),
    onSuccess: () => {
      setCancelOpen(false);
      void queryClient.invalidateQueries({ queryKey: ["orders"] });
    },
  });

  const canCancel = (canRetry || (canCancelAny && order.status !== "IN_PRODUCTION")) && !CLOSED.includes(order.status);
  return (
    <>
      {order.status === "SENDER_REVIEW" && isSales ? (
        <button type="button" className="button button-primary" data-testid="release-intake"
          disabled={action.isPending} onClick={() => action.mutate({ path: "release-intake" })}>
          {t("Sender checked, read this PO")}
        </button>
      ) : null}
      {order.status === "WAITING_CUSTOMER" && isSales ? (
        <>
          <button type="button" className="button button-primary" data-testid="customer-accepted"
            disabled={action.isPending} onClick={() => action.mutate({ path: "customer-answer", body: { accepted: true } })}>
            {t("Customer accepted")}
          </button>
          <button type="button" className="button" data-testid="customer-rejected"
            disabled={action.isPending} onClick={() => action.mutate({ path: "customer-answer", body: { accepted: false } })}>
            {t("Customer rejected")}
          </button>
        </>
      ) : null}
      {order.status === "FAILED" && canRetry ? (
        <button type="button" className="button" data-testid="retry-order"
          disabled={action.isPending} onClick={() => action.mutate({ path: "retry" })}>
          {t("Retry failed step")}
        </button>
      ) : null}
      {canCancel ? (
        <button type="button" className="button button-danger" data-testid="cancel-order" onClick={() => setCancelOpen(true)}>
          {t("Cancel order")}
        </button>
      ) : null}
      {action.isError ? <span className="error-text" role="alert">{errorText(action.error)}</span> : null}
      <Dialog open={cancelOpen} title={t("Cancel this order")} onClose={() => setCancelOpen(false)} testId="cancel-dialog" footer={
        <>
          <button type="button" className="button" onClick={() => setCancelOpen(false)}>{t("Keep order")}</button>
          <button type="button" className="button button-danger" data-testid="cancel-submit"
            disabled={action.isPending || !reason.trim()}
            onClick={() => action.mutate({ path: "cancel", body: { reason: reason.trim() } })}>
            {t("Cancel order")}
          </button>
        </>
      }>
        <p className="small muted">{t("Stock holds, machine time and draft purchase requests for this order are released.")}</p>
        <label className="small">{t("Reason")}
          <textarea value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} />
        </label>
      </Dialog>
    </>
  );
}
