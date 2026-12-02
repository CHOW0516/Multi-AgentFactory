import { ApiError, registerMock } from "../../api/client";
import type { AgentName, AgentSummary, HuddleOut, OrderSummary, Page } from "../../api/types";
import { demoAgents, demoInProgress, demoMessageLog, demoOrders } from "../../figures/demo-events";
import { eventToMessage } from "./model";

const scopes: Partial<Record<AgentName, string>> = {
  orchestrator: "Coordinates orders, agent tasks, and manager approvals.",
  order: "Reads purchase orders, validates the extracted fields, and drafts customer replies.",
  material: "Checks material availability, manages stock holds, and raises purchase requests.",
  planning: "Builds capacity-aware schedules and compares plan options.",
  plc: "Reads machine signals from the PLC over Modbus TCP (read-only) and reports them to Monitoring.",
  monitoring: "Follows shop status and escalates production changes.",
  maintenance: "Records downtime and coordinates machine availability.",
  simulator: "Produces demo purchase orders and machine events (demo mode only; outside the hierarchy).",
};

const parents: Partial<Record<AgentName, AgentName | null>> = {
  orchestrator: null,
  order: "orchestrator",
  material: "orchestrator",
  planning: "orchestrator",
  plc: "orchestrator",
  monitoring: "plc",
  maintenance: "plc",
  simulator: null,
};

function summary(name: AgentName): AgentSummary {
  const messages = demoMessageLog().filter((message) => message.from_agent === name || message.to_agent === name);
  const midnight = new Date().setHours(0, 0, 0, 0);
  const today = messages.filter((message) => Date.parse(message.sent_at) >= midnight && message.type === "result" &&
    (name === "orchestrator" || message.from_agent === name));
  const failures = today.filter((message) => message.status === "failed").length;
  return {
    name, parent: parents[name] ?? null, job_scope: scopes[name] ?? "", uses_llm: name === "order" || name === "orchestrator" || name === "planning",
    queue_depth: 0, in_progress: demoInProgress(name), dead_letter_count: failures,
    success_rate_today: today.length ? (today.length - failures) / today.length : 0,
    average_latency_ms: today.length ? today.reduce((sum, row) => sum + (row.latency_ms ?? 0), 0) / today.length : 0,
    tokens_today: today.reduce((sum, row) => sum + row.tokens_in + row.tokens_out, 0),
    cost_today_usd: today.reduce((sum, row) => sum + row.cost_usd, 0),
    last_seen: messages.at(-1)?.sent_at ?? null,
  };
}

function demoHuddle(): HuddleOut {
  const [first, second] = demoOrders;
  return {
    id: "demo-huddle", created_at: new Date(Date.now() - 20 * 60_000).toISOString(), finished_at: new Date(Date.now() - 19 * 60_000).toISOString(),
    reason: "MILL-02 is unavailable: spindle fault", status: "done", summary: "Keep the earlier due date on time and move the other order by a day.",
    orders: [first, second].map((order) => ({ order_id: order.id, order_number: order.order_number })),
    views: {
      planning: { facts: { [first.id]: ["A: overtime, finishes 01 Dec, 4 h overtime", "B: delay, finishes 03 Dec"], [second.id]: ["A: delay, finishes 04 Dec"] }, view: null, failed: false },
      material: { facts: { [first.id]: ["all material is in stock or held"] }, view: "Both orders have their material held, so either option works for me.", failed: false },
      quality: { facts: { [second.id]: ["part P-210 failed 2 inspection(s) on other orders in 30 days"] }, view: "Watch P-210 on the second order; overtime rush could add scrap.", failed: false },
      order: { facts: {}, view: "The first order is for our biggest customer and is due first.", failed: false },
    },
    picks: { [first.id]: { option_id: "demo-option", reason: "Overtime keeps the biggest customer on time." } },
  };
}

let installed = false;

export function installAgentMocks() {
  if (installed) return;
  installed = true;
  registerMock("GET", "/agents", () => (["orchestrator", ...demoAgents] as const).map(summary));
  registerMock("GET", "/agents/:name", ({ params }) => {
    if (!Object.hasOwn(scopes, params.name)) throw new ApiError(404, "Agent not found");
    return summary(params.name as AgentName);
  });
  registerMock("GET", "/agents/:name/messages", ({ params }) => {
    if (!Object.hasOwn(scopes, params.name)) throw new ApiError(404, "Agent not found");
    return demoMessageLog().filter((message) => message.from_agent === params.name || message.to_agent === params.name)
      .sort((left, right) => Date.parse(right.sent_at) - Date.parse(left.sent_at)).slice(0, 50).map(eventToMessage);
  });
  registerMock("GET", "/huddles", ({ query }) => {
    const orderId = query.get("order_id");
    return orderId && !demoHuddle().orders.some((order) => order.order_id === orderId) ? [] : [demoHuddle()];
  });
  registerMock("GET", "/orders/:id/messages", ({ params }) =>
    demoMessageLog().filter((message) => message.order_id === params.id).map(eventToMessage));

  const orderMocks = import.meta.glob("../orders/mocks.ts");
  if (!Object.keys(orderMocks).length) {
    registerMock("GET", "/orders", (): Page<OrderSummary> => ({
      items: demoOrders, total: demoOrders.length, page: 1, page_size: 100,
    }));
  }
}
