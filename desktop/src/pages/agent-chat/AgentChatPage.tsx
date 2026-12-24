import { Icon } from "../../shell/icons";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "../../api/client";
import { ConfirmDialog } from "../../components/Dialog";
import { useChatPanel } from "../../components/chat-store";
import { forgetThread, isCurrentChatAccount, threadsKey, useChatAccount } from "../../global/chat/threads";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { PageHeader } from "../../components/PageHeader";
import { formatDateTime } from "../../components/format";
import { useCan } from "../../components/roles";
import { ChatPanel } from "../../global/chat/ChatPanel";
import { useCreateThread, usePOChatNoticeUpdates, useThreads, type ChatThread } from "../../global/chat/threads";
import { useLocale, useText } from "../../i18n/locale";
import "./agent-chat.css";

const chatTabs = [{ kind: "po", label: "PO chats" }, { kind: "private", label: "My chats" }] as const;

export function AgentChatPage() {
  const t = useText();
  const timezone = useLocale((state) => state.timezone);
  const canViewEmail = useCan("email.view");
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const orderId = params.get("order");
  const requestedThread = params.get("thread");
  const requestedMessage = params.get("message");
  const emailLink = params.get("action") === "summarize-emails";
  const [unreadOnly, setUnreadOnly] = useState(false);
  const threads = useThreads(true);
  const inbox = threads.data ?? [];
  const requested = inbox.find((thread) => thread.id === requestedThread);
  const tab = requested?.kind ?? (params.get("tab") === "po" ? "po" : "private");
  const tabHistory = inbox.filter((thread) => thread.kind === tab).sort((first, second) =>
    Date.parse(second.last_message_at ?? second.updated_at) - Date.parse(first.last_message_at ?? first.updated_at));
  const history = unreadOnly ? tabHistory.filter((thread) => thread.unread) : tabHistory;
  const selected = requested;
  usePOChatNoticeUpdates();
  const caughtUp = unreadOnly && threads.isSuccess && history.length === 0;
  const conversationOpen = Boolean(requestedThread || orderId || (emailLink && canViewEmail));
  const [prompt, setPrompt] = useState<{ threadId: string; message: string; request_id: string }>();
  const openedOrder = useRef<string | null>(null);
  const handledEmailLink = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const tabs = useRef<HTMLDivElement>(null);
  const focusNext = useRef<"list" | "conversation">();

  function select(threadId: string, replace = false) {
    focusNext.current = "conversation";
    setPrompt(undefined);
    setParams({ thread: threadId }, { replace });
  }

  function selectTab(kind: "po" | "private") {
    setPrompt(undefined);
    setParams({ tab: kind });
  }

  const account = useChatAccount();
  const cache = useQueryClient();
  const [target, setTarget] = useState<ChatThread | "all" | null>(null);
  const deletion = useMutation({
    mutationFn: (item: ChatThread | "all") => apiFetch(
      item === "all" ? "/chat/threads?confirm=true" : `/chat/threads/${item.id}`, { method: "DELETE" }),
    onSuccess: async (_, item) => {
      await cache.cancelQueries({ queryKey: threadsKey(account) });
      if (!isCurrentChatAccount(account)) return;
      const ids = new Set(item === "all" ? inbox.filter(row => row.kind === "private").map(row => row.id) : [item.id]);
      cache.setQueriesData<ChatThread[]>({ queryKey: threadsKey(account) }, rows => rows?.filter(row => !ids.has(row.id)));
      for (const id of ids) forgetThread(cache, account, id);
      const quick = useChatPanel.getState();
      if (quick.threadId && ids.has(quick.threadId)) useChatPanel.setState({ threadId: null, open: false });
      if (requestedThread && ids.has(requestedThread)) selectTab("private");
      void cache.invalidateQueries({ queryKey: threadsKey(account) });
    },
  });

  function summarize(threadId: string) {
    setPrompt({ threadId, message: t("Summarize my recent important emails"), request_id: crypto.randomUUID() });
  }

  function title(thread: ChatThread) {
    return thread.archived ? `${t("Archived PO chat")} · ${thread.title ?? ""}` : thread.title ?? t("New chat");
  }

  useEffect(() => {
    if (focusNext.current === "conversation" && selected) {
      heading.current?.focus();
      focusNext.current = undefined;
    } else if (focusNext.current === "list" && !conversationOpen) {
      tabs.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus();
      focusNext.current = undefined;
    }
  }, [conversationOpen, selected]);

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
    const emailThread = selected ?? tabHistory.find((thread) => !thread.archived);
    if (emailThread && !emailThread.archived) {
      setPrompt({ threadId: emailThread.id, message: t("Summarize my recent important emails"), request_id: crypto.randomUUID() });
      setParams({ thread: emailThread.id }, { replace: true });
    } else {
      create(undefined);
    }
  }, [canViewEmail, create, emailLink, orderId, selected, setParams, t, tabHistory, threads.isSuccess]);

  return <div className="agent-chat-page">
    <ConfirmDialog open={!!target} danger title={t(target === "all" ? "Clear my chats" : "Delete chat")}
      message={<>{target && target !== "all" && <p>{title(target)}</p>}
        {t(target === "all" ? "Delete all private chats, including hidden chats?" : "Delete this private chat?")}
        {" "}{t("This cannot be undone. PO chats and approvals are kept.")}</>}
      confirmLabel={t("Delete")} onClose={() => setTarget(null)}
      onConfirm={() => { if (target) deletion.mutate(target); setTarget(null); }} />
    {deletion.isError && <p role="alert">{deletion.error.message}</p>}
    <PageHeader title="Agent Chat" />
    <div className="agent-chat-layout" data-conversation-open={conversationOpen}>
      <section className="agent-chat-inbox" aria-label={t("Chats")}>
        <header>
          <div ref={tabs} className="agent-chat-tabs" role="tablist" aria-label={t("Chats")}
            onKeyDown={(event) => {
              const next = event.key === "Home" ? "po" : event.key === "End" ? "private"
                : event.key === "ArrowLeft" || event.key === "ArrowRight" ? (tab === "po" ? "private" : "po") : null;
              if (!next || orderId) return;
              event.preventDefault();
              selectTab(next);
              document.getElementById(`agent-chat-tab-${next}`)?.focus();
            }}>
            {chatTabs.map(({ kind, label }) => {
              const count = inbox.filter((thread) => thread.kind === kind && thread.unread).length;
              return <button id={`agent-chat-tab-${kind}`} key={kind} type="button" role="tab" className="agent-chat-tab"
                aria-selected={tab === kind} aria-controls="agent-chat-tab-panel" tabIndex={tab === kind ? 0 : -1}
                aria-label={count ? `${t(label)}, ${t("{count} unread chats", { count })}` : undefined}
                disabled={Boolean(orderId)} onClick={() => { if (kind !== tab) selectTab(kind); }}>
                {t(label)}
                {count > 0 && <span className="agent-chat-unread-count" aria-hidden="true">{count}</span>}
              </button>;
            })}
          </div>
          <div className="agent-chat-inbox-actions">
            <button type="button" className={`button button-small${unreadOnly ? " button-primary" : ""}`}
              aria-pressed={unreadOnly} onClick={() => setUnreadOnly((current) => !current)}>{t("Unread")}</button>
            <button type="button" className="button button-small" data-guide="new-chat" disabled={creation.isPending || Boolean(orderId)}
              onClick={() => { setUnreadOnly(false); selectTab("private"); create(undefined); }}>{t("New chat")}</button>
            {tab === "private" && tabHistory.length > 0 && <button type="button" className="button button-small"
              disabled={deletion.isPending || creation.isPending} onClick={() => setTarget("all")}>{t("Clear my chats")}</button>}
          </div>
        </header>
        {!conversationOpen && creation.isError && <p className="agent-chat-state" role="alert">{t("Could not open the conversation.")}</p>}
        <div key={tab} className="agent-chat-list" id="agent-chat-tab-panel" role="tabpanel" aria-labelledby={`agent-chat-tab-${tab}`}>
          {threads.isError && <div className="agent-chat-state" role="alert">{t("Could not load conversations.")}
            <button type="button" className="button button-small" onClick={() => void threads.refetch()}>{t("Retry")}</button>
          </div>}
          {threads.isPending && <p className="agent-chat-state muted" role="status">{t("Loading conversations…")}</p>}
          {threads.isSuccess && !history.length && <p className="agent-chat-state muted">
            {t(caughtUp ? "You’re all caught up" : tab === "po" ? "No PO chats yet." : "Start a new chat.")}
          </p>}
          {history.length > 0 && <ul>
            {history.map((thread) => <li key={thread.id}>
              <button type="button" className="agent-chat-row" data-unread={thread.unread}
                aria-current={thread.id === selected?.id ? "true" : undefined} aria-controls="agent-chat-conversation"
                disabled={Boolean(orderId)} onClick={() => { if (thread.id !== selected?.id) select(thread.id); }}>
                <span className="agent-chat-unread-dot" aria-hidden="true" />
                <span className="agent-chat-row-title">{title(thread)}</span>
                {thread.unread && <span className="sr-only"> {t("Unread")}</span>}
                {(thread.order_number || thread.last_message_at) && <span className="agent-chat-row-detail">
                  {thread.order_number}{thread.order_number && thread.last_message_at && " · "}
                  {thread.last_message_at && <time dateTime={thread.last_message_at}>
                    {formatDateTime(thread.last_message_at, timezone)}
                  </time>}
                </span>}
              </button>
            </li>)}
          </ul>}
        </div>
      </section>
      <section id="agent-chat-conversation" className="agent-chat-conversation" aria-labelledby="agent-chat-heading">
        <header className="agent-chat-conversation-head">
          {conversationOpen && <button type="button" className="button button-small agent-chat-back" disabled={creation.isPending} onClick={() => {
            focusNext.current = "list";
            selectTab(tab);
          }}><Icon name="chevron-left" size={15} />{t("Back to chats")}</button>}
          <div className="agent-chat-heading-group">
            <div className="agent-chat-heading-actions">
              <h2 id="agent-chat-heading" ref={heading} tabIndex={-1}>{selected ? title(selected) : t("Conversation")}</h2>
              {selected?.kind === "private" && <button type="button" className="button button-small"
                disabled={deletion.isPending} onClick={() => setTarget(selected)}>{t("Delete chat")}</button>}
              {selected?.order_id && <Link className="button button-small" to={`/orders/${selected.order_id}`}>{t("View order")}</Link>}
            </div>
            {selected?.order_number && <span className="small muted">{selected.order_number}</span>}
          </div>
          {canViewEmail && selected && !selected.archived && !orderId && <button type="button" className="button button-small"
            onClick={() => summarize(selected.id)}>{t("Email summary")}</button>}
        </header>
        {conversationOpen && creation.isError && <div className="agent-chat-state" role="alert">{t("Could not open the conversation.")}
          {orderId && <button type="button" className="button button-small" onClick={() => create(orderId)}>{t("Retry")}</button>}
        </div>}
        {conversationOpen && threads.isError && <div className="agent-chat-state" role="alert">{t("Could not load conversations.")}
          <button type="button" className="button button-small" onClick={() => void threads.refetch()}>{t("Retry")}</button>
        </div>}
        {selected && !orderId
          ? <ChatPanel key={selected.id} threadId={selected.id} standalone compactUpdates
            includeNotices={Boolean(selected.order_id)} orderId={selected.order_id} readOnly={selected.archived}
            prompt={prompt?.threadId === selected.id ? prompt : undefined}
            targetMessage={requestedMessage ?? undefined} targetNavigation={location.key} />
          : !creation.isError && !threads.isError && <div className="empty-page" role={conversationOpen ? "status" : undefined}>
            <Icon name="chat" />
            <p>{t(!conversationOpen ? "Choose a conversation" : orderId || threads.isPending || emailLink
              ? "Opening conversation…" : "Conversation not found")}</p>
          </div>}
      </section>
    </div>
  </div>;
}
