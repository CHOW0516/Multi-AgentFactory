import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type RefObject } from "react";
import { Link } from "react-router-dom";
import { useGuide, useProblems } from "../guide/guide-store";
import { PingNotifications } from "../notifications/PingNotifications";
import { NoticeCard, NotificationCard, noticeCategory } from "../notifications/NoticeCard";
import { itemsOf } from "../../components/api-helpers";
import { useText } from "../../i18n/locale";
import { DurianPrincess, sendNodDuration } from "./DurianPrincess";
import { useAssistantNotifications, useMarkNotificationRead } from "./AssistantFeed";
import { ConversationEntry, LiveReply } from "./ChatPanel";
import { pingPosition, pingWidth, placeComposer, readPingPosition, savePingPosition, viewportSize, type Point } from "./ping-placement";
import { apiFetch } from "../../api/client";
import type { OrderDetail } from "../../api/types";
import { useCan } from "../../components/roles";
import { STAGE_NAMES, useOpenPage } from "./open-page";
import { cacheFirstMessage, isCurrentChatAccount, messagesKey, postChatMessage, threadsKey, threadUrl, useChatAccount, useChatMessages, useCreateThread, useLiveChatProgress } from "./threads";

const composerGaze = { left: "left", right: "right", above: "up", below: "down" } as const;

export function QuickChat({ launcher, onOpen }: {
  launcher: RefObject<HTMLButtonElement>;
  onOpen: () => void;
}) {
  const t = useText();
  const account = useChatAccount();
  const cache = useQueryClient();
  const { mutateAsync: create } = useCreateThread();
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [chat, setChat] = useState<{ id: string; turn: string } | null>(null);
  const [viewport, setViewport] = useState(viewportSize);
  const [position, setPosition] = useState(readPingPosition);
  const [composerHeight, setComposerHeight] = useState(116);
  const panel = useRef<HTMLElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const pending = useRef(false);
  const composing = useRef(false);
  const threadId = useRef<string | null>(null);
  const attempt = useRef<{ request_id: string; message: string } | null>(null);
  const guideAt = useGuide((state) => state.mascotAt);
  const [movedFromGuide, setMovedFromGuide] = useState<Point | null>(null);
  const guideGaze = useGuide((state) => state.gaze);
  const pingPrompt = useGuide((state) => state.pingPrompt);
  const takePingPrompt = useGuide((state) => state.takePingPrompt);
  const stopGuide = useGuide((state) => state.stop);
  const problems = useProblems().data ?? [];
  const openPage = useOpenPage();
  const canSeeOrders = useCan("orders.view");
  const openOrderId = canSeeOrders ? openPage?.order_id : undefined;
  // Same key as the order page, so this is normally already in the cache.
  const openOrder = useQuery({
    queryKey: ["orders", openOrderId], enabled: Boolean(openOrderId),
    queryFn: () => apiFetch<OrderDetail>(`/orders/${openOrderId}`),
  }).data;
  const openStage = openPage?.stage && STAGE_NAMES[openPage.stage] ? t(STAGE_NAMES[openPage.stage]) : null;
  const notifications = useAssistantNotifications();
  const markRead = useMarkNotificationRead();
  const unread = itemsOf(notifications.data).filter((notice) => !notice.read_at).slice(0, 3);
  const followingGuide = guideAt !== null && guideAt !== movedFromGuide;
  const ping = pingPosition(followingGuide ? guideAt : position, viewport);
  const placement = placeComposer(ping, viewport, composerHeight);
  const messages = useChatMessages(chat?.id ?? null);
  const liveProgress = useLiveChatProgress(chat?.id ?? null);
  const entries = messages.data?.pages.slice().reverse().flatMap((page) => page.entries) ?? [];
  const reply = entries.find((entry) => entry.id === chat?.turn);
  const live = chat?.turn ? liveProgress[chat.turn] : undefined;
  const waitingForReply = Boolean(chat && (!reply || reply.status === "queued" || reply.status === "running"));
  const waiting = sending || waitingForReply;
  const readFailed = Boolean(chat && waitingForReply && messages.isError);
  const showPanel = open || (waiting && !readFailed);
  const replyInLog = open && (reply?.status === "queued" || reply?.status === "running");

  useEffect(() => {
    const resize = () => setViewport(viewportSize());
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);

  useLayoutEffect(() => {
    const element = panel.current;
    if (!showPanel || !element) return;
    const measure = () => setComposerHeight(element.getBoundingClientRect().height);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [showPanel]);

  useEffect(() => { if (open) composer.current?.focus(); }, [open]);

  useLayoutEffect(() => {
    if (log.current && atEnd.current) log.current.scrollTop = log.current.scrollHeight;
  }, [liveProgress, messages.data, open, waiting]);

  // "Ask Ping to do it" from the guide: open the chat and send the question right away.
  useEffect(() => {
    if (!pingPrompt) return;
    const prompt = takePingPrompt();
    if (!prompt) return;
    onOpen();
    setOpen(true);
    void submit(undefined, prompt);
  });

  function movePing(point: Point, dropped: boolean) {
    const next = pingPosition(point, viewportSize());
    if (followingGuide) setMovedFromGuide(guideAt);
    setPosition(next);
    if (dropped) savePingPosition(next);
  }

  function dismiss() {
    launcher.current?.focus();
    setOpen(false);
    setInput("");
    setFailed(false);
    composing.current = false;
  }

  function activate() {
    if (guideAt) stopGuide();  // opening Ping ends the walk-through so the two never overlap
    if (open) { dismiss(); return; }
    onOpen();
    setOpen(true);
  }

  async function submit(event?: FormEvent, asked?: string) {
    event?.preventDefault();
    const message = (asked ?? input).trim();
    if (!message || waiting || pending.current || composing.current || !isCurrentChatAccount(account)) return;
    pending.current = true;
    atEnd.current = true;
    composer.current?.focus();
    setSending(true);
    setFailed(false);
    if (attempt.current?.message !== message) attempt.current = { message, request_id: crypto.randomUUID() };
    const request = attempt.current;
    const began = performance.now();
    try {
      const id = threadId.current ?? (await create(undefined)).id;
      threadId.current = id;
      if (!isCurrentChatAccount(account)) return;
      const receipt = await postChatMessage(id, request, openPage);
      const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      const remaining = sendNodDuration - (performance.now() - began);
      if (!reducedMotion && remaining > 0) await new Promise((done) => window.setTimeout(done, remaining));
      if (!isCurrentChatAccount(account)) return;
      if (!chat) cacheFirstMessage(cache, account, id, receipt.id, message);
      void cache.invalidateQueries({ queryKey: threadsKey(account) });
      void cache.invalidateQueries({ queryKey: messagesKey(account, id) });
      setChat({ id, turn: receipt.id });
      setInput((current) => current.trim() === message ? "" : current);
      attempt.current = null;
    } catch {
      if (isCurrentChatAccount(account)) setFailed(true);
    } finally {
      pending.current = false;
      setSending(false);
    }
  }

  const areaClass = "ping-launcher-area" + (guideAt ? " ping-guiding" : "");
  return <div className={areaClass} style={{ left: ping.x, top: ping.y }}
    data-follow-guide={followingGuide || undefined}
    data-tooltip-side={ping.y < 42 ? "below" : "above"}
    data-tooltip-align={ping.x < 32 ? "left" : viewport.width - ping.x < pingWidth + 32 ? "right" : undefined}>
    <DurianPrincess launcher={launcher} expanded={open}
      listenDirection={guideGaze ?? (open && input.trim() ? composerGaze[placement.side] : undefined)}
      sending={sending} onActivate={activate} onMove={movePing} />
    {problems.length > 0 && !guideAt ? <span className="ping-badge" data-testid="ping-badge"
      aria-label={t("{count} orders need you", { count: problems.length })}>{problems.length}</span> : null}
    {showPanel && <section id="ping-quick-chat" ref={panel} className="ping-quick-chat" aria-label={t("Chat with Ping")}
      style={{ left: placement.x - ping.x, top: placement.y - ping.y, width: placement.width }} data-side={placement.side}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing && !composing.current) {
          event.stopPropagation();
          dismiss();
        }
      }}>
      {open && <div className="ping-quick-header">
        <h2>{t("Chat with Ping")}</h2>
        {chat && <Link className="ping-history-link" to={threadUrl(chat.id)} onClick={dismiss}>{t("View chat history")}</Link>}
        <button className="icon-button" type="button" onClick={dismiss} aria-label={t("Close composer")}>×</button>
      </div>}
      {open && openOrder && openOrder.id === openOrderId && <p className="ping-open-page small muted" data-testid="ping-open-page">
        {t("Looking at {order}", { order: openOrder.order_number })}{openStage ? ` · ${openStage}` : ""}
      </p>}
      <div ref={log} className="chat-messages ping-quick-log" role="log" aria-label={t("Conversation history")} tabIndex={0}
        onScroll={(event) => {
          const view = event.currentTarget;
          atEnd.current = view.scrollHeight - view.scrollTop - view.clientHeight < 48;
        }}>
        {open && problems.length > 0 && <div className="ping-needs-you" data-testid="ping-needs-you">
          <strong>{t("Needs you")}</strong>
          {problems.slice(0, 3).map((problem) => <NoticeCard key={problem.order_id}
            category={noticeCategory({ kind: problem.code, link: problem.link, severity: "warning" })}
            title={`${t(problem.title)} · ${problem.order_number}`} detail={t(problem.fix)}
            action={<Link className="button button-small" to={problem.link} onClick={dismiss}>{t("Fix it")}</Link>} />)}
          {problems.length > 3 && <span className="small muted">{t("and {count} more", { count: problems.length - 3 })}</span>}
        </div>}
        {open && unread.map((notice) => <NotificationCard key={notice.id} notice={notice} unread
          onOpen={() => { markRead.mutate(notice.id); if (notice.link) dismiss(); }} />)}
        {open && entries.map((entry) => <ConversationEntry key={entry.id} entry={entry} live={liveProgress[entry.id]} onNavigate={dismiss} quick />)}
        {waiting && !readFailed && !replyInLog && <div className="chat-bubble chat-reply"><LiveReply live={live} onNavigate={dismiss} quick /></div>}
        {open && readFailed && <NoticeCard category="Issue" title={t("Could not load Ping’s reply.")}
          action={<button className="button button-small" type="button" onClick={() => void messages.refetch()}>{t("Retry")}</button>} />}
      </div>
      {open && <form className="chat-input ping-quick-input" onSubmit={submit}>
        {failed && <p className="error-text" role="alert">{t("Could not send the message. Try again.")}</p>}
        <textarea ref={composer} aria-label={t("Message")} placeholder={t("Ask Ping anything…")} rows={2} maxLength={8000}
          value={input} onChange={(event) => setInput(event.target.value)}
          onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && !composing.current && event.keyCode !== 229) {
              event.preventDefault();
              void submit();
            }
          }} />
        <button className="button button-primary" type="submit" disabled={!input.trim() || waiting}>
          {t("Send")}
        </button>
      </form>}
    </section>}
    <PingNotifications ping={ping} viewport={viewport} composer={showPanel ? { ...placement, height: composerHeight } : undefined} />
  </div>;
}
