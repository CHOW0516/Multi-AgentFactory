// Factory Mail: the shared Gmail inbox, shown like Gmail, with what each email became in the app
// (the order the Order agent read from it) and every reply we sent back. Read-only: replies are still
// written and sent from the order page.
import "./mailbox.css";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ApiError, apiFetch, downloadFile } from "../../api/client";
import type { OrderState } from "../../api/types";
import { AgentBadge } from "../../components/AgentBadge";
import { formatDate, formatDateTime, formatMoney, formatNumber, stateLabel } from "../../components/format";
import { Avatar, avatarColour } from "../../components/Avatar";
import { ErrorState } from "../../components/QueryState";
import { useCan } from "../../components/roles";
import { OrderStatusBadge, orderTone } from "../../components/StatusBadge";
import { languages, translate, useLocale, useText, type Language } from "../../i18n/locale";
import { Icon } from "../../shell/icons";
import { VERDICT_TEXT } from "../order-detail/CustomerReplies";

type Verdict = keyof typeof VERDICT_TEXT;

export interface ThreadSummary {
  id: string;
  subject: string;
  sender: string | null;
  recipient: string | null;
  snippet: string;
  last_at: string;
  last_from_us: boolean;
  message_count: number;
  has_attachment: boolean;
  intake_error: boolean;
  send_failed: boolean;
  sent_count: number;
  orders_created?: number;
  filtered?: string | null;
  check_sender?: boolean;
  order: { id: string; order_number: string; status: OrderState; customer_id: string | null; customer_name: string | null } | null;
  reply: { verdict: Verdict; status: "open" | "accepted" | "rejected" | "ignored" } | null;
}

interface ThreadList { source: "gmail" | "imap"; threads: ThreadSummary[]; page?: number; has_more?: boolean }

type ThreadMessage =
  | { kind: "received"; id: string; at: string; sender: string; subject: string; body: string; intake_error: string | null;
      filtered?: string | null; notes?: string[];
      attachments: { id: string; name: string; url: string }[]; order_ids: string[];
      reply: { order_id: string; verdict: Verdict; confidence: string | null; quote: string | null; status: string } | null }
  | { kind: "sent"; id: string; at: string; recipient: string; subject: string; body: string;
      status: "draft" | "approved" | "sending" | "sent" | "failed" | "unknown"; last_error: string | null; by: string | null; order_id: string }
  | { kind: "sent_outside"; id: string; at: string; subject: string; body: string; by: string | null; order_id: string };

interface OrderCard {
  id: string; order_number: string; status: OrderState; po_number: string | null; po_revision: string | null;
  customer_name: string | null; due_date: string | null; promised_date: string | null; read_at: string;
  lines: { line_number: number; part_number: string | null; revision: string | null; quantity: string; unit_price: string | null }[];
}

interface ThreadDetail { id: string; subject: string; messages: ThreadMessage[]; orders: OrderCard[] }

// ---------------------------------------------------------------- folders

export const FOLDERS = [
  { key: "inbox", label: "Inbox", match: () => true },
  { key: "orders", label: "Orders created", match: (thread: ThreadSummary) => (thread.orders_created ?? 0) > 0 },
  { key: "review", label: "Needs review", match: needsReview },
  { key: "replies", label: "Customer replies", match: (thread: ThreadSummary) => thread.reply !== null },
  { key: "sent", label: "Sent", match: (thread: ThreadSummary) => thread.sent_count > 0 },
  { key: "not_po", label: "Not a PO", match: (thread: ThreadSummary) => thread.order?.status === "NOT_PO" },
  { key: "failed", label: "Failed", match: failed },
  // Junk has its own list from the server, so it never mixes with the inbox.
  { key: "filtered", label: "Filtered out", match: () => false },
] as const;
type FolderKey = (typeof FOLDERS)[number]["key"];

export function needsReview(thread: ThreadSummary): boolean {
  return Boolean((thread.order && orderTone(thread.order.status) === "action") || thread.reply?.status === "open");
}

export function failed(thread: ThreadSummary): boolean {
  return thread.intake_error || thread.send_failed || thread.order?.status === "FAILED";
}

/** The one coloured tag shown in front of the subject, like a Gmail label. */
export function threadChip(thread: ThreadSummary): { text: string; tone: "green" | "red" | "amber" | "blue" | "grey" } | null {
  if (thread.intake_error) return { text: translate("Couldn't read"), tone: "red" };
  if (thread.send_failed) return { text: translate("Reply not sent"), tone: "red" };
  if (thread.order?.status === "NOT_PO") return { text: translate("Not a PO"), tone: "grey" };
  if (thread.reply && thread.reply.status === "open") return { text: translate(`Reply · ${thread.reply.verdict.replace(/_/g, " ")}`), tone: "blue" };
  if (thread.order) {
    const tone = orderTone(thread.order.status);
    return { text: `${thread.order.order_number} · ${stateLabel(thread.order.status)}`,
      tone: tone === "action" ? "amber" : tone === "problem" ? "red" : tone === "done" ? "green" : "blue" };
  }
  if (thread.check_sender) return { text: translate("Check sender"), tone: "amber" };
  return null;
}

/** "Coral Buyer <buyer@coral.example>" -> "Coral Buyer"; a bare address stays as it is. */
export function displayName(address: string | null): string {
  if (!address) return "";
  const match = address.match(/^\s*"?([^"<]+?)"?\s*<[^>]+>\s*$/);
  return match ? match[1] : address.trim();
}

function emailOnly(address: string): string {
  return address.match(/<([^>]+)>/)?.[1] ?? address;
}

function listTime(value: string, now = new Date()): string {
  const date = new Date(value);
  if (date.toDateString() === now.toDateString()) return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (date.getFullYear() === now.getFullYear()) return date.toLocaleDateString([], { day: "numeric", month: "short" });
  return formatDate(value);
}

// "Read" marks stay on this computer only, like a personal view of the shared inbox.
const SEEN_KEY = "factory-mail-seen";
function loadSeen(): Record<string, string> {
  try { return JSON.parse(localStorage.getItem(SEEN_KEY) ?? "{}") as Record<string, string>; } catch { return {}; }
}

// ---------------------------------------------------------------- page

export function MailboxPage() {
  const t = useText();
  const [params, setParams] = useSearchParams();
  const folder = (params.get("folder") ?? "inbox") as FolderKey;
  const customer = params.get("customer");
  const openId = params.get("thread");
  const orderId = params.get("order");
  const [search, setSearch] = useState("");
  const [seen, setSeen] = useState(loadSeen);
  const words = search.trim().toLowerCase();
  const [lookup, setLookup] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setLookup(words), 300);
    return () => clearTimeout(timer);
  }, [words]);
  const filter = orderId ? `order_id=${encodeURIComponent(orderId)}`
    : words && lookup === words ? `search=${encodeURIComponent(lookup)}` : "";

  const list = useQuery({
    queryKey: ["mailbox", "threads", filter], refetchInterval: 60_000,
    queryFn: async ({ signal }) => {
      if (!filter) await apiFetch("/mailbox/sync", { method: "POST", signal }).catch(() => undefined);
      const first = await apiFetch<ThreadList>(filter ? `/mailbox/threads?${filter}` : "/mailbox/threads", { signal });
      if (!first.has_more || !filter || orderId) return first;
      const found = new Map(first.threads.map(thread => [thread.id, thread]));
      for (let page = 2; ; page++) {
        const batch = await apiFetch<ThreadList>(`/mailbox/threads?${filter}&page=${page}`, { signal });
        for (const thread of batch.threads) found.set(thread.id, thread);
        if (!batch.has_more || !batch.threads.length) break;
      }
      return { ...first, threads: [...found.values()], has_more: false };
    },
  });
  const threads = useMemo(() => list.data?.threads ?? [], [list.data]);
  const junkOpen = folder === "filtered" && !customer && !orderId;
  const junk = useQuery({
    queryKey: ["mailbox", "filtered", filter], enabled: junkOpen,
    queryFn: ({ signal }) => apiFetch<ThreadList>(`/mailbox/threads?filtered=true${filter ? `&${filter}` : ""}`, { signal }),
  });
  const shownList = junkOpen ? junk : list;

  // Opened from an order page: show that order's email conversation.
  useEffect(() => {
    if (!orderId || !list.data) return;
    const match = threads.find((thread) => thread.order?.id === orderId);
    const next = new URLSearchParams(params);
    next.delete("order");
    if (match) next.set("thread", match.id);
    setParams(next, { replace: true });
  }, [orderId, list.data, threads, params, setParams]);

  const unread = (thread: ThreadSummary) => !thread.last_from_us && seen[thread.id] !== thread.last_at;
  const customers = useMemo(() => {
    const found = new Map<string, string>();
    for (const thread of threads) if (thread.order?.customer_id && thread.order.customer_name) found.set(thread.order.customer_id, thread.order.customer_name);
    return [...found.entries()].sort((first, second) => first[1].localeCompare(second[1]));
  }, [threads]);

  const shown = junkOpen ? junk.data?.threads ?? [] : threads.filter((thread) => {
    if (customer) { if (thread.order?.customer_id !== customer) return false; }
    else if (!FOLDERS.find((item) => item.key === folder)?.match(thread)) return false;
    // Server matches can come from an earlier message, outside the visible snippet.
    if (!words || (filter.startsWith("search=") && list.data?.page)) return true;
    return [thread.subject, thread.sender, thread.recipient, thread.snippet, thread.order?.order_number, thread.order?.customer_name]
      .some((text) => text?.toLowerCase().includes(words));
  });

  function go(changes: Record<string, string | null>) {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(changes)) if (value === null) next.delete(key); else next.set(key, value);
    setParams(next);
  }

  function open(thread: ThreadSummary) {
    const marks = { ...seen, [thread.id]: thread.last_at };
    setSeen(marks);
    localStorage.setItem(SEEN_KEY, JSON.stringify(marks));
    go({ thread: thread.id });
  }

  return (
    <div className="fmail" data-testid="factory-mail">
      <header className="fmail-top">
        <h1>{t("Mail")}</h1>
        <label className="fmail-search">
          <Icon name="search" />
          <input type="search" placeholder={t("Search mail, PO, customer or SO number")} value={search}
            onChange={(event) => { setSearch(event.target.value); if (openId) go({ thread: null }); }} />
        </label>
      </header>
      <div className="fmail-body">
        <nav className="fmail-side" aria-label={t("Mail folders")}>
          {FOLDERS.map((item) => {
            const count = item.key === "inbox" ? threads.filter(unread).length
              : item.key === "review" || item.key === "failed" ? threads.filter(item.match).length : 0;
            return (
              <button key={item.key} type="button" className={`fmail-nav${!customer && folder === item.key ? " on" : ""}`}
                onClick={() => go({ folder: item.key, customer: null, thread: null })}>
                <span>{t(item.label)}</span>
                {count ? <span className="fmail-count">{count}</span> : null}
              </button>
            );
          })}
          {customers.length ? <div className="fmail-label-title">{t("Customers")}</div> : null}
          {customers.map(([id, name]) => (
            <button key={id} type="button" className={`fmail-nav${customer === id ? " on" : ""}`}
              onClick={() => go({ customer: id, thread: null })}>
              <span><i className="fmail-dot" style={{ background: avatarColour(name) }} />{name}</span>
            </button>
          ))}
        </nav>
        <section className="fmail-main">
          {openId ? <ThreadView id={openId} onBack={() => go({ thread: null })} />
            : (
              <>
                <div className="fmail-toolbar">
                  <button type="button" className="icon-button" aria-label={t("Refresh")}
                    onClick={() => void shownList.refetch()}><Icon name="refresh" size={16} /></button>
                  <span className="fmail-range">{shown.length ? `1–${shown.length} ${t("of")} ${shown.length}` : ""}</span>
                </div>
                {list.data?.source === "imap" && !threads.length ? (
                  <p className="fmail-note">{t("Factory Mail shows the shared Gmail inbox. Connect Gmail in Settings, Mailbox to see emails here.")}</p>
                ) : null}
                {junkOpen ? <p className="fmail-note">{t("Junk, test and unsafe emails are kept here, not deleted. Open one to bring it back. These checks are not an antivirus.")}</p> : null}
                {shownList.isError ? <ErrorState error={shownList.error} stale={Boolean(shownList.data)} onRetry={() => void shownList.refetch()} /> : null}
                {shownList.data?.has_more ? <p className="fmail-note">{t("Only the newest {count} emails are listed here. Search to find an older one.", { count: shownList.data.threads.length })}</p> : null}
                {shownList.isLoading ? <p className="fmail-empty">{t("Loading…")}</p>
                  : !shownList.data ? null
                  : shown.length === 0 ? <p className="fmail-empty">{t(words ? "No emails match your search." : "No emails here.")}</p>
                  : (
                    <ul className="fmail-list">
                      {shown.map((thread) => <ThreadRow key={thread.id} thread={thread} unread={unread(thread)} onOpen={() => open(thread)} />)}
                    </ul>
                  )}
              </>
            )}
        </section>
      </div>
    </div>
  );
}

function ThreadRow({ thread, unread, onOpen }: { thread: ThreadSummary; unread: boolean; onOpen: () => void }) {
  const t = useText();
  const chip = threadChip(thread);
  const people = thread.sender ? displayName(thread.sender) + (thread.sent_count ? `, ${t("me")}` : "")
    : `${t("me")} → ${displayName(thread.recipient)}`;
  return (
    <li>
      <button type="button" className={`fmail-row${unread ? " unread" : ""}`} onClick={onOpen} data-testid="mail-row">
        <Avatar name={displayName(thread.sender || thread.recipient)} />
        <span className="fmail-from">{people}{thread.message_count > 1 ? <span className="fmail-n"> {thread.message_count}</span> : null}</span>
        <span className="fmail-mid">
          {chip ? <span className={`fmail-chip ${chip.tone}`}>{t(chip.text)}</span> : null}
          <span className="fmail-subject">{thread.subject || t("(no subject)")}</span>
          <span className="fmail-snippet"> – {thread.filtered ? t(thread.filtered) : thread.snippet}</span>
        </span>
        {thread.has_attachment ? <span className="fmail-clip" title={t("Has a PO file")} aria-label={t("Has a PO file")}><Icon name="paperclip" size={14} /></span> : null}
        <span className="fmail-time">{listTime(thread.last_at)}</span>
      </button>
    </li>
  );
}

// ---------------------------------------------------------------- one conversation

function ThreadView({ id, onBack }: { id: string; onBack: () => void }) {
  const t = useText();
  const navigate = useNavigate();
  const detail = useQuery({ queryKey: ["mailbox", "thread", id], queryFn: () => apiFetch<ThreadDetail>(`/mailbox/threads/${id}`) });
  if (detail.isLoading) return <p className="fmail-empty">{t("Loading…")}</p>;
  if (!detail.data) return detail.error instanceof ApiError && detail.error.status < 500
    ? <p className="fmail-empty" role="alert">{t("This email could not be found.")}</p>
    : <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />;
  const { messages, orders } = detail.data;
  const orderFor = (orderId: string) => orders.find((order) => order.id === orderId);
  const lastOrder = orders.at(-1);
  return (
    <div className="fmail-thread">
      <div className="fmail-toolbar">
        <button type="button" className="icon-button" onClick={onBack} aria-label={t("Back to inbox")}><Icon name="chevron-left" size={18} /></button>
      </div>
      <h1 className="fmail-thread-title">
        {detail.data.subject || t("(no subject)")}
        {orders.map((order) => (
          <span key={order.id} className="fmail-title-badge"><OrderStatusBadge state={order.status} /> {order.order_number}</span>
        ))}
      </h1>
      {messages.map((message) => (
        <div key={message.id}>
          <MessageView message={message} />
          {message.kind === "received" && message.intake_error ? (
            <div className="fmail-box red" role="alert">{t("The app could not read this email.")} {message.intake_error}</div>
          ) : null}
          {message.kind === "received" ? <ScreeningBox message={message} /> : null}
          {message.kind === "received" ? message.order_ids.map((orderId) => {
            const order = orderFor(orderId);
            return order ? <ReadBox key={orderId} order={order} /> : null;
          }) : null}
          {message.kind === "received" && message.reply ? (
            <div className="fmail-box blue">
              <div className="fmail-box-title"><AgentBadge agent="order" /> {t(VERDICT_TEXT[message.reply.verdict])}
                {message.reply.confidence !== null && message.reply.verdict !== "unread"
                  ? ` (${Math.round(Number(message.reply.confidence) * 100)}% ${t("sure")})` : ""}
              </div>
              {message.reply.quote ? <blockquote className="fmail-quote">"{message.reply.quote}"</blockquote> : null}
              {message.reply.status === "open" ? (
                <button type="button" className="button button-small" onClick={() => navigate(`/orders/${message.reply!.order_id}`)}>
                  {t("Confirm on the order page")} <Icon name="chevron-right" size={14} />
                </button>
              ) : <p className="fmail-muted">{t("Handled")}: {t(message.reply.status)}</p>}
            </div>
          ) : null}
        </div>
      ))}
      {lastOrder ? (
        <div className="fmail-actions">
          <button type="button" className="button button-small" onClick={() => navigate(`/orders/${lastOrder.id}`)}
            title={t("Replies are written and sent from the order page")}>{t("Reply")}</button>
        </div>
      ) : null}
    </div>
  );
}

function MessageView({ message }: { message: ThreadMessage }) {
  const t = useText();
  const [fileError, setFileError] = useState(false);
  const from = message.kind === "received" ? displayName(message.sender) : message.by ?? t("Factory");
  return (
    <article className="fmail-msg" data-testid={`mail-${message.kind}`}>
      <Avatar name={from} />
      <div className="fmail-msg-main">
        <div className="fmail-msg-head">
          <span>
            <b>{from}</b>{" "}
            <span className="fmail-muted">
              {message.kind === "received" ? `<${emailOnly(message.sender)}>` : t("via Factory Mail")}
            </span>
          </span>
          <span className="fmail-muted">{formatDateTime(message.at)}</span>
        </div>
        <div className="fmail-muted fmail-to">
          {message.kind === "received" ? t("to sales") : message.kind === "sent" ? `${t("to")} ${message.recipient}` : t("to the customer")}
        </div>
        <div className="fmail-text">{message.body}</div>
        {message.body.trim() ? <Translation message={message} /> : null}
        {message.kind === "received" && message.attachments.length ? (
          <div className="fmail-files">
            {message.attachments.map((file) => (
              <button key={file.id} type="button" className="button button-small fmail-file"
                onClick={() => { setFileError(false); void downloadFile(file.url, file.name).catch(() => setFileError(true)); }}>
                <i>{file.name.split(".").at(-1)?.toUpperCase() ?? "FILE"}</i> {file.name}
              </button>
            ))}
          </div>
        ) : null}
        {fileError ? <p className="error-text" role="alert">{t("Could not load this.")}</p> : null}
        {message.kind === "sent" ? <SendStatus status={message.status} error={message.last_error} /> : null}
        {message.kind === "sent_outside" ? (
          <p className="fmail-status grey">{t("Marked as sent outside the app (not sent from this mailbox).")}</p>
        ) : null}
      </div>
    </article>
  );
}

/** Why an email was filtered out or needs care, and the way back when the free checks were wrong. */
function ScreeningBox({ message }: { message: Extract<ThreadMessage, { kind: "received" }> }) {
  const t = useText();
  const queryClient = useQueryClient();
  const canReview = useCan("orders.review");
  const restore = useMutation({
    mutationFn: () => apiFetch(`/mailbox/messages/${message.id}/restore${message.filtered ? "" : "?as_po=true"}`, { method: "POST" }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["mailbox"] });
      void queryClient.invalidateQueries({ queryKey: ["orders"] });
    },
  });
  const notes = message.notes ?? [];
  const canRead = canReview && !message.order_ids.length && !message.reply && !message.intake_error;
  if (!message.filtered && !notes.length && !canRead) return null;
  return (
    <div className="fmail-box grey" data-testid="mail-screening">
      {message.filtered ? <div className="fmail-box-title">{t("Filtered out")}: {t(message.filtered)}</div> : null}
      {notes.map((note) => <p key={note} className="fmail-status amber">{t(note)}</p>)}
      {canRead ? (
        <button type="button" className="button button-small" disabled={restore.isPending} onClick={() => restore.mutate()}>
          {message.filtered ? t("Not junk, move to inbox") : t("This is a PO, read it")}
        </button>
      ) : null}
      {restore.isError ? <p className="fmail-status red" role="alert">{t("Could not do this. Check that Gmail is connected and the email has a file or text to read.")}</p> : null}
    </div>
  );
}

interface TranslatedEmail { text: string; shortened: boolean; numbers_match: boolean }

/** The email in the app's language, below the original. The AI is asked only when someone presses the button. */
function Translation({ message }: { message: ThreadMessage }) {
  const t = useText();
  const language = useLocale((state) => state.language);
  const [shownIn, setShownIn] = useState<Language | null>(null);
  const shown = shownIn === language;
  const query = useQuery({
    queryKey: ["mail-translation", message.kind, message.id, language], retry: false,
    enabled: false, gcTime: Infinity, // each call costs money: only the button asks, and the answer is kept
    queryFn: () => apiFetch<TranslatedEmail>(
      `/mailbox/messages/${message.kind}/${encodeURIComponent(message.id)}/translation?language=${language}`, { method: "POST" }),
  });
  if (language === "en") return null;
  return (
    <div className="fmail-translation">
      <button type="button" className="link-button small" aria-expanded={shown} disabled={shown && query.isFetching}
        onClick={() => {
          setShownIn(shown && query.data ? null : language);
          if (!query.data) void query.refetch();
        }}>
        {shown && query.isFetching ? t("Translating…") : shown && query.data ? t("Hide translation") : t("Translate to {language}", { language: languages[language] })}
      </button>
      {shown && query.isError && !query.isFetching ? <p className="error-text" role="alert">{t("Could not translate this email. Try again.")}</p> : null}
      {shown && query.data ? (
        <div className="fmail-translated" data-testid="mail-translation">
          <div className="fmail-text">{query.data.text}</div>
          {query.data.numbers_match ? null : <p className="fmail-status red" role="alert">{t("Some numbers in this translation differ from the original. Check the original email.")}</p>}
          {query.data.shortened ? <p className="fmail-status amber">{t("Only the first part of this long email was translated.")}</p> : null}
          <p className="fmail-muted">{t("Translated by AI. The original email above is the one that counts.")}</p>
        </div>
      ) : null}
    </div>
  );
}

function SendStatus({ status, error }: { status: string; error: string | null }) {
  const t = useText();
  if (status === "sent") return <p className="fmail-status green">✓ {t("Sent by Gmail, on the same thread")}</p>;
  if (status === "failed") return <p className="fmail-status red">✕ {t("Not sent.")} {error}</p>;
  if (status === "unknown") return <p className="fmail-status amber">{t("Gmail did not confirm this send. Check the Gmail Sent folder.")}</p>;
  return <p className="fmail-status amber">{t("Sending…")}</p>;
}

/** What the Order agent read from the email, with a link to the order it made. */
function ReadBox({ order }: { order: OrderCard }) {
  const t = useText();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const canReview = useCan("orders.review");
  const treatAsPo = useMutation({
    mutationFn: () => apiFetch(`/orders/${order.id}/treat-as-po`, { method: "POST" }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["mailbox"] });
      void queryClient.invalidateQueries({ queryKey: ["orders"] });
    },
  });
  if (order.status === "NOT_PO") {
    return (
      <div className="fmail-box grey">
        <div className="fmail-box-title"><AgentBadge agent="order" /> {t("The Order agent decided this email is not a PO.")}</div>
        {canReview ? (
          <button type="button" className="button button-small" disabled={treatAsPo.isPending} onClick={() => treatAsPo.mutate()}>
            {t("This is a PO, read it")}
          </button>
        ) : null}
        {treatAsPo.isError ? <p className="fmail-status red" role="alert">{t("Could not send it for reading. Try again.")}</p> : null}
      </div>
    );
  }
  return (
    <div className="fmail-box blue" data-testid="mail-read-box">
      <div className="fmail-box-title">
        <span><AgentBadge agent="order" /> {t("What the Order agent read from this email")}</span>
        <button type="button" className="button button-small" onClick={() => navigate(`/orders/${order.id}`)}>{t("Open")} {order.order_number} <Icon name="chevron-right" size={14} /></button>
      </div>
      <table className="fmail-table">
        <thead><tr><th>{t("PO no.")}</th><th>{t("Part")}</th><th>{t("Rev")}</th><th>{t("Qty")}</th><th>{t("Unit price")}</th><th>{t("Due date")}</th></tr></thead>
        <tbody>
          {order.lines.length ? order.lines.map((line) => (
            <tr key={line.line_number}>
              <td>{order.po_number ?? "—"}{order.po_revision ? ` (${order.po_revision})` : ""}</td>
              <td>{line.part_number ?? "—"}</td><td>{line.revision ?? "—"}</td>
              <td>{formatNumber(line.quantity)}</td>
              <td>{line.unit_price === null ? "—" : formatMoney(line.unit_price)}</td>
              <td>{formatDate(order.due_date)}</td>
            </tr>
          )) : (
            <tr><td>{order.po_number ?? "—"}</td><td colSpan={5} className="fmail-muted">{t("No lines read yet.")}</td></tr>
          )}
        </tbody>
      </table>
      <p className="fmail-muted">
        {order.customer_name ?? t("Customer not matched yet")} · {t("Read")} {formatDateTime(order.read_at)} · {t("Status")}: <OrderStatusBadge state={order.status} />
        {order.promised_date ? ` · ${t("Promised")} ${formatDate(order.promised_date)}` : ""}
      </p>
    </div>
  );
}
