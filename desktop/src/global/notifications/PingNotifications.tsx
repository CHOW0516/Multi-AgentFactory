import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { useLiveEvents } from "../../api/client";
import type { LiveEvent } from "../../api/types";
import { usePreferences } from "../../i18n/preferences";
import { useAuthStore } from "../../shell/auth-store";
import { placeNotifications, type Point, type Size } from "../chat/ping-placement";
import { isForUser } from "./index";
import { NotificationCard, noticeCategory } from "./NoticeCard";

type Notice = LiveEvent<"notification">["data"] & { id: number };
const displayMilliseconds = 6000;

export function PingNotifications({ ping, viewport, composer }: {
  ping: Point;
  viewport: Size;
  composer?: Point & Size;
}) {
  const userId = useAuthStore((state) => state.user?.id);
  const enabled = usePreferences().data?.popups ?? true;
  const [notices, setNotices] = useState<Notice[]>([]);
  const nextId = useRef(0);
  const stack = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  const dismiss = useCallback((id: number) => {
    setNotices((current) => current.filter((notice) => notice.id !== id));
  }, []);

  useLiveEvents(["notification"], (event) => {
    if (!enabled || !isForUser(event, userId)) return;
    const notice = { ...event.data, id: nextId.current++ };
    setNotices((current) => [notice, ...current]);
  });

  useEffect(() => {
    if (!enabled) setNotices([]);
  }, [enabled]);

  useLayoutEffect(() => {
    const element = stack.current;
    if (!element) return;
    const measure = () => {
      const { width, height } = element.getBoundingClientRect();
      setSize((previous) => previous.width === width && previous.height === height ? previous : { width, height });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [enabled, notices.length, viewport.width, viewport.height]);

  if (!enabled || !notices.length) return null;
  const { side, tail, left, top } = placeNotifications(ping, viewport, size, composer);
  return <div ref={stack} className="ping-notification-bubble" data-side={side}
    style={{ left, top, "--ping-notification-tail": `${tail}px` } as CSSProperties}>
    <div className="ping-notification-list">
      {notices.map((notice) => <PingNotification key={notice.id} notice={notice} dismiss={dismiss} />)}
    </div>
  </div>;
}

function PingNotification({ notice, dismiss }: { notice: Notice; dismiss: (id: number) => void }) {
  const { id } = notice;

  useEffect(() => {
    const timer = window.setTimeout(() => dismiss(id), displayMilliseconds);
    return () => window.clearTimeout(timer);
  }, [dismiss, id]);

  return <div role={noticeCategory(notice) === "Update" ? "status" : "alert"}>
    <NotificationCard notice={notice} dismiss={() => dismiss(id)} onOpen={() => dismiss(id)} />
  </div>;
}
