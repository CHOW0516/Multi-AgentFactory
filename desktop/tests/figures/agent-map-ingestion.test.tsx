import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { Profiler, StrictMode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emitMockEvent } from "../../src/api/client";
import type { AgentMessageEventData, AgentName, AgentSummary } from "../../src/api/types";
import { AgentMap } from "../../src/pages/agent-map/AgentMap";
import {
  createTrafficBuffer, ingestTraffic, MAX_RATE_BUCKETS, MAX_RECENT_MESSAGES, MAX_SEEN_MESSAGES,
  RATE_BUCKET_MS, RATE_WINDOW_MS, snapshotTraffic, TRAFFIC_FLUSH_MS,
} from "../../src/pages/agent-map/model";
import { useAuthStore } from "../../src/shell/auth-store";

const AGENT_NAMES: AgentName[] = [
  "orchestrator", "order", "material", "planning", "quality", "monitoring", "maintenance",
];

const agentSummaries: AgentSummary[] = AGENT_NAMES.map((name) => ({
  name,
  job_scope: `Handles ${name} tasks.`,
  uses_llm: name === "orchestrator" || name === "order",
  queue_depth: 0,
  in_progress: 0,
  success_rate_today: 1,
  average_latency_ms: 40,
  tokens_today: 0,
  cost_today_usd: 0,
  dead_letter_count: 0,
  last_seen: null,
}));

function makeEventData(
  id: string,
  {
    agent = "planning",
    type = "task",
    failed = false,
    sentAt = new Date().toISOString(),
    action = "plan_order",
  }: { agent?: AgentName; type?: "task" | "result"; failed?: boolean; sentAt?: string; action?: string } = {},
): AgentMessageEventData {
  return {
    message_id: id,
    correlation_id: `corr-${id}`,
    order_id: null,
    type,
    from_agent: type === "task" ? "orchestrator" : agent,
    to_agent: type === "task" ? agent : "orchestrator",
    action,
    payload: {},
    status: type === "result" ? (failed ? "failed" : "ok") : null,
    notes: null,
    attempt: 1,
    in_reply_to: null,
    reply_by: null,
    sent_at: sentAt,
    latency_ms: type === "result" ? 20 : null,
    tokens_in: 0,
    tokens_out: 0,
    cost_usd: 0,
  };
}

function metricValue(label: string): string {
  const term = screen.getByText(label);
  return term.nextElementSibling?.textContent?.trim() ?? "";
}

describe("traffic ingestion buffer", () => {
  it("deduplicates by message_id, preserves arrival order, and caps recent history at 150", () => {
    const base = new Date(2026, 10, 29, 10, 0, 0).getTime();
    const buffer = createTrafficBuffer(base);

    for (let i = 0; i < 180; i++) {
      const msg = makeEventData(`m-${i}`, {
        type: i % 2 === 0 ? "task" : "result",
        failed: i % 20 === 1,
        sentAt: new Date(base + i * 10).toISOString(),
      });
      expect(ingestTraffic(buffer, msg, base + i * 10)).toBe(true);
      expect(ingestTraffic(buffer, msg, base + i * 10)).toBe(false);
    }

    const snap = snapshotTraffic(buffer, base + 2_000);
    expect(snap.recent).toHaveLength(MAX_RECENT_MESSAGES);
    expect(snap.recent[0].message_id).toBe("m-30");
    expect(snap.recent.at(-1)?.message_id).toBe("m-179");
    expect(snap.rate).toBe(180);
    expect(snap.failed).toBe(9);
  });

  it("enforces mount-local 60s rate decay, local-day failure rollover, and referential stability when unchanged", () => {
    const dayOne = new Date(2026, 10, 29, 23, 59, 30).getTime();
    const buffer = createTrafficBuffer(dayOne);

    // Previous-day failure is excluded from today's counter.
    ingestTraffic(buffer, makeEventData("old-fail", {
      type: "result", failed: true, sentAt: new Date(dayOne - 24 * 60 * 60 * 1000).toISOString(),
    }), dayOne);
    // Current-day failure with valid timestamp and invalid timestamp fallback.
    ingestTraffic(buffer, makeEventData("today-fail", {
      type: "result", failed: true, sentAt: new Date(dayOne).toISOString(),
    }), dayOne);
    ingestTraffic(buffer, makeEventData("fallback-ok", {
      type: "task", sentAt: "not-a-date",
    }), dayOne);

    const first = snapshotTraffic(buffer, dayOne);
    expect(first.rate).toBe(2);
    expect(first.failed).toBe(1);

    // Unchanged poll returns the exact previous snapshot reference.
    const unchanged = snapshotTraffic(buffer, dayOne + 5_000, first);
    expect(unchanged).toBe(first);

    // After 61 seconds (past midnight), rate decays to 0 and today's failures reset while recent ref stays stable.
    const nextDay = dayOne + 61_000;
    const decayed = snapshotTraffic(buffer, nextDay, first);
    expect(decayed.rate).toBe(0);
    expect(decayed.failed).toBe(0);
    expect(decayed.recent).toBe(first.recent);
  });

  it("counts >20,000 unique messages per minute without truncation, bounds buckets/seen memory, deduplicates, and expires accurately", () => {
    const start = new Date(2026, 10, 29, 12, 0, 0).getTime();
    const buffer = createTrafficBuffer(start);

    // Wave 1 at t=0: 10,000 unique messages (100 failures) plus duplicates.
    const wave1Iso = new Date(start).toISOString();
    for (let i = 0; i < 10_000; i++) {
      expect(ingestTraffic(buffer, makeEventData(`w1-${i}`, {
        type: i % 100 === 0 ? "result" : "task",
        failed: i % 100 === 0,
        sentAt: wave1Iso,
      }), start)).toBe(true);
    }
    expect(ingestTraffic(buffer, makeEventData("w1-5000", { type: "result", failed: true, sentAt: wave1Iso }), start)).toBe(false);

    // Wave 2 at t=30s: 10,500 unique messages (including a slightly future timestamp) plus duplicates.
    const mid = start + 30_000;
    const wave2Iso = new Date(mid).toISOString();
    for (let i = 0; i < 10_500; i++) {
      const sentAt = i === 10_499 ? new Date(mid + 10_000).toISOString() : wave2Iso;
      expect(ingestTraffic(buffer, makeEventData(`w2-${i}`, {
        type: i % 100 === 0 ? "result" : "task",
        failed: i % 100 === 0,
        sentAt,
      }), mid)).toBe(true);
    }
    expect(ingestTraffic(buffer, makeEventData("w2-10499", { sentAt: wave2Iso }), mid)).toBe(false);
    // Still within the 20,000-ID dedup window from Wave 1 (w1-9999 was #9,999 of 20,500 -> 10,501 ago).
    expect(ingestTraffic(buffer, makeEventData("w1-9999", { sentAt: wave2Iso }), mid)).toBe(false);

    const peak = snapshotTraffic(buffer, mid);
    expect(peak.rate).toBe(20_500);
    expect(peak.failed).toBe(205);
    expect(buffer.seen.size).toBe(MAX_SEEN_MESSAGES);
    expect(buffer.recent.length).toBe(MAX_RECENT_MESSAGES);
    expect(buffer.minuteBuckets.size).toBeLessThanOrEqual(MAX_RATE_BUCKETS);

    // After 60s + bucket precision from Wave 1, Wave 1 expires while Wave 2 remains.
    const afterWave1 = snapshotTraffic(buffer, start + RATE_WINDOW_MS + RATE_BUCKET_MS, peak);
    expect(afterWave1.rate).toBe(10_500);
    expect(afterWave1.failed).toBe(205);

    // After 60s + bucket precision from Wave 2, all buckets expire cleanly.
    const afterWave2 = snapshotTraffic(buffer, mid + RATE_WINDOW_MS + RATE_BUCKET_MS, afterWave1);
    expect(afterWave2.rate).toBe(0);
    expect(afterWave2.failed).toBe(205);
    expect(buffer.minuteBuckets.size).toBe(0);
  });
});

describe("AgentMap batched ingestion", () => {
  let client: QueryClient;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 29, 14, 0, 0));
    useAuthStore.setState({ token: null, user: null, ready: true });
    client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    vi.stubGlobal("fetch", vi.fn(async (input: string) => {
      const path = input.split("/api")[1].split("?")[0];
      if (path === "/agents") return Response.json(agentSummaries);
      if (path === "/health") return Response.json({ status: "ok", database: true, app_mode: "production" });
      if (path === "/orders") return Response.json({ items: [], total: 0, page: 1, page_size: 100 });
      if (path.endsWith("/messages")) return Response.json({ items: [], total: 0, page: 1, page_size: 50 });
      if (path.startsWith("/agents/")) return Response.json(agentSummaries.find((entry) => entry.name === path.split("/")[2]) ?? agentSummaries[0]);
      return Response.json([]);
    }));
  });

  afterEach(() => {
    client.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function mountAgentMap({ strict = false }: { strict?: boolean } = {}) {
    let commits = 0;
    const content = (
      <Profiler id="agent-map" onRender={() => { commits++; }}>
        <QueryClientProvider client={client}>
          <MemoryRouter>
            <AgentMap />
          </MemoryRouter>
        </QueryClientProvider>
      </Profiler>
    );
    const view = render(strict ? <StrictMode>{content}</StrictMode> : content);
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    commits = 0;
    return { ...view, getCommits: () => commits, resetCommits: () => { commits = 0; } };
  }

  it("coalesces a 60-message burst (with duplicates) into bounded React commits under StrictMode", async () => {
    const { getCommits } = await mountAgentMap({ strict: true });

    // Deliver 60 unique messages (plus 10 duplicates) across 200 ms.
    for (let i = 0; i < 60; i++) {
      const data = makeEventData(`burst-${i}`, {
        agent: i % 2 === 0 ? "planning" : "order",
        type: i % 2 === 0 ? "task" : "result",
        failed: i % 2 === 1 && i % 10 === 9,
      });
      act(() => {
        emitMockEvent({ type: "agent_message", at: data.sent_at, data });
        if (i < 10) emitMockEvent({ type: "agent_message", at: data.sent_at, data });
      });
      if (i % 15 === 14) {
        act(() => { vi.advanceTimersByTime(50); });
      }
    }

    act(() => { vi.advanceTimersByTime(TRAFFIC_FLUSH_MS + 20); });

    expect(metricValue("Messages / min")).toBe("60");
    expect(metricValue("Failures observed today")).toBe("6");
    // Leading flush + <= 2 trailing window flushes, vastly below 60 per-message commits.
    expect(getCommits()).toBeLessThanOrEqual(4);
  });

  it("preserves inspector live message updates and deduplication across coalesced flushes", async () => {
    await mountAgentMap();

    fireEvent.click(screen.getByRole("button", { name: "Planning station" }));
    await act(async () => { await Promise.resolve(); });
    const inspector = screen.getByRole("dialog", { name: "Planning" });

    const first = makeEventData("plan-1", { agent: "planning", type: "task", action: "schedule_batch_one" });
    const second = makeEventData("plan-2", { agent: "planning", type: "result", action: "schedule_batch_two" });
    act(() => {
      emitMockEvent({ type: "agent_message", at: first.sent_at, data: first });
      emitMockEvent({ type: "agent_message", at: second.sent_at, data: second });
      emitMockEvent({ type: "agent_message", at: second.sent_at, data: second });
    });
    act(() => { vi.advanceTimersByTime(TRAFFIC_FLUSH_MS + 10); });

    const currentTasks = within(inspector).getByRole("heading", { name: "Current tasks" }).closest("section")!;
    const lastMessages = within(inspector).getByRole("heading", { name: "Last 50 messages" }).closest("section")!;
    expect(within(currentTasks).getByText("schedule batch one")).toBeInTheDocument();
    expect(within(lastMessages).getAllByText("schedule batch one")).toHaveLength(1);
    expect(within(lastMessages).getAllByText("schedule batch two")).toHaveLength(1);
  });

  it("preserves reduced-motion static parcel rendering with bounded commits during bursts", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    const { container, getCommits } = await mountAgentMap();

    for (let i = 0; i < 40; i++) {
      const data = makeEventData(`rm-${i}`, {
        agent: i === 39 ? "quality" : "planning",
        type: "task",
      });
      act(() => { emitMockEvent({ type: "agent_message", at: data.sent_at, data }); });
    }
    act(() => { vi.advanceTimersByTime(TRAFFIC_FLUSH_MS + 10); });

    expect(metricValue("Messages / min")).toBe("40");
    expect(getCommits()).toBeLessThanOrEqual(3);
    const tokens = container.querySelectorAll('[data-testid="agent-token"]');
    expect(tokens).toHaveLength(1);
    expect(tokens[0]).toHaveAttribute("data-parcel", "rm-39");
    expect(tokens[0]).toHaveAttribute("data-rail", "quality");
  });

  it("defers React commits while hidden and flushes buffered counters when visible again", async () => {
    const { getCommits } = await mountAgentMap();
    let state: DocumentVisibilityState = "hidden";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => state);

    for (let i = 0; i < 25; i++) {
      const data = makeEventData(`hidden-${i}`, { type: "result", failed: i < 3 });
      act(() => { emitMockEvent({ type: "agent_message", at: data.sent_at, data }); });
    }
    act(() => { vi.advanceTimersByTime(TRAFFIC_FLUSH_MS * 3); });
    expect(getCommits()).toBe(0);

    state = "visible";
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(getCommits()).toBe(1);
    expect(metricValue("Messages / min")).toBe("25");
    expect(metricValue("Failures observed today")).toBe("3");
  });
});
