// A late order waiting for material: draft the fixed-wording delay notice, then a person approves the send.
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { apiFetch } from "../../api/client";
import { ConfirmDialog } from "../../components/Dialog";
import { useCan } from "../../components/roles";
import { errorText } from "../../components/server-text";
import { useText } from "../../i18n/locale";
import { useDecideProposal } from "../approvals/ChatProposals";
import type { ActionProposal } from "../approvals/proposal-types";

function Draft({ proposal }: { proposal: ActionProposal }) {
  const t = useText();
  const [current, setCurrent] = useState(proposal);
  const [confirm, setConfirm] = useState(false);
  const decide = useDecideProposal(current.id);
  const item = decide.data ?? current;
  const outcome = item.status === "applied" ? (item.result?.status ?? "unknown") : null;
  const email = item.kind === "send_email" ? item.change : { recipient: "", subject: "", body: "" };
  return <div className="stack" data-testid="delay-email">
    <p className="small">{t("To")}: {email.recipient}</p>
    <p className="small">{t("Subject")}: {email.subject}</p>
    <pre className="small" style={{ whiteSpace: "pre-wrap" }}>{email.body}</pre>
    {outcome === "sent" && <p className="small" role="status">{t("Delay email sent to the customer.")}</p>}
    {outcome === "sending" && <p className="small" role="status">{t("Sending through the shared Gmail mailbox…")}</p>}
    {outcome === "failed" && <p className="error-text" role="alert">{t("Email was not sent.")} {item.result?.error}</p>}
    {outcome === "unknown" && <p className="small" role="status">
      {t("Delivery unknown. Do not assume this email was sent — the system checks Gmail Sent automatically and will never resend on its own.")}
    </p>}
    {item.status === "rejected" && <p className="small muted">{t("Delay email discarded.")}</p>}
    {decide.isError && <p className="error-text" role="alert">{errorText(decide.error)}</p>}
    {item.status === "pending" && <div className="row">
      <button type="button" className="button" disabled={decide.isPending} onClick={() => decide.mutate("reject", {
        onSuccess: setCurrent,
      })}>{t("Discard")}</button>
      <button type="button" className="button button-primary" disabled={decide.isPending} onClick={() => setConfirm(true)}>
        {t("Approve and send")}
      </button>
    </div>}
    <ConfirmDialog open={confirm} title={t("Send this email?")} confirmLabel={t("Approve and send")}
      message={<div className="stack"><p>{t("To")}: {email.recipient}</p><p>{t("Subject")}: {email.subject}</p></div>}
      onClose={() => setConfirm(false)}
      onConfirm={() => { setConfirm(false); decide.mutate("approve", { onSuccess: setCurrent }); }} />
  </div>;
}

export function DelayEmail({ orderId }: { orderId: string }) {
  const t = useText();
  const canDraft = useCan("email.draft"), canSendMail = useCan("email.send"), canView = useCan("email.view");
  const canSend = canDraft && canSendMail && canView;
  const queryClient = useQueryClient();
  const create = useMutation({
    mutationKey: ["delay-email", orderId],
    mutationFn: () => apiFetch<ActionProposal>(`/orders/${orderId}/delay-email`, {
      method: "POST", body: { request_id: crypto.randomUUID() },
    }),
  });
  if (!canSend) return null;
  if (create.data) return <Draft proposal={create.data} />;
  return <div className="stack">
    <div className="row">
      <button type="button" className="button button-primary" disabled={create.isPending} onClick={() => { if (!queryClient.isMutating({ mutationKey: ["delay-email", orderId] })) create.mutate(); }}>
        {t("Draft delay email to customer")}
      </button>
    </div>
    {create.isError && <p className="error-text" role="alert">{errorText(create.error)}</p>}
  </div>;
}
