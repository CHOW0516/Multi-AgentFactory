import { useEffect, useRef, useState } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { ApiError, apiFetch } from "../../api/client";
import { PageHeader } from "../../components/PageHeader";
import { formatDateTime } from "../../components/format";
import { Select } from "../../components/Select";
import { useCan } from "../../components/roles";
import { ChatPanel } from "../../global/chat/ChatPanel";
import { isCurrentChatAccount, useChatAccount, useCreateThread, useThreads } from "../../global/chat/threads";
import { useLocale, useText } from "../../i18n/locale";
import { AgentChatNotifications, type NoticeChat } from "./AgentChatNotifications";
import "./agent-chat.css";

const chatTabs = [{ kind: "po", label: "PO chats" }, { kind: "private", label: "My chats" }] as const;

export function AgentChatPage() {
  const t = useText();
  const timezone = useLocale((state) => state.timezone);
  const canViewEmail = useCan("email.view");
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const account = useChatAccount();
  const orderId = params.get("order");
  const requestedThread = params.get("thread");
  const requestedMessage = params.get("message");
  const emailLink = params.get("action") === "summarize-emails";
  const threads = useThreads();
  const inbox = threads.data ?? [];
  const requested = inbox.find((thread) => thread.id === requestedThread);
  const tab = requested?.kind ?? (params.get("tab") === "po" ? "po" : "private");
  const history = inbox.filter((thread) => thread.kind === tab).sort((first, second) =>
    Date.parse(second.last_message_at ?? second.updated_at) - Date.parse(first.last_message_at ?? first.updated_at));
  const selected = requestedThread ? requested : history[0];
  const [prompt, setPrompt] = useState<{ threadId: string; message: string; request_id: string }>();
  const openedOrder = useRef<string | null>(null);
  const handledEmailLink = useRef(false);
  const pendingJump = useRef<AbortController>();
  const conversation = useRef<HTMLElement>(null);

  useEffect(() => () => pendingJump.current?.abort(), []);

  function select(threadId: string, replace = false, messageId?: string | null) {
    pendingJump.current?.abort();
    setPrompt(undefined);
    setParams(messageId ? { thread: threadId, message: messageId } : { thread: threadId }, { replace });
  }

  function selectTab(kind: "po" | "private") {
    pendingJump.current?.abort();
    setPrompt(undefined);
    setParams({ tab: kind });
  }

  async function openNoticeChat(chat: NoticeChat) {
    pendingJump.current?.abort();
    const request = new AbortController();
    pendingJump.current = request;
    let threadId = chat.threadId;
    let messageId = chat.messageId;
    try {
      let known = inbox;
      if (threadId && !known.some((thread) => thread.id === threadId)) {
        const refreshed = await threads.refetch({ throwOnError: true });
        known = refreshed.data ?? [];
        if (!known.some((thread) => thread.id === threadId)) threadId = null;
      }
      if (!threadId && (chat.orderId || chat.proposalId)) {
        const query = new URLSearchParams();
        if (chat.orderId) query.set("order_id", chat.orderId);
        if (chat.proposalId) query.set("proposal_id", chat.proposalId);
        const match = await apiFetch<{ thread_id: string; message_id?: string | null } | null>(
          `/chat/threads/related?${query}`, { signal: request.signal });
        threadId = match?.thread_id;
        messageId = match?.message_id ?? (!chat.threadId ? chat.messageId : null);
        if (threadId && !known.some((thread) => thread.id === threadId)) {
          const refreshed = await threads.refetch({ throwOnError: true });
          known = refreshed.data ?? [];
        }
      }
      if (request.signal.aborted || !isCurrentChatAccount(account)) return "cancelled" as const;
      if (!threadId || !known.some((thread) => thread.id === threadId)) return "missing" as const;
      select(threadId, false, messageId);
      conversation.current?.scrollIntoView?.({ block: "nearest" });
      return "opened" as const;
    } catch (error) {
      if (request.signal.aborted) return "cancelled" as const;
      if (error instanceof ApiError && (error.status === 404 || error.status === 422)) return "missing" as const;
      return "error" as const;
    }
  }

  function summarize(threadId: string) {
    setPrompt({ threadId, message: t("Summarize my recent important emails"), request_id: crypto.randomUUID() });
  }

  const creation = useCreateThread((thread, order) => {
    select(thread.id, Boolean(order) || emailLink);
    if (emailLink && canViewEmail && !order) summarize(thread.id);
  });
  const { mutate: create } = creation;

  useEffect(() => {
    if (orderId && openedOrder.current !== orderId) {
      openedOrder.current = orderId;
      create(orderId);
    }
    if (!orderId) openedOrder.current = null;
  }, [create, orderId]);

  useEffect(() => {
    if (!emailLink) {
      handledEmailLink.current = false;
      return;
    }
    if (!canViewEmail || orderId || !threads.isSuccess || handledEmailLink.current) return;
    handledEmailLink.current = true;
    if (selected) {
      setPrompt({ threadId: selected.id, message: t("Summarize my recent important emails"), request_id: crypto.randomUUID() });
      setParams({ thread: selected.id }, { replace: true });
    } else {
      create(undefined);
    }
  }, [canViewEmail, create, emailLink, orderId, selected, setParams, t, threads.isSuccess]);

  return <div className="agent-chat-page">
    <PageHeader title="Agent Chat" />
    <div className="agent-chat-layout">
      <section ref={conversation} className="agent-chat-conversation" aria-label={t("Conversation")}>
        <header className="agent-chat-section-head">
          <div className="agent-chat-tabs" role="tablist" aria-label={t("Conversation")}
            onKeyDown={(event) => {
              const next = event.key === "Home" ? "po" : event.key === "End" ? "private"
                : event.key === "ArrowLeft" || event.key === "ArrowRight" ? (tab === "po" ? "private" : "po") : null;
              if (!next || orderId) return;
              event.preventDefault();
              selectTab(next);
              document.getElementById(`agent-chat-tab-${next}`)?.focus();
            }}>
            {chatTabs.map(({ kind, label }) => <button id={`agent-chat-tab-${kind}`} key={kind} type="button" role="tab" className="agent-chat-tab"
              aria-selected={tab === kind} aria-controls="agent-chat-tab-panel" tabIndex={tab === kind ? 0 : -1}
              disabled={Boolean(orderId)} onClick={() => selectTab(kind)}>{t(label)}</button>)}
          </div>
          <div className="agent-chat-thread-controls">
            <div className="agent-chat-thread-picker">
              <Select aria-label={t("Conversation")} value={selected?.id ?? ""} disabled={Boolean(orderId) || !history.length}
                onChange={(event) => select(event.target.value)}>
                {!selected && <option value="">{t("Choose a conversation")}</option>}
                {history.map((thread) => <option key={thread.id} value={thread.id}
                  data-detail={thread.last_message_at ? formatDateTime(thread.last_message_at, timezone) : undefined}>
                  {thread.title ?? t("New chat")}
                </option>)}
              </Select>
              {selected?.last_message_at && <time className="agent-chat-thread-time muted" dateTime={selected.last_message_at}>
                {formatDateTime(selected.last_message_at, timezone)}
              </time>}
            </div>
            {canViewEmail && selected && !orderId && <button type="button" className="button button-small"
              onClick={() => summarize(selected.id)}>{t("Email summary")}</button>}
            <button type="button" className="button button-small" disabled={creation.isPending}
              onClick={() => { selectTab("private"); create(undefined); }}>{t("New chat")}</button>
          </div>
        </header>
        {creation.isError && <div className="agent-chat-state" role="alert">{t("Could not open the conversation.")}
          {orderId && <button type="button" className="button button-small" onClick={() => create(orderId)}>{t("Retry")}</button>}
        </div>}
        {threads.isError && <div className="agent-chat-state" role="alert">{t("Could not load conversations.")}
          <button type="button" className="button button-small" onClick={() => void threads.refetch()}>{t("Retry")}</button>
        </div>}
        <div className="agent-chat-tab-panel" id="agent-chat-tab-panel" role="tabpanel" aria-labelledby={`agent-chat-tab-${tab}`}>
          {(orderId && !creation.isError) || threads.isPending
            ? <p className="agent-chat-state muted" role="status">{t("Opening conversation…")}</p>
            : !orderId && selected
              ? <ChatPanel key={selected.id} threadId={selected.id} standalone prompt={prompt?.threadId === selected.id ? prompt : undefined}
                targetMessage={requestedMessage ?? undefined} targetNavigation={location.key} />
              : !orderId && !threads.isError && !creation.isError
                ? <p className="agent-chat-state muted">{t(requestedThread ? "Conversation not found" : tab === "po" ? "No PO chats yet." : "Start a new chat.")}</p>
                : null}
        </div>
      </section>
      <AgentChatNotifications openChat={openNoticeChat} />
    </div>
  </div>;
}
