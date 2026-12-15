import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { emitMockEvent, registerMock } from "../../src/api/client";
import type { AiImpactOut, HuddleOut, MachineOverview } from "../../src/api/types";
import { ChatPanel } from "../../src/global/chat/ChatPanel";
import { QuickChat } from "../../src/global/chat/QuickChat";
import type { ChatEntry } from "../../src/global/chat/threads";
import { HuddlePanel } from "../../src/pages/agent-map/HuddlePanel";
import { AiImpactCard } from "../../src/pages/dashboards/AiImpactCard";
import { MachineDrawer } from "../../src/pages/factory-floor/MachineDrawer";
import type { ActionProposal } from "../../src/pages/approvals/proposal-types";
import { logInAs, renderPage } from "./helpers";

vi.mock("../../src/api/client", async (importOriginal) => (await import("./mock-api")).mockedClient(importOriginal));

const PROPOSAL_1: ActionProposal = {
  id: "prop-1",
  requester_id: "mgr-1",
  decided_by: null,
  created_at: "2026-12-11T09:00:00Z",
  kind: "confirm_fields",
  status: "pending",
  target_label: "SO-2026-0001",
  bundle_id: "bundle-1",
  change: { status_before: "NEEDS_FIELD_CHECK" },
  result: null,
};

const PROPOSAL_2: ActionProposal = {
  id: "prop-2",
  requester_id: "mgr-1",
  decided_by: null,
  created_at: "2026-12-11T09:00:01Z",
  kind: "calibrate_routing",
  status: "pending",
  target_label: "PART-100 (LATHE-01)",
  bundle_id: "bundle-1",
  source: "proactive",
  change: {
    part_number: "PART-100",
    machine_code: "LATHE-01",
    machine_type: "cnc_lathe",
    step_number: 1,
    cycle_before: "60",
    cycle_after: "72",
    setup_before: 10,
    setup_after: 18,
    note: "PLC drift +20%",
  },
  result: null,
};

const CHAT_ENTRIES: ChatEntry[] = [
  {
    id: "entry-live",
    kind: "turn",
    status: "running",
    position: 1,
    reply_position: null,
    created_at: "2026-12-11T09:00:00Z",
    finished_at: null,
    author_id: "mgr-1",
    author: "Manager",
    order_id: null,
    content: "Fix SO-2026-0001 and calibrate LATHE-01",
    answer: null,
    details: null,
    proposal: null,
  },
  {
    id: "entry-done",
    kind: "turn",
    status: "complete",
    position: 2,
    reply_position: 3,
    created_at: "2026-12-11T09:01:00Z",
    finished_at: "2026-12-11T09:01:05Z",
    author_id: "mgr-1",
    author: "Manager",
    order_id: null,
    content: "Draft bundle",
    answer: "Prepared 2 actions.",
    details: { tools: ["get_machine_performance", "propose_calibrate_routing"], bundle_id: "bundle-1" },
    proposal: PROPOSAL_1,
    proposals: [PROPOSAL_1, PROPOSAL_2],
  },
];

const QUICK_ENTRIES: ChatEntry[] = [{
  id: "turn-1",
  kind: "turn",
  status: "complete",
  position: 1,
  reply_position: 2,
  created_at: "2026-12-11T09:00:00Z",
  finished_at: "2026-12-11T09:00:03Z",
  author_id: "mgr-1",
  author: "Manager",
  order_id: null,
  content: "Confirm SO-2026-0001",
  answer: "Ready to confirm.",
  details: { tools: ["propose_confirm_fields"] },
  proposal: PROPOSAL_1,
  proposals: [PROPOSAL_1],
}];

const MACHINE_OVERVIEW: MachineOverview = {
  machine: {
    id: "m-1", code: "LATHE-01", name: "CNC Lathe 1", machine_type: "cnc_lathe",
    status: "running", floor_x: 0, floor_y: 0, running_kw: "12.0", idle_kw: "1.5",
  },
  telemetry: { source: "plc", state: "live", last_ok_at: "2026-12-11T09:00:00Z" },
  performance: {
    speed_ratio: 1.21,
    setup_overrun_minutes: 14.5,
    setup_p80_minutes: 22.0,
    micro_stop_rate: 0.042,
    sample_count: 8,
    observed_running_seconds: 28800,
    last_observed_at: "2026-12-11T08:50:00Z",
    drift_alert: true,
    summary: "21% slower than routing, +15 min avg setup/start delay (8 jobs)",
  },
  current_job: null,
  next_jobs: [],
  utilisation_today: 72,
  recent_events: [],
  maintenance_history: [],
};

const HUDDLES_DATA: HuddleOut[] = [{
  id: "h-1",
  created_at: "2026-12-11T09:00:00Z",
  finished_at: "2026-12-11T09:01:00Z",
  reason: "LATHE-01 is unavailable: Spindle fault",
  status: "done",
  orders: [{ order_id: "o-1", order_number: "SO-1" }, { order_id: "o-2", order_number: "SO-2" }],
  views: {
    planning: { facts: { "o-1": ["A"], "o-2": ["A", "B"] }, view: null, failed: false },
    material: { facts: {}, view: "Stock OK", failed: false },
    order: { facts: {}, view: "Protect SO-1", failed: false },
  },
  picks: { "o-1": { option_id: "p-1", reason: "Morning" }, "o-2": { option_id: "p-2", reason: "Afternoon" } },
  summary: "Resolved LATHE-02 overlap.",
  rounds: [
    { round: 1, picks: {}, summary: "R1", conflicts: ["Machine conflict on LATHE-02"], verified: false, maintenance_notes: ["Repair ETA 2.0h"] },
    { round: 2, picks: {}, summary: "R2", conflicts: [], verified: true },
  ],
}];

const IMPACT_DATA: AiImpactOut = {
  chat_turns_total: 25,
  avg_latency_ms: 4200,
  total_cost_usd: 0.31,
  avg_cost_per_turn_usd: 0.012,
  compacted_threads: 3,
  auto_rippled_shifts: 5,
  verified_huddles: 2,
  huddles_resolved_conflicts: 1,
  plc_profiles_learned: 6,
  plc_drift_alerts: 1,
  factory_memories_count: 8,
};

const decideBundle = vi.fn(() => [
  { ...PROPOSAL_1, status: "applied" },
  { ...PROPOSAL_2, status: "applied" },
]);
const applySpy = vi.fn(() => ({ ...PROPOSAL_1, status: "applied" }));

// Register test mocks before lazy loadMocks() runs so first-match routing picks them.
registerMock("GET", "/chat/threads/thread-1/messages", () => ({ entries: CHAT_ENTRIES, before: null }));
registerMock("PATCH", "/chat/threads/thread-1/read", () => ({}));
registerMock("POST", "/action-proposals/bundles/bundle-1/decision", decideBundle);
registerMock("GET", "/guide/problems", () => []);
registerMock("POST", "/chat/threads", () => ({
  id: "quick-t1", kind: "private", title: "New chat", customer: null, updated_at: "2026-12-11T09:00:00Z", unread: false,
}));
registerMock("POST", "/chat", () => ({ id: "turn-1", request_id: "req-1" }));
registerMock("GET", "/chat/threads/quick-t1/messages", () => ({ entries: QUICK_ENTRIES, before: null }));
registerMock("POST", "/action-proposals/prop-1/decision", applySpy);
registerMock("GET", "/machines/m-1/overview", () => MACHINE_OVERVIEW);
registerMock("GET", "/huddles", () => HUDDLES_DATA);
registerMock("GET", "/dashboard/ai-impact", () => IMPACT_DATA);

describe("competition upgrades UX", () => {
  beforeEach(() => {
    decideBundle.mockClear();
    applySpy.mockClear();
    logInAs("manager");
  });

  it("renders live tool steps, streaming tokens, tool disclosure, and multi-proposal bundles in ChatPanel", async () => {
    renderPage(<ChatPanel threadId="thread-1" />);
    expect(await screen.findByText("Prepared 2 actions.")).toBeInTheDocument();
    expect(screen.getByTestId("chat-tools-used")).toBeInTheDocument();
    expect(screen.getByTestId("chat-proposal-bundle")).toBeInTheDocument();
    expect(screen.getByText("60 s → 72 s")).toBeInTheDocument();

    act(() => {
      emitMockEvent({
        type: "chat_progress",
        at: new Date().toISOString(),
        data: {
          thread_id: "thread-1",
          entry_id: "entry-live",
          phase: "tool_start",
          tool: "get_plc_status",
          label: "Reading live OpenPLC telemetry",
        },
      });
      emitMockEvent({
        type: "chat_progress",
        at: new Date().toISOString(),
        data: {
          thread_id: "thread-1",
          entry_id: "entry-live",
          phase: "token_delta",
          delta: "Live streamed reply...",
        },
      });
    });
    expect(await screen.findByText(/Reading live OpenPLC telemetry/)).toBeInTheDocument();
    expect(await screen.findByText("Live streamed reply...")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("chat-bundle-approve-all"));
    await waitFor(() => expect(decideBundle).toHaveBeenCalledTimes(1));
  });

  it("renders one-tap Apply proposal cards directly inside QuickChat", async () => {
    const ref = { current: null };
    renderPage(<QuickChat launcher={ref} onOpen={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: /Ping/i }));
    const box = await screen.findByRole("textbox", { name: "Message" });
    fireEvent.change(box, { target: { value: "Confirm SO-2026-0001" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(await screen.findByTestId("quick-chat-proposals")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("chat-proposal-apply"));
    await waitFor(() => expect(applySpy).toHaveBeenCalledTimes(1));
  });

  it("displays PLC speed and setup profile card in MachineDrawer when learned", async () => {
    renderPage(
      <MachineDrawer
        machine={{
          id: "m-1", code: "LATHE-01", name: "CNC Lathe 1", machine_type: "cnc_lathe",
          status: "running", floor_x: 0, floor_y: 0, current_order_number: null, part_count: 40, utilisation_today: 72,
          telemetry: MACHINE_OVERVIEW.telemetry,
        }}
        onLocate={() => undefined}
        onClose={() => undefined}
      />,
    );
    expect(await screen.findByTestId("machine-plc-performance")).toBeInTheDocument();
    expect(screen.getByText("72%")).toBeInTheDocument();
    expect(screen.getByLabelText("Machine utilisation")).toHaveAttribute("max", "100");
    expect(screen.getByText("1.21×")).toBeInTheDocument();
    expect(screen.getByText("Drift alert")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ask Ping to calibrate routing" })).toBeInTheDocument();
  });

  it("shows CP-SAT Round 2 verification badge in HuddlePanel and metrics in AiImpactCard", async () => {
    renderPage(<>
      <HuddlePanel onSpeak={() => undefined} />
      <AiImpactCard />
    </>);

    expect(await screen.findByTestId("huddle-verification-badge")).toHaveTextContent("CP-SAT verified (resolved in Round 2)");
    expect(await screen.findByTestId("ai-impact-card")).toBeInTheDocument();
    expect(screen.getByText("1 conflict(s) resolved in Round 2")).toBeInTheDocument();
  });
});
