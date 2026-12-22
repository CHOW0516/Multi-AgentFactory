import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type Dispatch, type SetStateAction } from "react";
import { useLiveEvents } from "../../api/client";
import { useText } from "../../i18n/locale";
import { orderNoticeText, workflowText } from "./POChatActivity";
import { pingWidth, placePreview, type Point, type Size } from "./ping-placement";
import { useChatAccount, useChatMessages, type ChatThread } from "./threads";

const previewDuration = 8_000;
type PreviewMessage = { key: string; text: string; timestamp: string };
export type ChatPreview = PreviewMessage & { thread?: ChatThread; link?: string | null; shownAt?: number };
type MessagePage = NonNullable<ReturnType<typeof useChatMessages>["data"]>["pages"][number];

function pingMessages(page: MessagePage, t: ReturnType<typeof useText>) {
  const notices = page.notices ?? [];
  const updates = page.updates ?? [];
  const replaced = new Set([...notices, ...updates].flatMap((event) => event.replaces));
  const messages: PreviewMessage[] = [];
  for (const notice of notices) {
    if (!notice.duplicate) {
      messages.push({ key: `notice:${notice.id}`, text: orderNoticeText(notice, t), timestamp: notice.created_at });
    }
  }
  for (const update of updates) {
    const text = workflowText(update, t);
    if (text) messages.push({ key: `update:${update.kind}:${update.id}`, text, timestamp: update.created_at });
  }
  for (const entry of page.entries) {
    const text = entry.kind === "turn"
      ? entry.status === "complete" && entry.answer?.trim()
      : !replaced.has(entry.kind) && workflowText(entry, t);
    if (text) messages.push({ key: `entry:${entry.id}`, text, timestamp: entry.finished_at ?? entry.created_at });
  }
  return messages;
}

function PreviewSource({ thread, poll, open, onMessages }: {
  thread: ChatThread;
  poll: boolean;
  open: boolean;
  onMessages: (thread: ChatThread, messages: PreviewMessage[]) => void;
}) {
  const t = useText();
  const { data, refetch } = useChatMessages(thread.id, Boolean(thread.order_id), poll);
  const page = data?.pages[0];
  const wasOpen = useRef(open);
  useEffect(() => {
    if (poll && wasOpen.current && !open) void refetch({ cancelRefetch: false });
    wasOpen.current = open;
  }, [open, poll, refetch]);
  useEffect(() => {
    if (page) onMessages(thread, pingMessages(page, t));
  }, [onMessages, page, t, thread]);
  return null;
}

export function ConversationPreview({ selected, threads, ping, viewport, open, since, seen, watched, onWatch, pending, setPending, onOpen, onNavigate }: {
  selected?: ChatThread | null;
  threads: ChatThread[];
  ping: Point;
  viewport: Size;
  open: boolean;
  since: number;
  seen: Set<string>;
  watched: Set<string>;
  onWatch: (id: string) => void;
  pending: ChatPreview[];
  setPending: Dispatch<SetStateAction<ChatPreview[]>>;
  onOpen: (thread: ChatThread) => void;
  onNavigate: (link: string) => void;
}) {
  const t = useText();
  const account = useChatAccount();
  const preview = open ? undefined : pending[0];
  const [height, setHeight] = useState(64);
  const bubble = useRef<HTMLButtonElement>(null);
  const width = Math.min(260, Math.max(0, viewport.width - 16));
  const placement = placePreview(ping, viewport, { width, height });

  useLiveEvents(["chat_thread_changed"], ({ data }) => {
    if (!data.deleted) onWatch(data.thread_id);
  });
  useLiveEvents(["chat_progress"], ({ data }) => { if (data.phase === "done") onWatch(data.thread_id); });
  useLiveEvents(["order_state_changed", "approval_created"], ({ data }) => onWatch(data.order_id));
  useLiveEvents(["notification"], (event) => {
    const { data } = event;
    const userId = account?.split(":")[0];
    if (data.user_ids.length && !data.user_ids.includes(userId ?? "")) return;
    const orderId = data.link?.match(/^\/orders\/([^/?#]+)/)?.[1];
    if (orderId) onWatch(orderId);
    if (open || data.actionable === false || !data.title) return;
    const key = `live-notice:${data.kind}:${data.link ?? ""}:${event.at}`;
    if (seen.has(key)) return;
    seen.add(key);
    const matchingThread = orderId ? threads.find((thread) => thread.order_id === orderId && !thread.archived) : undefined;
    setPending((current) => [...current, {
      key,
      text: t(data.title),
      timestamp: event.at,
      thread: matchingThread,
      link: data.link,
    }]);
  });

  useEffect(() => {
    if (open) setPending((current) => current.length ? [] : current);
  }, [open, setPending]);

  const onMessages = useCallback((thread: ChatThread, messages: PreviewMessage[]) => {
    const arrivals: ChatPreview[] = [];
    for (const message of messages) {
      const key = `${thread.id}:${message.key}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (!open && Date.parse(message.timestamp) >= since) arrivals.push({ ...message, thread });
    }
    if (arrivals.length) {
      arrivals.sort((first, second) => Date.parse(first.timestamp) - Date.parse(second.timestamp));
      setPending((current) => [...current, ...arrivals]);
    }
  }, [open, seen, setPending, since]);

  useEffect(() => {
    if (!preview) return;
    if (preview.shownAt === undefined) {
      const shownAt = Date.now();
      setPending((current) => current[0] === preview ? [{ ...preview, shownAt }, ...current.slice(1)] : current);
      return;
    }
    const timer = window.setTimeout(() => {
      setPending((current) => current[0] === preview ? current.slice(1) : current);
    }, Math.max(0, preview.shownAt + previewDuration - Date.now()));
    return () => window.clearTimeout(timer);
  }, [preview, setPending]);

  useLayoutEffect(() => {
    const element = bubble.current;
    if (element) setHeight(element.getBoundingClientRect().height);
  }, [preview, width]);

  const tailX = Math.max(10, Math.min(width - 18, ping.x + pingWidth / 2 - placement.x - 4));
  const style = { left: placement.x - ping.x, top: placement.y - ping.y, width, "--ping-tail-x": `${tailX}px` } as CSSProperties;
  const activity = threads.filter((thread) => !thread.archived &&
    (watched.has(thread.id) || Boolean(thread.order_id && watched.has(thread.order_id))
      || Date.parse(thread.last_message_at ?? "") >= since));
  const sources = selected ? [selected, ...activity.filter((thread) => thread.id !== selected.id)] : activity;
  return <>
    {sources.map((thread) => <PreviewSource key={thread.id} thread={thread}
      poll={thread.id === selected?.id} open={open} onMessages={onMessages} />)}
    {preview && <button ref={bubble} type="button" className="ping-conversation-preview" data-side={placement.side}
    style={style}
    onClick={() => {
      if (preview.thread) {
        onOpen(preview.thread);
      } else if (preview.link) {
        setPending((current) => current.filter((item) => item !== preview));
        onNavigate(preview.link);
      }
    }}>
    <span>{preview.text}</span>
  </button>}
  </>;
}
