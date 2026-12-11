// Bell with unread count and list, toasts for live notifications, and a native desktop notification.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { apiFetch, useLiveEvents } from "../../api/client";
import type { LiveEvent, NotificationOut, NoticeTemplates } from "../../api/types";
import { AgentBadge, messageText } from "../../components/AgentBadge";
import { itemsOf } from "../../components/api-helpers";
import "../../components/components.css";
import { timeSince } from "../../components/format";
import { useAuthStore } from "../../shell/auth-store";
import { desktop } from "../../shell/desktop-bridge";
import { Icon } from "../../shell/icons";
import { usePreferences } from "../../i18n/preferences";
import { useText } from "../../i18n/locale";

interface Toast extends NoticeTemplates { id: number; title: string; body: string | null; link: string | null; agent?: string | null; actionable?: boolean }
const TOAST_MILLISECONDS = 6000;
// A toast that asks someone to act stays a bit longer, then moves into the bell (still unread there),
// so toasts never pile up over the page.
const ACTION_TOAST_MILLISECONDS = 15000;
const MAX_TOASTS = 2;

/** A live notification is for this user when it names them, or names nobody (everyone). */
export function isForUser(event: LiveEvent<"notification">, userId: string | undefined): boolean {
  return event.data.user_ids.length === 0 || (userId !== undefined && event.data.user_ids.includes(userId));
}

export default function NotificationsGlobal() {
  const t = useText();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const userId = useAuthStore((state) => state.user?.id);
  const popups = usePreferences().data?.popups ?? true;
  const [open, setOpen] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const popoverRef = useRef<HTMLDivElement>(null);
  const notificationsQuery = useQuery({
    queryKey: ["notifications"], queryFn: () => apiFetch<NotificationOut[] | { items: NotificationOut[] }>("/notifications"),
    refetchInterval: 60_000,
  });
  const notifications = itemsOf(notificationsQuery.data);
  const unread = notifications.filter((notification) => !notification.read_at).length;
  const markRead = useMutation({
    mutationFn: (notificationId: string) => apiFetch(`/notifications/${notificationId}/read`, { method: "POST" }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["notifications"] }),
  });
  const markAllRead = useMutation({
    mutationFn: () => apiFetch("/notifications/read-all", { method: "POST" }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["notifications"] }),
  });

  useLiveEvents(["notification"], (event) => {
    if (!isForUser(event, userId)) return;
    void queryClient.invalidateQueries({ queryKey: ["notifications"] });
    void queryClient.invalidateQueries({ queryKey: ["guide"] });
    if (!popups) return;
    const toast: Toast = { ...event.data, id: Date.now() + Math.random() };
    setToasts((current) => [...current.slice(-(MAX_TOASTS - 1)), toast]);
    setTimeout(() => dismiss(toast.id), toast.actionable ? ACTION_TOAST_MILLISECONDS : TOAST_MILLISECONDS);
    void desktop.notify(
      toast.message_template ? messageText(toast.message_template) : t(toast.title),
      toast.detail_template ? messageText(toast.detail_template) : t(toast.body ?? ""),
    );
  });

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !popoverRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", close); };
  }, [open]);

  function dismiss(toastId: number) {
    setToasts((current) => current.filter((item) => item.id !== toastId));
  }

  function openNotification(notification: NotificationOut) {
    if (!notification.read_at) markRead.mutate(notification.id);
    setOpen(false);
    if (notification.link) navigate(notification.link);
  }

  return (
    <>
      <button type="button" className="icon-button bell" aria-label={`Notifications${unread ? `, ${unread} unread` : ""}`} aria-expanded={open}
        onClick={() => setOpen(!open)}>
        <Icon name="bell" />
        {unread > 0 ? <span className="count-badge" aria-hidden="true">{unread > 9 ? "9+" : unread}</span> : null}
      </button>
      {open ? (
        <div className="card notification-popover" ref={popoverRef} role="dialog" aria-label={t("Notifications")}>
          <header>
            <strong>{t("Notifications")}</strong>
            <span className="small muted">{unread} {t("unread")}</span>
            {unread > 0 && (
              <button type="button" className="link-button small" disabled={markAllRead.isPending}
                onClick={() => markAllRead.mutate()}>{t("Mark all read")}</button>
            )}
          </header>
          {notifications.length === 0 ? <p className="empty-state">{t("Nothing yet.")}</p> : (
            <ul>{notifications.map((notification) => (
              <li key={notification.id} className={notification.read_at ? undefined : "unread"}>
                <button type="button" onClick={() => openNotification(notification)}>
                  <div className="notification-title"><strong>{notification.message_template ? messageText(notification.message_template) : t(notification.title)}</strong><AgentBadge agent={notification.agent} link={false} /></div>
                  {notification.body ? <div className="small muted">{notification.detail_template ? messageText(notification.detail_template) : t(notification.body)}</div> : null}
                  <div className="small muted">{timeSince(notification.created_at)} {t("ago")}</div>
                </button>
              </li>
            ))}</ul>
          )}
        </div>
      ) : null}
      <div className="toast-stack" aria-live="polite">
        {toasts.map((toast) => (
          <div key={toast.id} className={toast.actionable ? "card toast toast-action" : "card toast"} role={toast.actionable ? "alert" : "status"}>
            <div className="notification-title"><strong>{toast.message_template ? messageText(toast.message_template) : t(toast.title)}</strong><AgentBadge agent={toast.agent} link={false} />
              <button type="button" className="link-button small" aria-label={t("Close")} onClick={() => dismiss(toast.id)}>×</button></div>
            {toast.body ? <span className="small muted">{toast.detail_template ? messageText(toast.detail_template) : t(toast.body)}</span> : null}
            {toast.link ? (
              <div><button type="button" className={toast.actionable ? "button button-primary button-small" : "link-button small"}
                onClick={() => { navigate(toast.link as string); dismiss(toast.id); }}>{t(toast.link.includes("guide=1") ? "Fix it" : toast.actionable ? "Review" : "Open")}</button></div>
            ) : null}
          </div>
        ))}
      </div>
    </>
  );
}
