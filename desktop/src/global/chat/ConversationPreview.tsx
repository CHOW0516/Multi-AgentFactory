import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { useText } from "../../i18n/locale";
import { orderNoticeText, workflowText } from "./POChatActivity";
import { pingWidth, placePreview, type Point, type Size } from "./ping-placement";
import { useChatMessages, type ChatThread } from "./threads";

const previewDuration = 6_000;
type PreviewMessage = { key: string; text: string; timestamp: string };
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

export function ConversationPreview({ thread, ping, viewport, open, since, onOpen }: {
  thread: ChatThread;
  ping: Point;
  viewport: Size;
  open: boolean;
  since: number;
  onOpen: () => void;
}) {
  const t = useText();
  const { data, refetch } = useChatMessages(thread.id, Boolean(thread.order_id));
  const page = data?.pages[0];
  const wasOpen = useRef(open);
  const seen = useRef(new Set<string>());
  const [pending, setPending] = useState<PreviewMessage[]>([]);
  const preview = open ? undefined : pending[0];
  const [height, setHeight] = useState(64);
  const bubble = useRef<HTMLButtonElement>(null);
  const width = Math.min(260, Math.max(0, viewport.width - 16));
  const placement = placePreview(ping, viewport, { width, height });

  useEffect(() => {
    if (wasOpen.current && !open) void refetch({ cancelRefetch: false });
    wasOpen.current = open;
  }, [open, refetch]);

  useEffect(() => {
    if (open) setPending((current) => current.length ? [] : current);
    if (!page) return;
    const arrivals: PreviewMessage[] = [];
    for (const message of pingMessages(page, t)) {
      if (seen.current.has(message.key)) continue;
      seen.current.add(message.key);
      if (!open && Date.parse(message.timestamp) >= since) arrivals.push(message);
    }
    if (arrivals.length) {
      arrivals.sort((first, second) => Date.parse(first.timestamp) - Date.parse(second.timestamp));
      setPending((current) => [...current, ...arrivals]);
    }
  }, [open, page, since, t]);

  useEffect(() => {
    if (!preview) return;
    const timer = window.setTimeout(() => {
      setPending((current) => current[0] === preview ? current.slice(1) : current);
    }, previewDuration);
    return () => window.clearTimeout(timer);
  }, [preview]);

  useLayoutEffect(() => {
    const element = bubble.current;
    if (element) setHeight(element.getBoundingClientRect().height);
  }, [preview, width]);

  if (!preview) return null;
  const tailX = Math.max(10, Math.min(width - 18, ping.x + pingWidth / 2 - placement.x - 4));
  const style = { left: placement.x - ping.x, top: placement.y - ping.y, width, "--ping-tail-x": `${tailX}px` } as CSSProperties;
  return <button ref={bubble} type="button" className="ping-conversation-preview" data-side={placement.side}
    style={style}
    onClick={onOpen}>
    <span>{preview.text}</span>
  </button>;
}
