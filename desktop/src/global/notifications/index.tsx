// Bell with unread count and notification history.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { apiFetch, useLiveEvents } from "../../api/client";
import type { LiveEvent, NotificationOut } from "../../api/types";
import { itemsOf } from "../../components/api-helpers";
import "../../components/components.css";
import { useAuthStore } from "../../shell/auth-store";
import { Icon } from "../../shell/icons";
import { useText } from "../../i18n/locale";
import { NotificationCard } from "./NoticeCard";

/** A live notification is for this user when it names them, or names nobody (everyone). */
export function isForUser(event: LiveEvent<"notification">, userId: string | undefined): boolean {
  return event.data.user_ids.length === 0 || (userId !== undefined && event.data.user_ids.includes(userId));
}

export default function NotificationsGlobal() {
  const t = useText();
  const queryClient = useQueryClient();
  const userId = useAuthStore((state) => state.user?.id);
  const [open, setOpen] = useState(false);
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

  function openNotification(notification: NotificationOut) {
    if (!notification.read_at) markRead.mutate(notification.id);
    setOpen(false);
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
                <NotificationCard notice={notification} unread={!notification.read_at} onOpen={() => openNotification(notification)} />
              </li>
            ))}</ul>
          )}
        </div>
      ) : null}
    </>
  );
}
