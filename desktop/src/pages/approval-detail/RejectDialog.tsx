import { useState } from "react";
import { Dialog } from "../../components/Dialog";
import { useText } from "../../i18n/locale";

export type RejectReason = "replan" | "decline";

const REASONS: { value: RejectReason; label: string; help: string }[] = [
  { value: "replan", label: "Re-plan", help: "Planning tries again with your comment." },
  { value: "decline", label: "Decline the order", help: "Sales gets a polite decline draft. Holds are released." },
];

export function RejectDialog({ open, onClose, onSubmit, busy, allowedReasons }: {
  open: boolean; onClose: () => void; busy?: boolean;
  onSubmit: (reason: RejectReason, comment: string) => void;
  allowedReasons?: RejectReason[];
}) {
  const t = useText();
  const options = allowedReasons?.length ? REASONS.filter((option) => allowedReasons.includes(option.value)) : REASONS;
  const [reason, setReason] = useState<RejectReason | null>(() => (options.length === 1 ? options[0].value : null));
  const [comment, setComment] = useState("");
  const [showError, setShowError] = useState(false);

  function submit() {
    const chosen = reason ?? (options.length === 1 ? options[0].value : null);
    if (!chosen) { setShowError(true); return; }
    onSubmit(chosen, comment.trim());
  }

  return (
    <Dialog open={open} title={t("Reject this plan")} onClose={onClose} testId="reject-dialog" footer={
      <>
        <button type="button" className="button" onClick={onClose}>{t("Cancel")}</button>
        <button type="button" className="button button-danger" data-testid="reject-submit" disabled={busy} onClick={submit}>
          {busy ? t("Sending…") : t("Reject")}
        </button>
      </>
    }>
      <fieldset className="radio-list" style={{ border: "none", padding: 0, margin: 0 }}>
        <legend className="small muted" style={{ marginBottom: 8 }}>{t("Why?")}</legend>
        {options.map((option) => (
          <label key={option.value}>
            <input type="radio" name="reject-reason" value={option.value} data-testid={`reject-reason-${option.value}`}
              checked={(reason ?? (options.length === 1 ? options[0].value : null)) === option.value}
              onChange={() => { setReason(option.value); setShowError(false); }} />
            <span><strong>{t(option.label)}</strong> <span className="muted small">{t(option.help)}</span></span>
          </label>
        ))}
      </fieldset>
      {showError ? <p className="error-text" role="alert">{t("Choose a reason.")}</p> : null}
      <div className="field">
        <label htmlFor="reject-comment">{t("Comment (shared with planning and sales)")}</label>
        <textarea id="reject-comment" data-testid="reject-comment" value={comment} onChange={(event) => setComment(event.target.value)} />
      </div>
    </Dialog>
  );
}
