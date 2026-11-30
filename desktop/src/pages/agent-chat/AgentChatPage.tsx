import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useChatPanel } from "../../components/chat-store";
import { formatDateTime } from "../../components/format";
import { ChatPanel } from "../../global/chat/ChatPanel";
import { createThread, threadsKey, threadUrl, useChatAccount, useThreads, type ChatThread } from "../../global/chat/threads";
import { useText } from "../../i18n/locale";
import { useAuthStore } from "../../shell/auth-store";
import { Icon } from "../../shell/icons";

function InboxGroup({ title, threads, selected }: { title: string; threads: ChatThread[]; selected?: string }) {
  const t = useText();
  const selectThread = useChatPanel((state) => state.selectThread);
  return <section className="chat-inbox-group">
    <h2>{title}</h2>
    {threads.length ? <ul>{threads.map((thread) => <li key={thread.id}>
      <Link className="chat-inbox-item" aria-current={selected === thread.id ? "page" : undefined}
        onClick={() => selectThread(thread.id)} to={threadUrl(thread.id)}>
        <strong>{thread.title ?? t("New chat")}</strong>
        <span className="chat-inbox-meta">
          {thread.customer && <span>{thread.customer}</span>}
          <time dateTime={thread.updated_at}>{formatDateTime(thread.updated_at)}</time>
          {thread.unread && <span className="chat-unread-label">{t("Unread")}</span>}
        </span>
      </Link>
    </li>)}</ul> : <p className="muted small">{t("No conversations")}</p>}
  </section>;
}

export function AgentChatPage() {
  const t = useText();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const account = useChatAccount();
  const cache = useQueryClient();
  const threads = useThreads();
  const manager = useAuthStore((state) => state.user?.role === "manager");
  const activeId = useChatPanel((state) => state.threadId);
  const selectThread = useChatPanel((state) => state.selectThread);
  const requestedId = params.get("thread");
  const inbox = threads.data ?? [];
  const selected = requestedId ? inbox.find((thread) => thread.id === requestedId)
    : inbox.find((thread) => thread.id === activeId);
  const start = useMutation({
    mutationFn: () => createThread(),
    onSuccess: (thread) => {
      cache.setQueryData(threadsKey(account), (known: ChatThread[] | undefined) => [thread, ...(known ?? [])]);
      const user = useAuthStore.getState().user;
      if (user && account === `${user.id}:${user.role}`) {
        selectThread(thread.id);
        navigate(threadUrl(thread.id));
      }
    },
  });

  return <section className="agent-chat-page" aria-labelledby="agent-chat-heading">
    <header className="agent-chat-heading">
      <h1 id="agent-chat-heading">{t("Agent Chat")}</h1>
      <button className="button button-primary" type="button" disabled={start.isPending} onClick={() => start.mutate()}>
        {t("New chat")}
      </button>
    </header>
    {start.isError && <p role="alert" className="error-text">{t("Could not open the conversation.")}</p>}
    <div className="agent-chat-workspace">
      <nav className="chat-inbox" aria-label={t("Conversations")}>
        {threads.isPending && <p className="muted" role="status">{t("Loading conversations…")}</p>}
        {threads.isError && <div className="stack">
          <p role="alert">{t("Could not load conversations.")}</p>
          <button type="button" className="button" onClick={() => void threads.refetch()}>{t("Retry")}</button>
        </div>}
        {threads.isSuccess && <>
          {manager && <InboxGroup title={t("PO chats")} threads={inbox.filter((thread) => thread.kind === "po")} selected={selected?.id} />}
          <InboxGroup title={t("My chats")} threads={inbox.filter((thread) => thread.kind === "private")} selected={selected?.id} />
        </>}
      </nav>
      <section className="agent-chat-thread" aria-label={t("Conversation")}>
        {selected ? <>
          <header className="agent-thread-heading">
            <h2>{selected.title ?? t("New chat")}</h2>
            {selected.customer && <span className="muted">{selected.customer}</span>}
          </header>
          <ChatPanel key={selected.id} threadId={selected.id} />
        </> : <div className="agent-chat-empty">
          <Icon name="chat" size={28} />
          <p>{t(requestedId && threads.isSuccess ? "Conversation not found" : "Choose a conversation or start a new chat.")}</p>
        </div>}
      </section>
    </div>
  </section>;
}
