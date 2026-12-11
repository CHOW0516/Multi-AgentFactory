import { useIsMutating, useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { apiFetch } from "../../api/client";
import { useChatPanel } from "../../components/chat-store";
import { formatDate, formatDateTime } from "../../components/format";
import { useText } from "../../i18n/locale";
import { ProposalConflicts } from "../../pages/approvals/ProposalConflicts";
import { oneTapKinds, proposalLabels, proposalStatusLabel, type ActionProposal } from "../../pages/approvals/proposal-types";
import { ProposalChanges, useDecideBundle, useDecideProposal } from "../../pages/approvals/ChatProposals";
import { useAuthStore } from "../../shell/auth-store";
import { ChatMarkdown } from "./ChatMarkdown";
import {
  messagesKey,
  postChatMessage,
  threadsKey,
  useChatAccount,
  useChatMessages,
  useLiveChatProgress,
  type ChatEntry,
  type LiveTurnProgress,
} from "./threads";

function PurchaseOrderUpdate({ entry, onNavigate }: { entry: ChatEntry; onNavigate?: () => void }) {
  const t = useText();
  const po = entry.details;
  if (!po) return null;
  return <article className="chat-order-update">
    <strong>{t(entry.kind === "po_revision" ? "Revision received for PO {po}" : "Purchase order {po} received", {
      po: po.po ?? "",
    })}</strong>
    <p>{po.customer}{po.revision ? ` · ${t("Revision {revision}", { revision: po.revision })}` : ""}
      {po.due_date ? ` · ${t("Due {date}", { date: formatDate(po.due_date) })}` : ""}</p>
    <div className="row">
      {entry.order_id && <Link onClick={onNavigate} to={`/orders/${entry.order_id}`}>{t("View order {order}", { order: po.order ?? "" })}</Link>}
      <time dateTime={entry.created_at}>{formatDateTime(entry.created_at)}</time>
    </div>
  </article>;
}

export function OneTapActions({ proposalId }: { proposalId: string }) {
  const t = useText();
  const decide = useDecideProposal(proposalId);
  return <>
    {decide.isError && <p className="error-text" role="alert">{decide.error.message}</p>}
    <div className="row">
      <button type="button" className="button" disabled={decide.isPending} onClick={() => decide.mutate("reject")}>{t("Reject proposal")}</button>
      <button type="button" className="button button-primary" data-testid="chat-proposal-apply" disabled={decide.isPending}
        onClick={() => decide.mutate("approve")}>{decide.isPending ? t("Saving…") : t("Apply")}</button>
    </div>
  </>;
}

/** Ping's proposal: one-tap kinds get Apply and Reject right here; others open the review page. */
export function ProposalCard({ proposal, onNavigate }: { proposal: ActionProposal; onNavigate?: () => void }) {
  const t = useText();
  return <div className="card compact stack chat-proposal">
    <div className="row">
      <strong>{t(proposalLabels[proposal.kind])} · {proposal.target_label}</strong>
      {proposal.source === "proactive" && <span className="badge">{t("Proactive")}</span>}
      <span className="badge">{t(proposalStatusLabel(proposal))}</span>
    </div>
    <ProposalConflicts proposal={proposal} />
    {(proposal.kind === "add_part" || proposal.kind === "calibrate_routing") && proposal.status === "pending" && (
      <ProposalChanges proposal={proposal} />
    )}
    {proposal.status === "pending" && oneTapKinds.includes(proposal.kind)
      ? <OneTapActions proposalId={proposal.id} />
      : <Link className="button" to={`/approvals?proposal=${proposal.id}`} onClick={onNavigate}>{t("Review proposal")}</Link>}
    {proposal.status === "stale" && proposal.result?.reason && <p className="error-text" role="alert">{proposal.result.reason}</p>}
  </div>;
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

function ConversationTurn({
  entry,
  live,
  onNavigate,
}: {
  entry: ChatEntry;
  live?: LiveTurnProgress;
  onNavigate?: () => void;
}) {
  const t = useText();
  const userId = useAuthStore((state) => state.user?.id);
  const ownMessage = entry.author_id === userId;
  const proposals = entry.proposals && entry.proposals.length > 0
    ? entry.proposals
    : entry.proposal ? [entry.proposal] : [];
  const inFlight = entry.status === "queued" || entry.status === "running";
  const usedTools = Array.from(new Set(entry.details?.tools ?? []));
  return <>
    <article className={`chat-bubble ${ownMessage ? "chat-you" : "chat-teammate"}`}>
      <small>{ownMessage ? t("You") : entry.author} · <time dateTime={entry.created_at}>{formatDateTime(entry.created_at)}</time></small>
      <div>{entry.content}</div>
    </article>
    <article className={`chat-bubble chat-reply${entry.status === "failed" ? " chat-failed" : ""}`}>
      {entry.finished_at && <small><time dateTime={entry.finished_at}>{formatDateTime(entry.finished_at)}</time></small>}
      {inFlight && live && live.steps.length > 0 && (
        <div className="chat-live-steps" role="status" aria-live="polite" data-testid="chat-live-steps">
          {live.steps.map((step, idx) => (
            <span key={`${step.tool}-${idx}`} className={`chat-step-chip${step.done ? " is-done" : " is-active"}`}>
              {step.done ? "✓" : "⟳"} {t(step.label)}
            </span>
          ))}
        </div>
      )}
      {entry.answer ? (
        <ChatMarkdown text={entry.answer} onNavigate={onNavigate} />
      ) : inFlight && live?.streamText ? (
        <ChatMarkdown text={live.streamText} onNavigate={onNavigate} />
      ) : null}
      {!inFlight && usedTools.length > 0 && (
        <details className="chat-tools-disclosure" data-testid="chat-tools-used">
          <summary className="small muted">{t("Checked {count} source(s)", { count: usedTools.length })}</summary>
          <div className="chat-tools">
            {usedTools.map((tool) => <span key={tool} className="badge">{tool.replaceAll("_", " ")}</span>)}
          </div>
        </details>
      )}
      {(entry.details?.links ?? []).filter((link) => link.to.startsWith("/line-simulator?")).map((link) => (
        <p key={link.to}><Link className="button button-small" to={link.to} onClick={onNavigate}>{t(link.label)}</Link>
          <span className="small muted"> {t("Simulated only: not the live schedule.")}</span></p>
      ))}
      {entry.details?.stop === "lookup_limit" && (
        <p className="chat-status-note small muted" role="status">{t("Lookup limit reached")}</p>
      )}
      {inFlight && !live?.streamText && !(live?.steps.length) && <span className="muted">{t("Thinking…")}</span>}
      {entry.status === "failed" && <span role="status">{t("Ping could not answer. Try again.")}</span>}
      <ProposalBundle proposals={proposals} bundleId={entry.details?.bundle_id} onNavigate={onNavigate} />
    </article>
  </>;
}

export function ChatPanel({ threadId, onNavigate }: { threadId: string; onNavigate?: () => void }) {
  const t = useText();
  const account = useChatAccount();
  const cache = useQueryClient();
  const messages = useChatMessages(threadId);
  const liveProgress = useLiveChatProgress(threadId);
  const entries = messages.data?.pages.slice().reverse().flatMap((page) => page.entries) ?? [];
  const [input, setInput] = useState("");
  const [atEnd, setAtEnd] = useState(true);
  const composer = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const olderDistance = useRef<number | null>(null);
  const lastRead = useRef(0);
  const composing = useRef(false);
  const attempt = useRef<{ request_id: string; message: string } | null>(null);
  const sendKey = ["chat", account, "send", threadId];
  const isSending = useIsMutating({ mutationKey: sendKey }) > 0;
  const pendingPrompt = useChatPanel((state) => state.pendingPrompt);
  const send = useMutation({
    mutationKey: sendKey,
    mutationFn: (body: { request_id: string; message: string }) => postChatMessage(threadId, body),
    onSuccess: (_result, body) => {
      if (attempt.current?.request_id === body.request_id) attempt.current = null;
      setInput((value) => value === body.message ? "" : value);
      setAtEnd(true);
      void cache.invalidateQueries({ queryKey: threadsKey(account) });
      void cache.invalidateQueries({ queryKey: messagesKey(account, threadId) });
    },
  });
  const newestPosition = Math.max(0, ...entries.map((entry) => entry.reply_position ?? entry.position));
  const hasQueued = entries.some((entry) => entry.status === "queued" || entry.status === "running");
  const isWorking = isSending || hasQueued;
  const hasError = send.isError || messages.isError;

  useEffect(() => {
    useChatPanel.getState().setWorking(isWorking);
    useChatPanel.getState().setChatError(hasError);
    return () => {
      useChatPanel.getState().setWorking(false);
      useChatPanel.getState().setChatError(false);
    };
  }, [hasError, isWorking]);

  useLayoutEffect(() => {
    const view = log.current;
    if (!view) return;
    if (olderDistance.current !== null) {
      view.scrollTop = view.scrollHeight - olderDistance.current;
      olderDistance.current = null;
    } else if (atEnd) {
      view.scrollTop = view.scrollHeight;
    }
  }, [atEnd, messages.data]);

  useEffect(() => {
    if (!newestPosition || !atEnd) return;
    function markVisible() {
      if (document.visibilityState === "hidden" || lastRead.current >= newestPosition) return;
      lastRead.current = newestPosition;
      void apiFetch(`/chat/threads/${threadId}/read`, { method: "PATCH", body: { position: newestPosition } })
        .then(() => cache.invalidateQueries({ queryKey: threadsKey(account) }))
        .catch(() => { if (lastRead.current === newestPosition) lastRead.current = 0; });
    }
    markVisible();
    document.addEventListener("visibilitychange", markVisible);
    return () => document.removeEventListener("visibilitychange", markVisible);
  }, [account, atEnd, cache, newestPosition, threadId]);

  const { mutate: sendMessage } = send;
  useEffect(() => {
    if (!pendingPrompt || isSending) return;
    const prompt = useChatPanel.getState().consumePrompt();
    if (prompt) sendMessage({ message: prompt, request_id: crypto.randomUUID() });
  }, [isSending, pendingPrompt, sendMessage]);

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
      {messages.isPending && <p className="muted" role="status">{t("Loading conversation…")}</p>}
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
      {messages.isSuccess && !entries.length && <p className="muted">{t("Ask about orders, machine availability, stock, or the schedule.")}</p>}
      {entries.map((entry) => entry.kind === "turn"
        ? <ConversationTurn key={entry.id} entry={entry} live={liveProgress[entry.id]} onNavigate={onNavigate} />
        : <PurchaseOrderUpdate key={entry.id} entry={entry} onNavigate={onNavigate} />)}
    </div>
    <form className="chat-input" onSubmit={submit}>
      {send.isError && <p role="alert" className="error-text">{t("Could not send the message. Try again.")}</p>}
      <textarea ref={composer} aria-label={t("Message")} rows={2} value={input} maxLength={8000}
        placeholder={t("Ask Ping anything…")} onChange={(event) => setInput(event.target.value)}
        onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !composing.current && !event.nativeEvent.isComposing && event.keyCode !== 229) {
            event.preventDefault();
            submit();
          }
        }} />
      <button type="submit" className="button button-primary" disabled={!input.trim() || isSending || messages.isError}>{t("Send")}</button>
    </form>
  </div>;
}
