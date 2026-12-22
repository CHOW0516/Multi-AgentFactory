import { ApiError, registerMock } from "../../api/client";
import type { CustomerReplyOut, FieldCorrection } from "../../api/types";
import {
  customerMessages, fieldsByOrder, findOrder, materialStatusFor, mockFixtureOrder, orders, planOptionsFor,
  timelineFor, users, withMockProgress,
} from "../../components/mock-data";
import { PROGRESS_FIXTURES, type ProgressFixtureName } from "./fixtures";

function orderOr404(orderId: string) {
  if (orderId.startsWith("fixture-")) {
    const key = orderId.slice("fixture-".length) as ProgressFixtureName;
    if (key in PROGRESS_FIXTURES) return mockFixtureOrder(key);
  }
  const order = findOrder(orderId);
  if (!order) throw new ApiError(404, "Order not found");
  return order;
}

registerMock("GET", "/orders/:orderId", ({ params }) => {
  const order = orderOr404(params.orderId);
  return order.progress ? order : withMockProgress(order);
});
registerMock("GET", "/orders/:orderId/fields", ({ params }) => {
  const order = orderOr404(params.orderId);
  return fieldsByOrder[order.id] ?? fieldsByOrder[orders[0].id] ?? [];
});
registerMock("GET", "/orders/:orderId/design/drawings", () => []);
registerMock("GET", "/orders/:orderId/design", () => null);
registerMock("GET", "/orders/:orderId/design/reuse/matches", () => []);
registerMock("GET", "/orders/:orderId/material-status", ({ params }) => materialStatusFor(orderOr404(params.orderId).id));
registerMock("POST", "/orders/:orderId/retry", ({ params }) => {
  const order = orderOr404(params.orderId);
  order.status = "RECHECKING";
  return withMockProgress(order);
});
registerMock("POST", "/orders/:orderId/cancel", ({ params }) => {
  const order = orderOr404(params.orderId);
  order.status = "CANCELLED";
  return withMockProgress(order);
});
registerMock("POST", "/orders/:orderId/release-intake", ({ params }) => {
  const order = orderOr404(params.orderId);
  order.status = "RECEIVED";
  return withMockProgress(order);
});
registerMock("POST", "/orders/:orderId/customer-answer", ({ params, body }) => {
  const order = orderOr404(params.orderId);
  order.status = (body as { accepted?: boolean })?.accepted ? "RECHECKING" : "CANCELLED";
  return withMockProgress(order);
});
registerMock("PATCH", "/orders/:orderId/fields", ({ params, body }) => {
  const fields = fieldsByOrder[params.orderId] ?? [];
  for (const correction of body as FieldCorrection[]) {
    const field = fields.find((candidate) => candidate.id === correction.field_id);
    if (field) Object.assign(field, { corrected_value: correction.corrected_value, corrected_by: users[3].id });
  }
  return fields;
});
registerMock("POST", "/orders/:orderId/fields/review", ({ params, body }) => {
  const order = orderOr404(params.orderId);
  for (const correction of (body as { corrections: FieldCorrection[] }).corrections) {
    const field = fieldsByOrder[order.id]?.find(candidate => candidate.id === correction.field_id);
    if (field) Object.assign(field, { corrected_value: correction.corrected_value, corrected_by: users[3].id });
  }
  order.status = "VERIFIED";
  for (const field of fieldsByOrder[order.id] ?? []) field.needs_check = false;
  return order;
});
registerMock("GET", "/orders/:orderId/timeline", ({ params }) => timelineFor(orderOr404(params.orderId)));
registerMock("GET", "/orders/:orderId/plan-options", ({ params }) => {
  const order = orderOr404(params.orderId);
  const planned = ["PLANNED", "WAITING_APPROVAL", "RECHECKING", "CONFIRMED", "REPLY_DRAFTED", "CUSTOMER_REPLIED", "IN_PRODUCTION", "COMPLETED", "REPLAN_NEEDED"];
  if (!planned.includes(order.status)) throw new ApiError(404, "No plan yet");
  return planOptionsFor(order);
});
registerMock("GET", "/orders/:orderId/customer-message", ({ params }) => {
  const order = orderOr404(params.orderId);
  if (!customerMessages[order.id] && ["REPLY_DRAFTED", "CUSTOMER_REPLIED", "IN_PRODUCTION", "COMPLETED"].includes(order.status)) {
    customerMessages[order.id] = {
      id: `cm000000${order.id.slice(8)}`, order_id: order.id, plan_option_id: null, subject: `Re: Purchase order ${order.po_number}`,
      draft_text: `Dear ${order.customer_name},\n\nWe confirm PO ${order.po_number} for delivery on ${order.due_date}.\n\nBest regards,\nMei, Sales`,
      status: order.status === "REPLY_DRAFTED" ? "draft" : "sent_by_sales", sent_at: order.status === "REPLY_DRAFTED" ? null : order.created_at,
      send_to: "purchasing@example.test", can_send_by_gmail: true, requires_gmail: true,
    };
  }
  const message = customerMessages[order.id];
  if (!message) throw new ApiError(404, "No customer message");
  return message;
});
registerMock("PATCH", "/orders/:orderId/customer-message", ({ params, body }) => {
  const message = customerMessages[params.orderId];
  const edit = body as { message_id: string; opening: string; closing: string };
  if (!message || message.status !== "draft" || message.id !== edit.message_id) throw new ApiError(409, "Draft changed");
  const facts = message.draft_text.split("\n\n").at(-2);
  return customerMessages[params.orderId] = { ...message, id: crypto.randomUUID(),
    draft_text: [edit.opening.trim(), facts, edit.closing.trim()].join("\n\n") };
});
registerMock("POST", "/orders/:orderId/customer-message/send", ({ params }) => {
  const order = orderOr404(params.orderId);
  const message = customerMessages[order.id];
  if (message) Object.assign(message, { status: "sent_by_gmail", sent_at: new Date().toISOString() });
  order.status = "CUSTOMER_REPLIED";
  return message;
});
registerMock("POST", "/orders/:orderId/customer-message/sent", ({ params }) => {
  const order = orderOr404(params.orderId);
  const message = customerMessages[order.id];
  if (message) Object.assign(message, { status: "sent_by_sales", sent_at: new Date().toISOString() });
  order.status = "CUSTOMER_REPLIED";
  return message;
});

const customerReplies: Record<string, CustomerReplyOut[]> = {};
registerMock("GET", "/orders/:orderId/customer-replies", ({ params }) => {
  const order = orderOr404(params.orderId);
  if (!customerReplies[order.id] && order.status === "WAITING_CUSTOMER") {
    customerReplies[order.id] = [{
      id: `cr000000${order.id.slice(8)}`, order_id: order.id, created_at: new Date().toISOString(),
      sender: "purchasing@customer.example", subject: `Re: Purchase order ${order.po_number}`,
      body: "Hello,\n\nThe new date works for us, please go ahead.\n\nRegards,\nPurchasing",
      verdict: "accepts", confidence: 0.94, quote: "The new date works for us, please go ahead.",
      status: "open", handled_at: null,
    }];
  }
  return customerReplies[order.id] ?? [];
});
registerMock("POST", "/customer-replies/:replyId/handle", ({ params, body }) => {
  const action = (body as { action: "accept" | "reject" | "ignore" }).action;
  const reply = Object.values(customerReplies).flat().find((candidate) => candidate.id === params.replyId);
  if (!reply) throw new ApiError(404, "Reply not found");
  if (reply.status !== "open") throw new ApiError(409, "This reply was already handled");
  reply.status = action === "accept" ? "accepted" : action === "reject" ? "rejected" : "ignored";
  reply.handled_at = new Date().toISOString();
  const order = orderOr404(reply.order_id);
  if (action === "accept") order.status = "RECHECKING";
  if (action === "reject") order.status = "CANCELLED";
  return reply;
});
registerMock("GET", "/orders/:orderId/fulfilment", ({ params }) => {
  const order = orderOr404(params.orderId);
  const done = order.status === "COMPLETED";
  return {
    status: order.status, material_recorded: done, checks: [], deliveries: [],
    lines: order.lines.map((line) => ({
      order_line_id: line.id, line_number: line.line_number, part_number: line.part_number_text, revision: line.revision_text,
      ordered: line.quantity, good: done ? line.quantity : "0", rejected: "0", delivered: done ? line.quantity : "0",
    })),
  };
});
