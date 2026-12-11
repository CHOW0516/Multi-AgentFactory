import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { apiFetch } from "../../api/client";
import type { NotificationOut } from "../../api/types";
import { messageText } from "../../components/AgentBadge";
import { itemsOf } from "../../components/api-helpers";
import { useCan } from "../../components/roles";
import { useAssistantNotifications, useMarkNotificationRead } from "../../global/chat/AssistantFeed";
import { useProblems } from "../../global/guide/guide-store";
import { noticeCategory } from "../../global/notifications/NoticeCard";
import { useLocale, useText } from "../../i18n/locale";
import { proposalLabels, type ActionProposal } from "../approvals/proposal-types";

type Category = ReturnType<typeof noticeCategory>;
const filters = ["All", "Issue", "Approval", "Update"] as const;
type Filter = typeof filters[number];
type Text = ReturnType<typeof useText>;
export type NoticeChat = { threadId?: string | null; messageId?: string | null; orderId?: string | null; proposalId?: string | null };
type ChatNotice = NotificationOut & { thread_id?: string | null; message_id?: string | null; order_id?: string | null };
type Entry = {
  id: string;
  category: Category;
  title: string;
  context?: string | null;
  link?: string | null;
  action?: string;
  onOpen?: () => void;
  chat?: NoticeChat;
};

const orderReference = /\b(?:[A-Z0-9]+-)*\b(?:PO|SO)-[A-Z0-9]+(?:-[A-Z0-9]+)*\b/i;
const materialKinds = new Set(["material_short", "material_shortage"]);
const reviewKinds = new Set(["approval_created", "approval_waiting", "approval_reminder", "approval_escalated", "schedule_approval"]);
const materialLink = (link: string) => /^\/materials\b|[?&]stage=materials(?:&|$)/.test(link);
const scheduleLink = (link: string) => /^\/schedule\b|[?&]stage=schedule(?:&|$)/.test(link);
const orderPath = (link?: string | null) => link?.match(/^\/orders\/([^/?#]+)/)?.[1];

function noticeEntry(notice: ChatNotice, t: Text): Entry {
  const category = noticeCategory(notice);
  const link = notice.link ?? "";
  const rawTitle = notice.message_template ? messageText(notice.message_template) : t(notice.title);
  const detail = (notice.detail_template ? messageText(notice.detail_template) : notice.body && t(notice.body))?.trim();
  const order = notice.message_template?.values.order ?? notice.message_template?.values.po
    ?? rawTitle.match(orderReference)?.[0] ?? detail?.match(orderReference)?.[0];
  const isScheduleReview = category === "Approval" && (scheduleLink(link) || notice.kind === "schedule_approval");
  const isMaterialIssue = category === "Issue" && materialKinds.has(notice.kind);
  const isDfmUpdate = category === "Update" && (notice.kind === "dfm_completed" || /^DFM completed\b/i.test(notice.title));
  const title = isScheduleReview ? t("Schedule ready for review")
    : isMaterialIssue ? t("Material shortage")
    : isDfmUpdate ? t("DFM completed")
    : rawTitle;
  const titleContext = isDfmUpdate ? rawTitle.split(" · ")[1] : undefined;
  const explanation = detail && detail.replace(/[.!]+$/, "").toLowerCase() !== rawTitle.replace(/[.!]+$/, "").toLowerCase()
    ? detail : titleContext ?? (isScheduleReview ? t("Awaiting your approval") : undefined);
  const context = [order && !title.includes(String(order)) && !explanation?.includes(String(order)) ? order : null, explanation]
    .filter(Boolean).join(" · ");
  const action = isScheduleReview ? "Review Schedule"
    : category === "Approval" ? "Review"
    : materialLink(link) ? "View Materials"
    : scheduleLink(link) ? "View schedule"
    : orderPath(link) ? "View order"
    : "Open";
  const params = new URLSearchParams(link.split("?")[1]);
  const threadId = notice.thread_id ?? (link.startsWith("/agent-chat?") ? params.get("thread") : null);
  const messageId = notice.message_id ?? (link.startsWith("/agent-chat?") ? params.get("message") : null);
  const orderId = notice.order_id ?? orderPath(link) ?? (link.startsWith("/agent-chat?") ? params.get("order") : null);
  const proposalId = link.startsWith("/approvals?") ? params.get("proposal") : null;
  const chat = threadId || orderId || proposalId ? { threadId, messageId, orderId, proposalId } : undefined;
  return { id: notice.id, category, title, context, link, action: t(action), chat };
}

export function AgentChatNotifications({ openChat }: {
  openChat: (chat: NoticeChat) => Promise<"opened" | "missing" | "error" | "cancelled">;
}) {
  const t = useText();
  const language = useLocale((state) => state.language);
  const [filter, setFilter] = useState<Filter>("All");
  const [feedback, setFeedback] = useState<{ id: string; text: string }>();
  const notifications = useAssistantNotifications();
  const problems = useProblems();
  const markRead = useMarkNotificationRead();
  const canViewProposals = useCan("assistant.actions");
  const proposals = useQuery({
    queryKey: ["action-proposals"],
    enabled: canViewProposals,
    queryFn: () => apiFetch<ActionProposal[]>("/action-proposals"),
    refetchInterval: 60_000,
  });
  const records = itemsOf(notifications.data);
  const entries: Entry[] = [
    ...(problems.data ?? []).flatMap((problem): Entry[] => {
      const material = problem.code === "material_shortage";
      const review = problem.code === "plan_review_waiting";
      if (records.some((record) => orderPath(record.link) === problem.order_id
        && (material ? materialKinds.has(record.kind) : review ? reviewKinds.has(record.kind) : record.kind === problem.code))) return [];
      const stagePath = problem.steps[0]?.path;
      const detail = material
        ? t(problem.fix.split(" A draft purchase request was made.")[0])
        : review ? t("Awaiting your approval") : "";
      return [{
        id: `problem-${problem.order_id}`,
        category: review ? "Approval" : noticeCategory({ kind: problem.code, link: problem.link, severity: "warning" }),
        title: material ? t("Material shortage") : review ? t("Schedule ready for review") : t(problem.title),
        context: [problem.order_number, detail].filter(Boolean).join(" · "),
        link: (material || review) && stagePath ? stagePath : problem.link,
        action: t(material ? "View Materials" : review ? "Review Schedule" : "Fix it"),
        chat: { orderId: problem.order_id },
      }];
    }),
    ...itemsOf(proposals.data).filter((proposal) => proposal.status === "pending").map((proposal): Entry => ({
      id: `proposal-${proposal.id}`,
      category: "Approval",
      title: t(proposalLabels[proposal.kind]),
      context: proposal.target_label,
      link: `/approvals?proposal=${proposal.id}`,
      action: t(proposal.kind === "approve_plan" || proposal.kind === "schedule" ? "Review Schedule" : "Review proposal"),
      chat: { proposalId: proposal.id },
    })),
    ...records.map((notice) => ({
      ...noticeEntry(notice, t),
      onOpen: notice.read_at ? undefined : () => markRead.mutate(notice.id),
    })),
  ];
  const matching = entries.filter((entry) => filter === "All" || entry.category === filter);
  const label = (value: Filter) => value === "Issue" && language !== "en" ? t("Issue (notification)") : t(value);

  async function jump(entry: Entry) {
    if (!entry.chat) return;
    const finding = { id: entry.id, text: t("Finding conversation…") };
    setFeedback(finding);
    const result = await openChat(entry.chat);
    if (result === "opened") entry.onOpen?.();
    setFeedback((current) => current !== finding ? current
      : result === "missing" ? { id: entry.id, text: t("No related conversation.") }
      : result === "error" ? { id: entry.id, text: t("Could not open the conversation.") }
      : undefined);
  }

  return <section className="agent-chat-notifications" aria-labelledby="agent-chat-notifications">
    <header className="agent-chat-section-head">
      <h2 id="agent-chat-notifications">{t("Notifications")}</h2>
      <div className="agent-chat-filters" role="group" aria-label={t("Notification filters")}>
        {filters.map((value) => <button key={value} type="button" className="button button-small"
          aria-pressed={filter === value} onClick={() => setFilter(value)}>{label(value)}</button>)}
      </div>
    </header>
    <div className="agent-chat-notice-list">
      {notifications.isError && <p className="error-text" role="alert">{t("Could not load notifications.")}</p>}
      {notifications.isPending && !matching.length && <p className="muted" role="status">{t("Loading notifications…")}</p>}
      {notifications.isSuccess && !matching.length && <p className="muted">{t(filter === "All" ? "No recent notifications or proposals." : "No notices in this category.")}</p>}
      <ul>{matching.map((entry) => <li key={entry.id} data-category={entry.category.toLowerCase()}>
        <span className="agent-chat-notice-category">{label(entry.category)}</span>
        {entry.chat ? <button type="button" className="agent-chat-notice-chat" onClick={() => void jump(entry)}>
          <strong>{entry.title}</strong>
          {entry.context && <span>{entry.context}</span>}
        </button> : <><h3>{entry.title}</h3>{entry.context && <p>{entry.context}</p>}</>}
        {feedback?.id === entry.id && <p role="status">{feedback.text}</p>}
        {entry.link && <Link className="button button-small agent-chat-notice-link" to={entry.link} onClick={entry.onOpen}>{entry.action}</Link>}
      </li>)}</ul>
    </div>
  </section>;
}
