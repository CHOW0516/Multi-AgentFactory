import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { Link, useLocation } from "react-router-dom";
import { useChatPanel } from "../../components/chat-store";
import { useText } from "../../i18n/locale";
import { ChatPanel } from "./ChatPanel";
import { QuickChat } from "./QuickChat";
import { threadUrl, useChatAccount, useChatLiveUpdates, useCreateThread, useThreads } from "./threads";
import "./chat.css";

export default function ChatGlobal() {
  useChatLiveUpdates();
  const account = useChatAccount();
  return <ConversationLauncher key={account} />;
}

function ConversationLauncher() {
  const t = useText();
  const location = useLocation();
  const { open, orderId, threadId, closeChat, selectThread } = useChatPanel();
  const launcher = useRef<HTMLButtonElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const threads = useThreads();
  const inbox = threads.data ?? [];
  const selected = inbox.find((thread) => thread.id === threadId) ?? inbox.find((thread) => thread.unread) ?? inbox[0];
  const fullPage = location.pathname === "/agent-chat";
  const showWindow = open && !fullPage;

  const creation = useCreateThread((thread, id) => {
    const state = useChatPanel.getState();
    if (state.open && state.orderId === (id ?? null)) selectThread(thread.id);
  });
  const create = creation.mutate;

  useEffect(() => {
    if (showWindow) title.current?.focus();
  }, [showWindow]);

  useEffect(() => {
    if (showWindow && orderId) create(orderId);
  }, [create, showWindow, orderId]);

  useEffect(() => {
    if (showWindow && !orderId && selected && threadId !== selected.id) selectThread(selected.id);
  }, [showWindow, orderId, selected, selectThread, threadId]);

  function minimize() {
    closeChat();
    launcher.current?.focus();
  }

  return createPortal(<>
    {showWindow && <aside id="compact-chat" className="chat-widget chat-widget-window" aria-labelledby="compact-chat-title"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.stopPropagation();
          minimize();
        }
      }}>
      <header className="chat-widget-header">
        <h2 id="compact-chat-title" ref={title} tabIndex={-1}>{t("Agent Chat")}</h2>
        <button type="button" className="icon-button" aria-label={t("Minimize chat")} onClick={minimize}>−</button>
      </header>
      {orderId || creation.isPending ? <div className="chat-widget-notice">
        {creation.isError ? <>
          <p role="alert">{t("Could not open the conversation.")}</p>
          <button type="button" className="button" onClick={() => create(orderId ?? undefined)}>{t("Retry")}</button>
        </> : <p role="status">{t("Opening conversation…")}</p>}
      </div> : <>
        <div className="chat-widget-tools">
          <select aria-label={t("Conversation")} value={selected?.id ?? ""} onChange={(event) => selectThread(event.target.value)}>
            {!inbox.length && <option value="">{t("No conversations")}</option>}
            {(["po", "private"] as const).map((kind) => {
              const group = inbox.filter((thread) => thread.kind === kind);
              return group.length > 0 && <optgroup key={kind} label={t(kind === "po" ? "PO chats" : "My chats")}>
                {group.map((thread) => <option key={thread.id} value={thread.id}>
                  {thread.title ?? t("New chat")}{thread.unread ? ` · ${t("Unread")}` : ""}
                </option>)}
              </optgroup>;
            })}
          </select>
          <button type="button" className="button" onClick={() => create(undefined)}>{t("New chat")}</button>
        </div>
        {creation.isError && <p className="chat-widget-notice" role="alert">{t("Could not open the conversation.")}</p>}
        {threads.isError && <p className="chat-widget-notice" role="alert">{t("Could not load conversations.")}</p>}
        {selected && <ChatPanel key={selected.id} threadId={selected.id} onNavigate={closeChat} />}
      </>}
      <footer className="chat-widget-footer"><Link to={selected ? threadUrl(selected.id) : "/agent-chat"} onClick={closeChat}>
        {t("Open full chat")}
      </Link></footer>
    </aside>}
    <QuickChat launcher={launcher} onOpen={closeChat} />
  </>, document.body);
}
