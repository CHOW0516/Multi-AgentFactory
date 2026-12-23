import { Icon } from "../../shell/icons";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import type { NoticeTemplates } from "../../api/types";
import { messageText } from "../../components/AgentBadge";
import { useLocale, useText } from "../../i18n/locale";
import "./notice.css";

type Category = "Issue" | "Approval" | "Update";
type NoticeData = NoticeTemplates & {
  kind: string;
  title: string;
  body: string | null;
  link: string | null;
  severity?: "info" | "warning" | "critical";
};

const approvalKinds = new Set([
  "approval_created", "approval_waiting", "approval_reminder", "approval_escalated",
  "field_check", "fields_need_review", "sender_review", "reply_drafted", "purchase_drafted", "schedule_approval", "dfm_choice_required",
  "material_use",
]);
const issueKinds = new Set([
  "workflow_failed", "order_cancelled", "order_stuck", "behind_schedule", "email_skipped",
  "qc_incomplete", "machine_unavailable", "machine_down", "order_at_risk", "material_short",
  "material_shortage", "person_needed", "customer_silent", "energy_idle", "energy_abnormal",
]);

export function noticeCategory(notice: Pick<NoticeData, "kind" | "link" | "severity">): Category {
  if (approvalKinds.has(notice.kind)) return "Approval";
  if (issueKinds.has(notice.kind) || notice.severity === "critical" || notice.severity === "warning") return "Issue";
  if (notice.link?.startsWith("/approvals")) return "Approval";
  return "Update";
}

export function actionLabel(link: string, category: Category) {
  if (link.includes("guide=1")) return "Fix it";
  if (category === "Approval") return "Review";
  if (/^\/materials\b|[?&]stage=materials(?:&|$)/.test(link)) return "View Materials";
  if (/^\/schedule\b|[?&]stage=schedule(?:&|$)/.test(link)) return "View schedule";
  if (/[?&]stage=production(?:&|$)/.test(link)) return "View Production";
  if (/[?&]stage=designing(?:&|$)/.test(link)) return "Open DFM";
  if (/[?&]stage=po_review(?:&|$)/.test(link)) return "View PO";
  if (link.startsWith("/orders/")) return "View order";
  return "Open";
}

export function NoticeCard({ category, title, detail, action, dismiss, unread, children }: {
  category: Category;
  title: string;
  detail?: string | null;
  action?: ReactNode;
  dismiss?: () => void;
  unread?: boolean;
  children?: ReactNode;
}) {
  const t = useText();
  const language = useLocale((state) => state.language);
  const label = category === "Issue" && language !== "en" ? t("Issue (notification)") : t(category);
  const normalize = (value: string) => value.trim().replace(/[.!]+$/, "").toLowerCase();
  return <article className="ping-notice" data-category={category.toLowerCase()}>
    <div className="ping-notice-heading">
      {unread && <span className="ping-notice-unread" aria-label={t("Unread")} />}
      <span className="ping-notice-category">{label}</span>
      <strong>{title}</strong>
      {dismiss && <button className="icon-button ping-notice-close" type="button" aria-label={t("Close")} onClick={dismiss}><Icon name="close" size={14} /></button>}
    </div>
    {detail && normalize(detail) !== normalize(title) && <p className="ping-notice-detail">{detail}</p>}
    {children}
    {action && <div className="ping-notice-action">{action}</div>}
  </article>;
}

export function NotificationCard({ notice, onOpen, dismiss, unread, titleLabel, linkLabel, children }: {
  notice: NoticeData;
  onOpen?: () => void;
  dismiss?: () => void;
  unread?: boolean;
  titleLabel?: string;
  linkLabel?: string;
  children?: ReactNode;
}) {
  const t = useText();
  const category = noticeCategory(notice);
  const order = category === "Approval" ? /^Approval (?:needed|pending)(?: for |:\s*)(.+)$/.exec(notice.title)?.[1] : undefined;
  const title = titleLabel ? t(titleLabel) : order
    ? t("Decision for {order}", { order })
    : notice.message_template ? messageText(notice.message_template) : t(notice.title);
  const detail = notice.detail_template ? messageText(notice.detail_template) : notice.body && t(notice.body);
  return <NoticeCard category={category} title={title} detail={detail} dismiss={dismiss} unread={unread}
    action={notice.link
      ? <Link className="button button-small" to={notice.link} onClick={onOpen}>{t(linkLabel ?? actionLabel(notice.link, category))}</Link>
      : unread && onOpen
        ? <button type="button" className="link-button small" onClick={onOpen}>{t("Mark as read")}</button>
        : undefined}>{children}</NoticeCard>;
}
