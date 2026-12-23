// Mock answers for Factory Mail (VITE_USE_MOCKS=true). Built from the shared mock orders.
import { registerMock } from "../../api/client";
import { orders } from "../../components/mock-data";
import type { ThreadSummary } from "./MailboxPage";

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

function summary(index: number, extra: Partial<ThreadSummary>): ThreadSummary {
  const order = orders[index];
  return {
    id: `mail-${index}`, subject: `PO ${order.po_number}`, sender: `${order.customer_name} <purchasing@example.invalid>`,
    recipient: null, snippet: `Please find attached our PO ${order.po_number}.`, last_at: hoursAgo(index * 5 + 1),
    last_from_us: false, message_count: 1, has_attachment: true, intake_error: false, send_failed: false, sent_count: 0, orders_created: 1,
    order: { id: order.id, order_number: order.order_number, status: order.status, customer_id: order.customer_id, customer_name: order.customer_name },
    reply: null, ...extra,
  };
}

const threads: ThreadSummary[] = [
  summary(0, { message_count: 2, sent_count: 1, last_from_us: true, snippet: "Thank you for your order. We confirm delivery…" }),
  summary(1, { subject: "Re: New delivery date", orders_created: 0, message_count: 3, sent_count: 1, has_attachment: false,
    reply: { verdict: "accepts", status: "open" }, snippet: "OK, the new date works for us." }),
  summary(2, {}),
  { ...summary(3, {}), id: "mail-not-po", orders_created: 0, subject: "December price list", sender: "newsletter@supplier.example",
    snippet: "Our new prices for steel bar…", has_attachment: false,
    order: { ...summary(3, {}).order!, status: "NOT_PO" } },
  { ...summary(4, {}), id: "mail-error", orders_created: 0, subject: "Scanned PO", order: null, intake_error: true, snippet: "" },
  summary(5, {}),
];

registerMock("POST", "/mailbox/sync", () => ({ ok: true }));
const junk: ThreadSummary[] = [
  { ...summary(3, {}), id: "mail-junk-1", orders_created: 0, order: null, has_attachment: false, subject: "Test PO", snippet: "",
    sender: "Someone <someone@example.invalid>", filtered: "Empty or test message with no order, question or file" },
  { ...summary(4, {}), id: "mail-junk-2", orders_created: 0, order: null, has_attachment: false, subject: "Invoice overdue",
    snippet: "Pay now to keep your account", sender: "Accounts <billing@example.invalid>", filtered: "Looks like a scam or phishing email" },
];
registerMock("GET", "/mailbox/threads", ({ query }) => ({ source: "gmail", threads: query.get("filtered") ? [...junk] : [...threads] }));
registerMock("POST", "/mailbox/messages/:id/restore", ({ params }) => {
  const index = junk.findIndex((item) => `${item.id}-in` === params.id);
  if (index >= 0) threads.push({ ...junk.splice(index, 1)[0], filtered: null });
  return { order_id: null };
});

registerMock("GET", "/mailbox/threads/:id", ({ params }) => {
  const thread = [...threads, ...junk].find((item) => item.id === params.id) ?? threads[0];
  const order = orders.find((item) => item.id === thread.order?.id) ?? orders[0];
  const line = order.lines[0];
  const messages: unknown[] = [{
    kind: "received", id: `${thread.id}-in`, at: hoursAgo(30), sender: thread.sender, subject: thread.subject,
    body: thread.id.startsWith("mail-junk") ? thread.snippet : `Hi,\n\nPlease find attached our PO ${order.po_number} for ${line.quantity} pcs of ${line.part_number_text} rev ${line.revision_text}.\n\nRegards,\nPurchasing`,
    intake_error: thread.intake_error ? "Message intake failed; Sales review required" : null, filtered: thread.filtered,
    attachments: thread.intake_error || thread.id.startsWith("mail-junk") ? [] : [{ id: "doc-1", name: `${order.po_number}.pdf`, url: "/emails/x/attachments/doc-1" }],
    order_ids: thread.order ? [order.id] : [], reply: null,
  }];
  if (thread.sent_count) {
    messages.push({ kind: "sent", id: `${thread.id}-out`, at: hoursAgo(26), recipient: "purchasing@example.invalid",
      subject: `Re: ${thread.subject}`, status: "sent", last_error: null, by: "Mei (Sales)", order_id: order.id,
      body: `Dear ${order.customer_name},\n\nThank you for PO ${order.po_number}. We confirm delivery on ${order.due_date}.\n\nBest regards,\nMei, Sales` });
  }
  if (thread.reply) {
    messages.push({ kind: "received", id: `${thread.id}-reply`, at: hoursAgo(2), sender: thread.sender, subject: thread.subject,
      body: "OK, the new date works for us.\n\nThanks", intake_error: null, attachments: [], order_ids: [],
      reply: { order_id: order.id, verdict: thread.reply.verdict, confidence: "0.93", quote: "the new date works for us", status: "open" } });
  }
  return {
    id: thread.id, subject: thread.subject, messages,
    orders: thread.order ? [{
      id: order.id, order_number: order.order_number, status: thread.order.status, po_number: order.po_number, po_revision: null,
      customer_name: order.customer_name, due_date: order.due_date, promised_date: null, read_at: hoursAgo(29),
      lines: order.lines.map((item) => ({ line_number: item.line_number, part_number: item.part_number_text,
        revision: item.revision_text, quantity: item.quantity, unit_price: item.unit_price })),
    }] : [],
  };
});

registerMock("POST", "/mailbox/messages/:kind/:id/translation", ({ query }) => ({
  text: query.get("language") === "ms" ? "(Terjemahan demo) Sila lihat PO kami yang dilampirkan." : "（演示译文）请查收附件中的采购订单。",
  shortened: false, numbers_match: true,
}));
