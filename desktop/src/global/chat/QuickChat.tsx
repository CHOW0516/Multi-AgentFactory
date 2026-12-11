import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type RefObject } from "react";
import { Link } from "react-router-dom";
import { useGuide, useGuideEffects, useProblems } from "../guide/guide-store";
import { useText } from "../../i18n/locale";
import { DurianPrincess, sendNodDuration } from "./DurianPrincess";
import { ChatMarkdown } from "./ChatMarkdown";
import { ProposalBundle } from "./ChatPanel";
import { pingPosition, pingWidth, placeComposer, readPingPosition, savePingPosition, viewportSize, type Point } from "./ping-placement";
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
  const pending = useRef(false);
  const composing = useRef(false);
  const threadId = useRef<string | null>(null);
  const attempt = useRef<{ request_id: string; message: string } | null>(null);
  const guideAt = useGuide((state) => state.mascotAt);
  const guideGaze = useGuide((state) => state.gaze);
  const pingPrompt = useGuide((state) => state.pingPrompt);
  const takePingPrompt = useGuide((state) => state.takePingPrompt);
  const stopGuide = useGuide((state) => state.stop);
  const problems = useProblems().data ?? [];
  const effects = useGuideEffects();
  const ping = pingPosition(guideAt ?? position, viewport);
  const placement = placeComposer(ping, viewport, composerHeight);
  const messages = useChatMessages(chat?.id ?? null);
  const liveProgress = useLiveChatProgress(chat?.id ?? null);
  const reply = messages.data?.pages.flatMap((page) => page.entries).find((entry) => entry.id === chat?.turn);
  const live = chat?.turn ? liveProgress[chat.turn] : undefined;
  const waitingForReply = Boolean(chat && (!reply || reply.status === "queued" || reply.status === "running"));
  const waiting = sending || waitingForReply;
  const readFailed = Boolean(chat && waitingForReply && messages.isError);
  const showPanel = open || (waiting && !readFailed);
  const replyProposals = reply
    ? (reply.proposals && reply.proposals.length > 0 ? reply.proposals : reply.proposal ? [reply.proposal] : [])
    : [];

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
      const receipt = await postChatMessage(id, request);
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

  const areaClass = "ping-launcher-area" + (guideAt ? " ping-guiding" : "") + (problems.length && effects && !guideAt ? " ping-alert" : "");
  return <div className={areaClass} style={{ left: ping.x, top: ping.y }}
    data-tooltip-side={ping.y < 42 ? "below" : "above"}
    data-tooltip-align={ping.x < 32 ? "left" : viewport.width - ping.x < pingWidth + 32 ? "right" : undefined}>
    <DurianPrincess launcher={launcher} expanded={open}
      listenDirection={guideGaze ?? (open && input.trim() ? composerGaze[placement.side] : undefined)}
      sending={sending} onActivate={activate} onMove={movePing} />
    {problems.length > 0 && !guideAt ? <span className="ping-badge" data-testid="ping-badge"
      aria-label={t("{count} orders need you", { count: problems.length })}>{problems.length}</span> : null}
    {showPanel && <section id="ping-quick-chat" ref={panel} className="ping-quick-chat" aria-label={t("Chat with Ping")}
      style={{ left: placement.x, top: placement.y, width: placement.width }} data-side={placement.side}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing && !composing.current) {
          event.stopPropagation();
          dismiss();
        }
      }}>
      {open && <div className="ping-quick-header">
        <h2>{t("Chat with Ping")}</h2>
        <button className="icon-button" type="button" onClick={dismiss} aria-label={t("Close composer")}>×</button>
      </div>}
      {open && problems.length > 0 && !chat && !waiting && <div className="ping-needs-you" data-testid="ping-needs-you">
        <strong>{t("Needs you")}</strong>
        <ul>{problems.slice(0, 3).map((problem) => <li key={problem.order_id}>
          <span><b>{problem.order_number}</b> · {t(problem.title)}</span>
          <Link className="button button-primary button-small" to={problem.link} onClick={dismiss}>{t("Fix it")}</Link>
        </li>)}</ul>
        {problems.length > 3 && <span className="small muted">{t("and {count} more", { count: problems.length - 3 })}</span>}
      </div>}
      {waiting && !readFailed && <div className="ping-reply ping-typing" role="status">
        {live && live.steps.length > 0 ? (
          <div className="chat-live-steps" data-testid="quick-chat-live-steps">
            {live.steps.map((step, idx) => (
              <span key={`${step.tool}-${idx}`} className={`chat-step-chip${step.done ? " is-done" : " is-active"}`}>
                {step.done ? "✓" : "⟳"} {t(step.label)}
              </span>
            ))}
          </div>
        ) : (
          <><span>{t("Ping is typing…")}</span><span className="ping-dots" aria-hidden="true"><i /><i /><i /></span></>
        )}
        {live?.streamText ? <ChatMarkdown text={live.streamText} onNavigate={dismiss} /> : null}
      </div>}
      {open && readFailed && <div className="ping-reply" role="alert">
        {t("Could not load Ping’s reply.")} <button className="button" type="button" onClick={() => void messages.refetch()}>{t("Retry")}</button>
      </div>}
      {open && !waiting && reply && <div className="ping-reply" aria-live="polite">
        {reply.answer ? <ChatMarkdown text={reply.answer} onNavigate={dismiss} /> : null}
        {reply.details?.stop === "lookup_limit" && <p className="chat-status-note small muted" role="status">{t("Lookup limit reached")}</p>}
        {reply.status === "failed" && <p>{t("Ping couldn’t answer. Try sending another message.")}</p>}
        {replyProposals.length > 0 && (
          <div className="ping-quick-proposals" data-testid="quick-chat-proposals">
            <ProposalBundle proposals={replyProposals} bundleId={reply.details?.bundle_id} onNavigate={dismiss} />
          </div>
        )}
      </div>}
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
          {t(sending ? "Sending…" : "Send")}
        </button>
      </form>}
      {open && chat && <Link className="ping-history-link" to={threadUrl(chat.id)} onClick={dismiss}>{t("View chat history")}</Link>}
    </section>}
  </div>;
}
