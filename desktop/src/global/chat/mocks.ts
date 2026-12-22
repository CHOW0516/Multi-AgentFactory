import { ApiError, registerMock } from "../../api/client";
import { approvals, findOrder, orders } from "../../components/mock-data";
import { useAuthStore } from "../../shell/auth-store";
import type { ChatEntry, ChatThread } from "./threads";

type MockThread = ChatThread & { orderId?: string; entries: ChatEntry[]; requests: Record<string, string> };
const inboxes = new Map<string, MockThread[]>();

function mockOrderThread(order: (typeof orders)[number], manager: boolean): MockThread {
  return {
    id: order.id, kind: "po", title: order.po_number ?? order.order_number,
    customer: manager ? order.customer_name : null, updated_at: order.created_at, unread: manager,
    orderId: order.id, requests: {}, entries: manager ? [{
      id: `receipt-${order.id}`, kind: "po_received", status: "complete", position: 1, reply_position: null,
      created_at: order.created_at, finished_at: null, author_id: null, author: null, order_id: order.id,
      content: null, answer: null, proposal: null, details: {
        po: order.po_number ?? "", customer: order.customer_name ?? "", revision: order.po_revision,
        order: order.order_number, due_date: order.due_date,
      },
    }] : [],
  };
}

function mockInbox() {
  const user = useAuthStore.getState().user;
  const key = `factory-mock-chat-${user?.id}-${user?.role}`;
  let threads = inboxes.get(key);
  if (!threads) {
    try { threads = JSON.parse(localStorage.getItem(key) ?? "null") as MockThread[] | null ?? undefined; }
    catch { /* The mock still works without browser storage. */ }
    threads ??= user?.role === "manager" ? orders.slice(0, 3).map((order) => mockOrderThread(order, true)) : [];
    inboxes.set(key, threads);
  }
  const inbox = threads;
  return {
    inbox,
    save() { try { localStorage.setItem(key, JSON.stringify(inbox)); } catch { /* In-memory demo. */ } },
  };
}

function getThread(inbox: MockThread[], id: string) {
  const thread = inbox.find((item) => item.id === id);
  if (!thread) throw new ApiError(404, "Conversation not found");
  return thread;
}

function threadSummary({ id, kind, title, customer, updated_at, unread, entries, orderId }: MockThread): ChatThread {
  const latest = entries.at(-1);
  return { id, kind: orderId ? "po" : kind, title, customer, updated_at, unread,
    order_id: orderId,
    order_number: orderId ? findOrder(orderId)?.order_number : undefined,
    last_message_at: latest
    ? (latest.answer && latest.finished_at) || latest.created_at : null };
}

registerMock("GET", "/chat/threads", () =>
  mockInbox().inbox.slice().sort((first, second) => second.updated_at.localeCompare(first.updated_at)).map(threadSummary));

registerMock("GET", "/chat/threads/related", ({ query }) => {
  const { inbox } = mockInbox();
  const proposal = query.get("proposal_id");
  const entry = proposal ? inbox.flatMap((thread) => thread.entries).find((item) => item.proposal?.id === proposal) : undefined;
  if (entry) return { thread_id: inbox.find((thread) => thread.entries.includes(entry))?.id, message_id: entry.id };
  const thread = inbox.find((item) => item.orderId === query.get("order_id"));
  return thread ? { thread_id: thread.id } : null;
});

function removePrivate(id?: string) {
  const account = mockInbox();
  const before = account.inbox.length;
  for (const thread of [...account.inbox]) {
    if (thread.kind === "private" && !thread.orderId && (!id || thread.id === id))
      account.inbox.splice(account.inbox.indexOf(thread), 1);
  }
  account.save();
  return { deleted: before - account.inbox.length };
}
registerMock("DELETE", "/chat/threads/:id", ({ params }) => removePrivate(params.id));
registerMock("DELETE", "/chat/threads", ({ query }) => query.get("confirm") === "true" && removePrivate());

registerMock("POST", "/chat/threads", ({ body }) => {
  const { order_id: orderId } = body as { order_id?: string };
  const account = mockInbox();
  const known = orderId && account.inbox.find((thread) => thread.orderId === orderId);
  if (known) return threadSummary(known);
  const order = orderId ? findOrder(orderId) : undefined;
  const thread: MockThread = order ? mockOrderThread(order, useAuthStore.getState().user?.role === "manager") : {
    id: crypto.randomUUID(), kind: "private", title: null, customer: null, updated_at: new Date().toISOString(),
    unread: false, requests: {}, entries: [],
  };
  account.inbox.push(thread);
  account.save();
  return threadSummary(thread);
});

registerMock("GET", "/chat/threads/:id/messages", ({ params, query }) => {
  const before = Number(query.get("before") ?? Infinity);
  const entries = getThread(mockInbox().inbox, params.id).entries.filter((entry) => entry.position < before);
  const page = entries.slice(-40);
  return { entries: page, before: entries.length > page.length ? page[0].position : null };
});

registerMock("PATCH", "/chat/threads/:id/read", ({ params }) => {
  const account = mockInbox();
  getThread(account.inbox, params.id).unread = false;
  account.save();
});

registerMock("POST", "/chat", ({ body }) => {
  const { message, request_id: requestId, thread_id: threadId } = body as
    { message: string; request_id: string; thread_id: string };
  const account = mockInbox();
  const thread = getThread(account.inbox, threadId);
  if (thread.requests[requestId]) return { id: thread.requests[requestId], request_id: requestId };
  const order = thread.orderId ? findOrder(thread.orderId) : undefined;
  const user = useAuthStore.getState().user;
  const now = new Date().toISOString();
  const position = (thread.entries.at(-1)?.reply_position ?? thread.entries.at(-1)?.position ?? 0) + 1;
  const entry: ChatEntry = {
    id: crypto.randomUUID(), kind: "turn", status: "complete", position, reply_position: position + 1,
    created_at: now, finished_at: now, author_id: user?.id ?? null, author: user?.name ?? null,
    order_id: order?.id ?? null, content: message, proposal: null,
    details: { tools: [order ? "get_order" : "get_kpis"] },
    answer: order ? `${order.order_number} for ${order.customer_name} is ${order.status.toLowerCase().replaceAll("_", " ")}.`
      : `${approvals.filter((item) => item.status === "waiting").length} approvals are waiting. Ask about a specific order for details.`,
  };
  thread.entries.push(entry);
  thread.requests[requestId] = entry.id;
  thread.title ??= message.slice(0, 96);
  thread.updated_at = now;
  thread.unread = true;
  account.save();
  return { id: entry.id, request_id: requestId };
});
