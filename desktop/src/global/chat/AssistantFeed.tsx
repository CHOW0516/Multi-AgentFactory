import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCan } from "../../components/roles";
import { useState } from "react";
import { Link } from "react-router-dom";
import { apiFetch } from "../../api/client";
import type { NotificationOut } from "../../api/types";
import { AgentBadge, messageText } from "../../components/AgentBadge";
import { itemsOf } from "../../components/api-helpers";
import { timeSince } from "../../components/format";
import { useText } from "../../i18n/locale";
import { proposalLabels, proposalStatuses, type ActionProposal } from "../../pages/approvals/proposal-types";
import { useAuthStore } from "../../shell/auth-store";
import { Icon } from "../../shell/icons";

export type ActionableNotification = NotificationOut & {
  actionable?: boolean;
  severity?: "info" | "warning" | "critical";
};

/** Treat backend `actionable` field when present; until migration 0009 lands, unread items count as actionable. */
export function isActionableNotification(notification: ActionableNotification): boolean {
  return typeof notification.actionable === "boolean" ? notification.actionable : true;
}

export function useAssistantNotifications() {
  const userId = useAuthStore((state) => state.user?.id);
  return useQuery({
    queryKey: ["notifications"],
    enabled: Boolean(userId),
    queryFn: () => apiFetch<ActionableNotification[] | { items: ActionableNotification[] }>("/notifications"),
    refetchInterval: 60_000,
  });
}

export function AssistantFeed({
  notifications,
  isError,
  onNavigate,
  onAcknowledge,
}: {
  notifications: ActionableNotification[];
  isError: boolean;
  onNavigate?: () => void;
  onAcknowledge: (ids: string[]) => void;
}) {
  const t = useText();
  const queryClient = useQueryClient();
  const canViewProposals = useCan("assistant.actions");
  const [expanded, setExpanded] = useState(true);

  const proposalsQuery = useQuery({
    queryKey: ["action-proposals"],
    enabled: canViewProposals,
    queryFn: () => apiFetch<ActionProposal[]>("/action-proposals"),
    refetchInterval: 60_000,
  });

  const markRead = useMutation({
    mutationFn: (notificationId: string) => apiFetch(`/notifications/${notificationId}/read`, { method: "POST" }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["notifications"] }),
  });
  const markAllRead = useMutation({
    mutationFn: () => apiFetch("/notifications/read-all", { method: "POST" }),
    onSuccess: () => {
      onAcknowledge(notifications.filter((item) => !item.read_at).map((item) => item.id));
      void queryClient.invalidateQueries({ queryKey: ["notifications"] });
    },
  });

  const pendingProposals = itemsOf(proposalsQuery.data).filter((proposal) => proposal.status === "pending");
  const unreadNotifications = notifications.filter((item) => !item.read_at);
  const unreadCount = unreadNotifications.length;
  const totalAttention = unreadCount + pendingProposals.length;
  const recentNotifications = notifications.slice(0, 8);

  function handleNotificationClick(notification: ActionableNotification) {
    if (!notification.read_at) markRead.mutate(notification.id);
    onAcknowledge([notification.id]);
    if (notification.link) onNavigate?.();
  }

  return (
    <section className="assistant-feed" aria-label={t("Notifications and proposals")}>
      <div className="assistant-feed-bar">
        <button
          type="button"
          className="assistant-feed-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((current) => !current)}
        >
          <Icon name={expanded ? "chevron-down" : "chevron-right"} size={14} />
          <span>{t("Activity")}</span>
          {totalAttention > 0 ? (
            <span className="assistant-feed-count" aria-label={t("{count} items need attention", { count: totalAttention })}>
              {totalAttention > 99 ? "99+" : totalAttention}
            </span>
          ) : null}
        </button>
        {unreadCount > 0 ? (
          <button
            type="button"
            className="link-button small"
            disabled={markAllRead.isPending}
            onClick={() => markAllRead.mutate()}
          >
            {t("Acknowledge")}
          </button>
        ) : null}
      </div>

      {expanded ? (
        <div className="assistant-feed-list">
          {isError ? <p className="error-text small" role="alert">{t("Could not load notifications.")}</p> : null}
          {pendingProposals.map((proposal) => (
            <Link
              key={proposal.id}
              className="assistant-feed-card assistant-feed-proposal"
              to={`/approvals?proposal=${proposal.id}`}
              onClick={onNavigate}
            >
              <div className="assistant-feed-card-head">
                <strong>{t(proposalLabels[proposal.kind])} · {proposal.target_label}</strong>
                <span className="badge badge-action">{t(proposalStatuses[proposal.status])}</span>
              </div>
              <span className="small muted">{t("Review proposal")} · {timeSince(proposal.created_at)} {t("ago")}</span>
            </Link>
          ))}
          {recentNotifications.map((notification) => {
            const title = notification.message_template
              ? messageText(notification.message_template)
              : t(notification.title);
            const body = notification.body
              ? (notification.detail_template ? messageText(notification.detail_template) : t(notification.body))
              : null;
            const content = (
              <>
                <div className="assistant-feed-card-head">
                  <span className="assistant-feed-title">
                    {!notification.read_at ? <span className="assistant-unread-dot" aria-hidden="true" /> : null}
                    <strong>{title}</strong>
                  </span>
                  <AgentBadge agent={notification.agent} link={false} />
                </div>
                {body ? <span className="small muted assistant-feed-body">{body}</span> : null}
                <span className="small muted">{timeSince(notification.created_at)} {t("ago")}</span>
              </>
            );
            return notification.link ? (
              <Link
                key={notification.id}
                className={`assistant-feed-card${notification.read_at ? "" : " is-unread"}`}
                to={notification.link}
                onClick={() => handleNotificationClick(notification)}
              >
                {content}
              </Link>
            ) : (
              <button
                key={notification.id}
                type="button"
                className={`assistant-feed-card${notification.read_at ? "" : " is-unread"}`}
                onClick={() => handleNotificationClick(notification)}
              >
                {content}
              </button>
            );
          })}
          {!isError && pendingProposals.length === 0 && recentNotifications.length === 0 ? (
            <p className="muted small assistant-feed-empty">{t("No recent notifications or proposals.")}</p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
