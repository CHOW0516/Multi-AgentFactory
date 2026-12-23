import { Link } from "react-router-dom";
import { messageText } from "../../components/AgentBadge";
import { formatDate, formatDateTime } from "../../components/format";
import { useLocale, useText } from "../../i18n/locale";
import { actionLabel } from "../notifications/NoticeCard";
import type { POChatNotice, POChatUpdate } from "./threads";

type WorkflowMessage = Pick<POChatUpdate, "kind" | "created_at" | "revision" | "reason" | "planned_start" | "recipient" | "shortages">;

const routineMessages: Record<string, string> = {
  po_received: "I received this PO and extracted its details.",
  po_revision: "I received this PO and extracted its details.",
  po_fields_review: "Please check the extracted PO details before the order can move forward.",
  po_reviewed: "PO review is complete. The order is ready for DFM.",
  previous_design_found: "I found a previous design for this part. Reply “reuse drawing” to review it here.",
  dfm_drawing_needed: "DFM is waiting for a drawing. Please upload it to the order.",
  dfm_completed: "DFM is complete. The order is now in Materials.",
  materials_ready: "All required materials are available and allocated. The order is ready to schedule.",
  materials_pending: "The order is waiting on materials. Scheduling is on hold.",
  schedule_review: "The schedule is ready. Please review it before production can start.",
  production_started: "Production has started.",
  production_completed: "Production is complete.",
};

/** The order step each message is about, so its button opens the page Ping talks about. */
const messageStages: Record<string, string> = {
  po_received: "po_review",
  po_revision: "po_review",
  po_fields_review: "po_review",
  po_reviewed: "po_review",
  previous_design_found: "designing",
  previous_design_reused: "designing",
  dfm_drawing_needed: "designing",
  dfm_completed: "designing",
  materials_ready: "materials",
  materials_pending: "materials",
  materials_shortage: "materials",
  schedule_review: "schedule",
  schedule_blocked: "schedule",
  schedule_approved: "schedule",
  schedule_email_sent: "schedule",
  production_started: "production",
  production_blocked: "production",
  production_completed: "production",
  behind_schedule: "production",
  late_job_absorbed: "production",
};

function messageLink(kind: string, orderId?: string | null) {
  const stage = messageStages[kind];
  return orderId && stage ? `/orders/${orderId}?stage=${stage}` : null;
}

function reasonText(value?: string | null) {
  return value?.trim().replace(/[.!?]+$/, "");
}

function shortfallDetails(details?: string | null) {
  return [...(details ?? "").matchAll(/([\w./-]+): short (\d+(?:\.\d+)?) ([^.;\n]+)\./g)]
    .map(([, material, quantity, unit]) => ({ material, quantity, unit: unit.trim() }));
}

function PingEventMessage({ text, timestamp, link, onNavigate }: {
  text: string; timestamp: string; link: string | null; onNavigate?: () => void;
}) {
  const t = useText();
  const timezone = useLocale((state) => state.timezone);
  return <article className="chat-bubble chat-reply chat-workflow-message" aria-label="Ping">
    <div>{text}</div>
    <footer className="chat-workflow-footer">
      <time className="small muted" dateTime={timestamp}>{formatDateTime(timestamp, timezone)}</time>
      {link && <Link className="button button-small" to={link} onClick={onNavigate}>{t(actionLabel(link, "Update"))}</Link>}
    </footer>
  </article>;
}

export function workflowText(update: WorkflowMessage, t: ReturnType<typeof useText>) {
  switch (update.kind) {
    case "dfm_drawing_needed":
      return update.reason || t(routineMessages.dfm_drawing_needed);
    case "previous_design_reused":
      return update.revision
        ? t("The previous design was reused with drawing revision {revision}. The order is now in Materials.", { revision: update.revision })
        : t("The previous design was reused. The order is now in Materials.");
    case "materials_shortage": {
      const shortages = update.shortages?.length ? update.shortages : shortfallDetails(update.reason);
      if (!shortages.length) {
        const detail = reasonText(update.reason);
        const message = t("The order is short on materials. Scheduling is on hold until they’re available.");
        return detail ? `${detail}. ${message}` : message;
      }
      const [first, ...rest] = shortages;
      const format = ({ quantity, unit, material }: typeof first) =>
        ({ quantity: quantity.replace(/(\.\d*?[1-9])0+$|\.0+$/, "$1"), unit, material });
      if (!rest.length) return t("The order is short {quantity} {unit} of {material}. Scheduling is on hold until it’s available.", format(first));
      return t("The order is short {materials}. Scheduling is on hold until they’re available.", {
        materials: shortages.map((shortage) => t("{quantity} {unit} of {material}", format(shortage))).join(", "),
      });
    }
    case "schedule_blocked":
    case "production_blocked": {
      const known = reasonText(update.reason);
      const reason = known && t(known);
      return update.kind === "schedule_blocked"
        ? reason ? t("Scheduling is on hold because {reason}.", { reason }) : t("Scheduling is on hold.")
        : reason ? t("Production is on hold because {reason}.", { reason }) : t("Production is on hold.");
    }
    case "schedule_approved":
      return update.planned_start
        ? t("The schedule was approved. Production is planned to start on {date}.", { date: formatDate(update.planned_start) })
        : t("The schedule was approved.");
    case "schedule_email_sent":
      return update.recipient ? t("The schedule email was sent to {recipient}.", { recipient: update.recipient })
        : t("The schedule email was sent.");
    default:
      return routineMessages[update.kind] ? t(routineMessages[update.kind]) : null;
  }
}

export function WorkflowUpdate({ update, orderId, onNavigate }: {
  update: WorkflowMessage; orderId?: string | null; onNavigate?: () => void;
}) {
  const t = useText();
  const text = workflowText(update, t);
  return text ? <PingEventMessage text={text} timestamp={update.created_at}
    link={messageLink(update.kind, orderId)} onNavigate={onNavigate} /> : null;
}

function noticeMessageKind(notice: POChatNotice) {
  return notice.workflow_code ?? ({
    po_receipt: "po_received", field_check: "po_fields_review", approval_created: "schedule_review",
    material_shortage: "materials_shortage", drawing_needed: "dfm_drawing_needed",
  } as Record<string, string>)[notice.kind] ?? notice.kind;
}

export function orderNoticeText(notice: POChatNotice, t: ReturnType<typeof useText>) {
  const kind = noticeMessageKind(notice);
  const text = workflowText({
    kind, created_at: notice.created_at, reason: notice.timeline_detail ?? notice.body,
  }, t);
  if (text) return text;
  const title = notice.message_template ? messageText(notice.message_template) : t(notice.title);
  const body = notice.detail_template ? messageText(notice.detail_template) : notice.body && t(notice.body);
  return body && body !== title ? `${title}\n${body}` : title;
}

export function OrderNotice({ notice, orderId, onNavigate }: {
  notice: POChatNotice; orderId?: string | null; onNavigate?: () => void;
}) {
  const t = useText();
  return <PingEventMessage text={orderNoticeText(notice, t)} timestamp={notice.created_at}
    link={messageLink(noticeMessageKind(notice), orderId) ?? notice.link} onNavigate={onNavigate} />;
}
