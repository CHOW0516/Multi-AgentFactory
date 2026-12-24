import { Icon } from "../../shell/icons";
import { useIsMutating, useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { apiFetch } from "../../api/client";
import { useChatPanel } from "../../components/chat-store";
import { formatDate, formatDateTime, formatNumber, timeSince } from "../../components/format";
import { useLocale, useText } from "../../i18n/locale";
import { ProposalConflicts } from "../../pages/approvals/ProposalConflicts";
import { oneTapKinds, proposalLabels, proposalStatusLabel, type ActionProposal } from "../../pages/approvals/proposal-types";
import { ProposalChanges, useDecideBundle, useDecideProposal } from "../../pages/approvals/ChatProposals";
import { useAuthStore } from "../../shell/auth-store";
import { NoticeCard } from "../notifications/NoticeCard";
import { ChatMarkdown } from "./ChatMarkdown";
import { OrderNotice, WorkflowUpdate } from "./POChatActivity";
import {
  messagesKey,
  cacheFirstMessage,
  isCurrentChatAccount,
  postChatMessage,
  threadsKey,
  useChatAccount,
  useChatMessages,
  useLiveChatProgress,
  type ChatEntry,
  type LiveTurnProgress,
  type POChatNotice,
  type POChatUpdate,
} from "./threads";
import { useOpenPage } from "./open-page";

const MAX_MESSAGE = 8000;
const COUNT_FROM = 7500;
const DAY_MS = 24 * 60 * 60 * 1000;

function PurchaseOrderUpdate({ entry, onNavigate, compact }: {
  entry: ChatEntry; onNavigate?: () => void; compact?: boolean;
}) {
  const t = useText();
  const timezone = useLocale((state) => state.timezone);
  const timestamp = <time className="small muted" dateTime={entry.created_at}>{formatDateTime(entry.created_at, timezone)}</time>;
  if (compact) return <WorkflowUpdate update={entry} orderId={entry.order_id} onNavigate={onNavigate} />;
  if (entry.kind === "dfm_completed" || entry.kind === "materials_ready") {
    return <NoticeCard category="Update" title={t(entry.kind === "dfm_completed" ? "DFM completed" : "Materials ready")}>
      {timestamp}
    </NoticeCard>;
  }
  const po = entry.details;
  if (!po) return null;
  const detail = [po.customer, po.revision && t("Revision {revision}", { revision: po.revision }),
    po.due_date && t("Due {date}", { date: formatDate(po.due_date) })].filter(Boolean).join(" · ");
  return <NoticeCard category="Update" title={t(entry.kind === "po_revision" ? "Revision received for PO {po}" : "Purchase order {po} received", {
    po: po.po ?? "",
  })} detail={detail}
    action={entry.order_id && <Link className="button button-small" onClick={onNavigate} to={`/orders/${entry.order_id}`}>{t("View order {order}", { order: po.order ?? "" })}</Link>}>
    {timestamp}
  </NoticeCard>;
}

export function OneTapActions({ proposalId, applyLabel = "Apply" }: { proposalId: string; applyLabel?: string }) {
  const t = useText();
  const decide = useDecideProposal(proposalId);
  return <>
    {decide.isError && <p className="error-text" role="alert">{decide.error.message}</p>}
    <div className="row">
      <button type="button" className="button" disabled={decide.isPending} onClick={() => decide.mutate("reject")}>{t("Reject proposal")}</button>
      <button type="button" className="button button-primary" data-testid="chat-proposal-apply" disabled={decide.isPending}
        onClick={() => decide.mutate("approve")}>{decide.isPending ? t("Saving…") : t(applyLabel)}</button>
    </div>
  </>;
}

/** Ping's proposal: one-tap kinds get Apply and Reject right here; others open the review page. */
export function ProposalCard({ proposal, onNavigate }: { proposal: ActionProposal; onNavigate?: () => void }) {
  const t = useText();
  return <NoticeCard category={proposal.status === "pending" ? "Approval" : proposal.status === "stale" ? "Issue" : "Update"}
    title={`${t(proposalLabels[proposal.kind])} · ${proposal.target_label}`}
    detail={proposal.status === "pending" ? undefined : t(proposalStatusLabel(proposal))}
    action={proposal.status === "pending" && oneTapKinds.includes(proposal.kind)
      ? <OneTapActions proposalId={proposal.id} applyLabel={proposal.kind === "send_reply" ? "Send by Gmail" : "Apply"} />
      : <Link className="button button-small" to={`/approvals?proposal=${proposal.id}`} onClick={onNavigate}>{t("Review proposal")}</Link>}>
    {proposal.source === "proactive" && <span className="badge">{t("Proactive")}</span>}
    {proposal.status === "pending" && Date.now() - Date.parse(proposal.created_at) > DAY_MS &&
      <p className="small muted">{t("Prepared {time} ago", { time: timeSince(proposal.created_at) })}</p>}
    <ProposalConflicts proposal={proposal} />
    {/* Whatever can be applied from here (Apply, or Approve all on a bundle) shows what it really does: Ping's text may be wrong. */}
    {proposal.status === "pending" && (oneTapKinds.includes(proposal.kind) || proposal.bundle_id) && (
      <ProposalChanges proposal={proposal} />
    )}
    {proposal.kind === "reuse_design" && proposal.status === "applied" &&
      <p>{t("DFM approved. The material check has been requested.")}</p>}
    {proposal.kind === "send_reply" && proposal.status === "applied" &&
      <p>{t("Sent to the customer by Gmail. The order is marked as replied.")}</p>}
    {proposal.kind === "send_reply" && proposal.status === "pending" && proposal.result?.error &&
      <p className="error-text" role="alert">{proposal.result.error}</p>}
    {proposal.status === "stale" && proposal.result?.reason && <p className="error-text" role="alert">{proposal.result.reason}</p>}
  </NoticeCard>;
}

export const ChatProposalCard = ProposalCard;

export function ProposalBundle({
  proposals,
  bundleId,
  onNavigate,
}: {
  proposals: ActionProposal[];
  bundleId?: string | null;
  onNavigate?: () => void;
}) {
  const t = useText();
  const pendingCount = proposals.filter((item) => item.status === "pending").length;
  const effectiveBundleId = bundleId ?? proposals.find((item) => item.bundle_id)?.bundle_id ?? null;
  const decideBundle = useDecideBundle(effectiveBundleId ?? "");
  if (proposals.length === 0) return null;
  if (proposals.length === 1) return <ProposalCard proposal={proposals[0]} onNavigate={onNavigate} />;
  return <div className="chat-bundle stack" data-testid="chat-proposal-bundle">
    <div className="row chat-bundle-head">
      <strong>{t("Action plan ({count} proposals)", { count: proposals.length })}</strong>
      {effectiveBundleId && pendingCount > 1 && (
        <div className="row">
          <button type="button" className="button button-small" disabled={decideBundle.isPending}
            onClick={() => decideBundle.mutate("reject")}>{t("Reject all")}</button>
          <button type="button" className="button button-primary button-small" data-testid="chat-bundle-approve-all"
            disabled={decideBundle.isPending} onClick={() => decideBundle.mutate("approve")}>
            {decideBundle.isPending ? t("Applying…") : t("Approve all")}
          </button>
        </div>
      )}
    </div>
    {decideBundle.isError && <p className="error-text" role="alert">{decideBundle.error.message}</p>}
    {proposals.map((item) => <ProposalCard key={item.id} proposal={item} onNavigate={onNavigate} />)}
  </div>;
}

export function LiveReply({ live, onNavigate, quick }: {
  live?: LiveTurnProgress;
  onNavigate?: () => void;
  quick?: boolean;
}) {
  const t = useText();
  return <>
    {live?.steps.length ? <div className="chat-live-steps" role="status" aria-live="polite"
      data-testid={quick ? "quick-chat-live-steps" : "chat-live-steps"}>
      {live.steps.map((step, index) => (
        <span key={`${step.tool}-${index}`} className={`chat-step-chip${step.done ? " is-done" : " is-active"}`}>
          <Icon name={step.done ? "check" : "refresh"} size={13} /> {t(step.label)}
        </span>
      ))}
    </div> : !live?.streamText && <TypingIndicator />}
    {live?.streamText && <ChatMarkdown text={live.streamText} onNavigate={onNavigate} />}
  </>;
}

export function ConversationEntry({ entry, live, onNavigate, quick, compactUpdates, part, onRetry, retryDisabled }: {
  entry: ChatEntry; live?: LiveTurnProgress; onNavigate?: () => void; quick?: boolean; compactUpdates?: boolean;
  part?: "question" | "reply"; onRetry?: () => void; retryDisabled?: boolean;
}) {
  const t = useText();
  const userId = useAuthStore((state) => state.user?.id);
  const ownMessage = entry.author_id === userId;
  if (entry.kind !== "turn") return <PurchaseOrderUpdate entry={entry} compact={compactUpdates} onNavigate={onNavigate} />;
  const proposals = entry.proposals?.length ? entry.proposals : entry.proposal ? [entry.proposal] : [];
  const inFlight = entry.status === "queued" || entry.status === "running";
  const usedTools = [...new Set(entry.details?.tools ?? [])];
  const links = entry.details?.links?.filter((link) => link.to.startsWith("/line-simulator?")) ?? [];
  const showReply = entry.answer || links.length > 0 || entry.details?.stop === "lookup_limit" || inFlight;
  return <>
    {part !== "reply" && <article className={`chat-bubble ${ownMessage ? "chat-you" : "chat-teammate"}`} aria-label={ownMessage ? t("You") : undefined}>
      {!ownMessage && entry.author && <small>{entry.author}</small>}
      <div>{entry.content}</div>
    </article>}
    {part !== "question" && showReply && <article className="chat-bubble chat-reply" aria-label="Ping">
      {entry.answer && <ChatMarkdown text={entry.answer} onNavigate={onNavigate} />}
      {inFlight && !entry.answer && <LiveReply live={live} onNavigate={onNavigate} quick={quick} />}
      {!inFlight && usedTools.length > 0 && <details className="chat-tools-disclosure" data-testid="chat-tools-used">
        <summary className="small muted">{t("Checked {count} source(s)", { count: usedTools.length })}</summary>
        <div className="chat-tools">
          {usedTools.map((tool) => <span key={tool} className="badge">{tool.replaceAll("_", " ")}</span>)}
        </div>
      </details>}
      {links.map((link) => (
        <p key={link.to}><Link className="button button-small" to={link.to} onClick={onNavigate}>{t(link.label)}</Link>
          <span className="small muted"> {t("Simulated only: not the live schedule.")}</span></p>
      ))}
      {entry.details?.stop === "lookup_limit" && (
        <p className="chat-status-note small muted" role="status">{t("Lookup limit reached")}</p>
      )}
    </article>}
    {part !== "question" && entry.status === "failed" && <NoticeCard category="Issue" title={t("Ping could not answer. Try again.")} />}
    {part !== "question" && onRetry && <p><button type="button" className="button button-small" disabled={retryDisabled}
      onClick={onRetry}>{t("Try again")}</button></p>}
    {part !== "question" && proposals.length > 0 && <div data-testid={quick ? "quick-chat-proposals" : undefined}>
      <ProposalBundle proposals={proposals} bundleId={entry.details?.bundle_id} onNavigate={onNavigate} />
    </div>}
  </>;
}

export function TypingIndicator() {
  const t = useText();
  return <div className="ping-typing" role="status">
    <span>{t("Ping is typing…")}</span><span className="ping-dots" aria-hidden="true"><i /><i /><i /></span>
  </div>;
}

type TimelineItem = { key: string; time: string } & (
  { notice: POChatNotice } | { update: POChatUpdate } | { entry: ChatEntry; part?: "question" | "reply" }
);

function chatTimeline(entries: ChatEntry[], notices: POChatNotice[], updates: POChatUpdate[],
  replaces: Set<ChatEntry["kind"]>): TimelineItem[] {
  const items: TimelineItem[] = notices.filter((notice) => !notice.duplicate)
    .map((notice) => ({ key: notice.id, time: notice.created_at, notice }));
  items.push(...updates.map((update) => ({ key: `${update.kind}-${update.id}`, time: update.created_at, update })));
  for (const entry of entries) {
    if (replaces.has(entry.kind)) continue;
    if (entry.kind === "turn") {
      items.push({ key: entry.id, time: entry.created_at, entry, part: "question" });
      items.push({ key: `reply-${entry.id}`, time: entry.finished_at ?? entry.created_at, entry, part: "reply" });
    } else {
      items.push({ key: entry.id, time: entry.created_at, entry });
    }
  }
  return items.sort((first, second) => Date.parse(first.time) - Date.parse(second.time));
}

export function ChatPanel({ threadId, onNavigate, standalone = false, compactUpdates, includeNotices = false, orderId, quick,
  readOnly = false, prompt, targetMessage, targetNavigation }: {
  threadId: string | null;
  quick?: {
    getThread: () => Promise<string>;
    onThreadOpened: () => void;
    onDraftChange: (typing: boolean) => void;
    onSend: () => void;
  };
  onNavigate?: () => void;
  standalone?: boolean;
  compactUpdates?: boolean;
  includeNotices?: boolean;
  orderId?: string | null;
  readOnly?: boolean;
  prompt?: { message: string; request_id: string };
  targetMessage?: string;
  targetNavigation?: string;
}) {
  const t = useText();
  const account = useChatAccount();
  const cache = useQueryClient();
  const messages = useChatMessages(threadId, includeNotices);
  const liveProgress = useLiveChatProgress(threadId);
  const entries = useMemo(() => messages.data?.pages.slice().reverse().flatMap((page) => page.entries) ?? [], [messages.data]);
  const orderNotices = messages.data?.pages[0]?.notices;
  const updates = messages.data?.pages[0]?.updates ?? [];
  const oldest = messages.hasNextPage && entries.length ? Date.parse(entries[0].created_at) : -Infinity;
  const visibleNotices = useMemo(() => {
    return (orderNotices ?? []).filter((notice) => Date.parse(notice.created_at) >= oldest);
  }, [oldest, orderNotices]);
  const unreadNoticeIds = useMemo(() => visibleNotices.filter((notice) => !notice.read_at).map((notice) => notice.id), [visibleNotices]);
  const replacements = new Set([...(orderNotices ?? []), ...updates].flatMap((item) => item.replaces));
  const timeline: TimelineItem[] = includeNotices ? chatTimeline(entries, visibleNotices,
    updates.filter((update) => Date.parse(update.created_at) >= oldest), replacements)
    : entries.map((entry) => ({ key: entry.id, time: entry.created_at, entry }));
  const [input, setInput] = useState("");
  const [atEnd, setAtEnd] = useState(!targetMessage);
  const composer = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const olderDistance = useRef<number | null>(null);
  const linkedMessage = useRef<HTMLDivElement>(null);
  const jumpedTo = useRef<string>();
  const lastRead = useRef(0);
  const markedNotices = useRef(new Set<string>());
  const composing = useRef(false);
  const attempt = useRef<{ request_id: string; message: string } | null>(null);
  const submittedPrompt = useRef<string | null>(null);
  const retried = useRef<{ entry: string; request_id: string } | null>(null);
  const sendKey = ["chat", account, "send", threadId];
  const isSending = useIsMutating({ mutationKey: sendKey }) > 0;
  const pendingPrompt = useChatPanel((state) => standalone ? null : state.pendingPrompt);
  const openPage = useOpenPage();
  const send = useMutation({
    mutationKey: sendKey,
    // The Agent Chat page itself says nothing useful; the top-bar window sends the page behind it.
    mutationFn: async (body: { request_id: string; message: string }) => {
      quick?.onSend();
      const id = threadId ?? await quick?.getThread();
      if (!id || !isCurrentChatAccount(account)) throw new Error("Chat is unavailable");
      const receipt = await postChatMessage(id, body, !standalone || quick ? openPage : null);
      return { id, receipt };
    },
    onSuccess: ({ id, receipt }, body) => {
      if (!isCurrentChatAccount(account)) return;
      if (!threadId && quick) {
        cacheFirstMessage(cache, account, id, receipt.id, body.message);
        quick.onThreadOpened();
      }
      if (attempt.current?.request_id === body.request_id) attempt.current = null;
      setInput((value) => value === body.message ? "" : value);
      setAtEnd(true);
      void cache.invalidateQueries({ queryKey: threadsKey(account) });
      void cache.invalidateQueries({ queryKey: messagesKey(account, id) });
    },
  });
  const newestPosition = Math.max(0, ...entries.map((entry) => entry.reply_position ?? entry.position));
  const hasQueued = entries.some((entry) => entry.status === "queued" || entry.status === "running");
  const isWorking = isSending || hasQueued;
  const lastTurn = entries.filter((entry) => entry.kind === "turn").at(-1);
  const userId = useAuthStore((state) => state.user?.id);
  const canRetry = !readOnly && lastTurn?.author_id === userId
    && (lastTurn?.details?.stop === "unavailable" || lastTurn?.details?.stop === "error");
  const hasError = send.isError || messages.isError;
  const targetFound = Boolean(targetMessage && timeline.some((item) => item.key === targetMessage));
  const jump = targetMessage ? `${targetNavigation}:${targetMessage}` : undefined;
  const { fetchNextPage, hasNextPage, isFetching, isError } = messages;

  useEffect(() => {
    if (standalone) return;
    useChatPanel.getState().setWorking(isWorking);
    useChatPanel.getState().setChatError(hasError);
    return () => {
      useChatPanel.getState().setWorking(false);
      useChatPanel.getState().setChatError(false);
    };
  }, [hasError, isWorking, standalone]);

  useLayoutEffect(() => {
    const view = log.current;
    if (!view) return;
    if (olderDistance.current !== null) {
      view.scrollTop = view.scrollHeight - olderDistance.current;
      olderDistance.current = null;
    } else if (atEnd && (!jump || jumpedTo.current === jump)) {
      view.scrollTop = view.scrollHeight;
    }
  }, [atEnd, jump, liveProgress, messages.data]);

  useEffect(() => {
    if (jump && !targetFound && hasNextPage && !isFetching && !isError) void fetchNextPage();
  }, [fetchNextPage, hasNextPage, isError, isFetching, jump, targetFound]);

  useLayoutEffect(() => {
    if (!jump || !targetFound || jumpedTo.current === jump || !linkedMessage.current || !log.current) return;
    jumpedTo.current = jump;
    const element = linkedMessage.current;
    const view = log.current;
    view.scrollTop += element.getBoundingClientRect().top - view.getBoundingClientRect().top - 12;
    setAtEnd(view.scrollHeight - view.scrollTop - view.clientHeight < 48);
  }, [jump, targetFound]);

  useEffect(() => {
    if (!atEnd || threadId === null) return;
    function markVisible() {
      if (document.visibilityState === "hidden") return;
      const ids = unreadNoticeIds.filter((id) => !markedNotices.current.has(id));
      if (!ids.length && lastRead.current >= newestPosition) return;
      lastRead.current = newestPosition;
      ids.forEach((id) => markedNotices.current.add(id));
      void apiFetch(`/chat/threads/${threadId}/read`, { method: "PATCH", body: {
        position: newestPosition, ...(ids.length ? { notification_ids: ids } : {}),
      } }).then(() => {
        void cache.invalidateQueries({ queryKey: threadsKey(account) });
        if (ids.length) void cache.invalidateQueries({ queryKey: ["notifications"] });
      }).catch(() => {
        ids.forEach((id) => markedNotices.current.delete(id));
        if (lastRead.current === newestPosition) lastRead.current = 0;
      });
    }
    markVisible();
    document.addEventListener("visibilitychange", markVisible);
    return () => document.removeEventListener("visibilitychange", markVisible);
  }, [account, atEnd, cache, newestPosition, threadId, unreadNoticeIds]);

  const { mutate: sendMessage } = send;
  useEffect(() => {
    if (readOnly || !prompt || isSending || submittedPrompt.current === prompt.request_id) return;
    submittedPrompt.current = prompt.request_id;
    sendMessage({ message: prompt.message, request_id: prompt.request_id });
  }, [isSending, prompt, readOnly, sendMessage]);

  useEffect(() => {
    if (!pendingPrompt || isSending) return;
    const prompt = useChatPanel.getState().consumePrompt();
    if (prompt) sendMessage({ message: prompt, request_id: crypto.randomUUID() });
  }, [isSending, pendingPrompt, sendMessage]);

  /** One request ID for each failed answer, so a double click asks only once. */
  function retry(entry: ChatEntry) {
    if (!entry.content || isWorking) return;
    if (retried.current?.entry !== entry.id) retried.current = { entry: entry.id, request_id: crypto.randomUUID() };
    send.mutate({ message: entry.content, request_id: retried.current.request_id });
  }

  function submit(event?: FormEvent) {
    event?.preventDefault();
    if (!input.trim() || isSending || composing.current) return;
    if (attempt.current?.message !== input) {
      attempt.current = { message: input, request_id: crypto.randomUUID() };
    }
    send.mutate(attempt.current);
    composer.current?.focus();
  }

  return <div className="chat-conversation">
    <div ref={log} className="chat-messages" role="log" aria-label={t("Conversation history")} tabIndex={0}
      onScroll={(event) => {
        const view = event.currentTarget;
        setAtEnd(view.scrollHeight - view.scrollTop - view.clientHeight < 48);
      }}>
      {threadId && messages.isPending && <p className="muted" role="status">{t("Loading conversation…")}</p>}
      {messages.isError && <div className="stack"><p role="alert">{t("Could not load the conversation.")}</p>
        <button type="button" className="button" onClick={() => void messages.refetch()}>{t("Retry")}</button></div>}
      {messages.hasNextPage && <button className="button chat-older" type="button" disabled={messages.isFetchingNextPage}
        onClick={() => {
          if (log.current) olderDistance.current = log.current.scrollHeight - log.current.scrollTop;
          void messages.fetchNextPage();
        }}>{t("Load older messages")}</button>}
      {entries.some((entry) => entry.details?.summarised) && (
        <p className="chat-status-note chat-summary-note small muted" role="status">{t("Earlier conversation summarised")}</p>
      )}
      {(threadId === null || messages.isSuccess) && !timeline.length && <p className="muted">{t("Ask about orders, machine availability, stock, or the schedule.")}</p>}
      {jump && messages.isSuccess && !hasNextPage && !targetFound && <p className="muted" role="status">{t("Linked message not found.")}</p>}
      {timeline.map((item) => {
        const message = "notice" in item ? <OrderNotice key={item.key} notice={item.notice} orderId={orderId} onNavigate={onNavigate} />
          : "update" in item ? <WorkflowUpdate key={item.key} update={item.update} orderId={orderId} onNavigate={onNavigate} />
          : <ConversationEntry key={item.key} entry={item.entry} part={item.part} live={liveProgress[item.entry.id]}
              compactUpdates={compactUpdates} onNavigate={onNavigate} quick={Boolean(quick)}
              onRetry={canRetry && item.entry.id === lastTurn?.id ? () => retry(item.entry) : undefined} retryDisabled={isWorking} />;
        return item.key === targetMessage
          ? <div key={item.key} className="agent-chat-linked-message" ref={linkedMessage}>{message}</div>
          : message;
      })}
      {isSending && !hasQueued && <div className="chat-bubble chat-reply"><TypingIndicator /></div>}
    </div>
    {!readOnly && <form className="chat-input" onSubmit={submit}>
      {send.isError && <p role="alert" className="error-text">{t("Could not send the message. Try again.")}</p>}
      <textarea ref={composer} data-guide="field:chat-message" aria-label={t("Message")} rows={2} value={input} maxLength={MAX_MESSAGE} autoFocus={Boolean(quick)}
        placeholder={t("Ask Ping anything…")} onChange={(event) => {
          setInput(event.target.value);
          quick?.onDraftChange(Boolean(event.target.value.trim()));
        }}
        onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !composing.current && !event.nativeEvent.isComposing && event.keyCode !== 229) {
            event.preventDefault();
            submit();
          }
        }} />
      <button type="submit" className="button button-primary" data-guide="chat-send" disabled={!input.trim() || isSending || messages.isError}>{t("Send")}</button>
      {input.length >= COUNT_FROM && <p className="small muted chat-count">{t("{count} of {max} characters", {
        count: formatNumber(input.length, 0), max: formatNumber(MAX_MESSAGE, 0),
      })}</p>}
    </form>}
  </div>;
}
