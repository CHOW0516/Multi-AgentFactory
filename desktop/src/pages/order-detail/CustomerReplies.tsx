// Customer replies to a counter-offer: what the order agent read in the email, and one click for
// sales to confirm it. The order never moves on by itself.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "../../api/client";
import type { CustomerReplyOut, OrderDetail } from "../../api/types";
import { AgentBadge } from "../../components/AgentBadge";
import { formatDateTime } from "../../components/format";
import { useCan } from "../../components/roles";
import { errorText } from "../../components/server-text";
import { translate, useText } from "../../i18n/locale";

export const VERDICT_TEXT: Record<CustomerReplyOut["verdict"], string> = {
  accepts: "Customer accepts the new date",
  rejects: "Customer rejects the new date",
  question: "Customer asks a question or wants a change",
  not_about_order: "Not about the offer",
  unread: "Not read by the agent. Please read the email.",
};

const HANDLED_TEXT: Record<CustomerReplyOut["status"], string> = {
  open: "", accepted: "Confirmed: accepted", rejected: "Confirmed: rejected", ignored: "Ignored",
};

export function verdictLine(reply: CustomerReplyOut): string {
  const sure = reply.confidence !== null && reply.verdict !== "unread" ? ` (${Math.round(reply.confidence * 100)}% ${translate("sure")})` : "";
  return translate(VERDICT_TEXT[reply.verdict]) + sure;
}

export function useCustomerReplies(orderId: string, enabled: boolean) {
  return useQuery({
    queryKey: ["orders", orderId, "customer-replies"], enabled, retry: false,
    queryFn: () => apiFetch<CustomerReplyOut[]>(`/orders/${orderId}/customer-replies`),
  });
}

export function CustomerReplies({ order, replies }: { order: OrderDetail; replies: CustomerReplyOut[] }) {
  const t = useText();
  const queryClient = useQueryClient();
  const isSales = useCan("orders.review");
  const handle = useMutation({
    mutationFn: ({ id, action }: { id: string; action: "accept" | "reject" | "ignore" }) =>
      apiFetch(`/customer-replies/${id}/handle`, { method: "POST", body: { action } }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["orders"] }),
  });
  const waiting = order.status === "WAITING_CUSTOMER";
  return (
    <ul className="reply-list">
      {replies.map((reply) => (
        <li key={reply.id} className="reply-card" data-testid="customer-reply">
          <p className="small muted">{formatDateTime(reply.created_at)} · {reply.sender} · {reply.subject}</p>
          <p className="reply-verdict"><AgentBadge agent="order" /><strong>{verdictLine(reply)}</strong></p>
          {reply.quote ? <blockquote className="reply-quote">"{reply.quote}"</blockquote> : null}
          <details><summary className="small">{t("Full email")}</summary><pre className="message-preview">{reply.body}</pre></details>
          {reply.status !== "open" ? <p className="small muted">{t(HANDLED_TEXT[reply.status])} {formatDateTime(reply.handled_at)}</p> : null}
          {reply.status === "open" && isSales ? (
            <div className="dialog-footer">
              {waiting ? (
                <>
                  <button type="button" className={`button${reply.verdict === "accepts" ? " button-primary" : ""}`}
                    disabled={handle.isPending} onClick={() => handle.mutate({ id: reply.id, action: "accept" })}>
                    {t("Confirm accepted")}
                  </button>
                  <button type="button" className={`button${reply.verdict === "rejects" ? " button-primary" : ""}`}
                    disabled={handle.isPending} onClick={() => handle.mutate({ id: reply.id, action: "reject" })}>
                    {t("Confirm rejected")}
                  </button>
                </>
              ) : null}
              <button type="button" className="button" disabled={handle.isPending}
                onClick={() => handle.mutate({ id: reply.id, action: "ignore" })}>
                {t("Ignore")}
              </button>
            </div>
          ) : null}
        </li>
      ))}
      {handle.isError ? <li className="error-text" role="alert">{errorText(handle.error)}</li> : null}
    </ul>
  );
}
