import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import type { AgentMessageEventData } from "../../src/api/types";
import { AgentBadge, messageSentence } from "../../src/components/AgentBadge";
import { currentActivity } from "../../src/pages/agent-map/model";

const now = Date.parse("2026-11-29T06:00:00Z");
function message(values: Partial<AgentMessageEventData>): AgentMessageEventData {
  return {
    message_id: crypto.randomUUID(), correlation_id: null, order_id: "order-1", type: "task", from_agent: "orchestrator",
    to_agent: "planning", action: "plan_order", payload: {}, status: null, notes: null, attempt: 1, in_reply_to: null,
    reply_by: null, sent_at: "2026-11-29T05:59:00Z", latency_ms: null, tokens_in: 0, tokens_out: 0, cost_usd: 0, ...values,
  };
}

describe("agent activity sentences", () => {
  it("uses the server sentence, else the action in words", () => {
    expect(messageSentence({ summary: "Planning SO-1", action: "plan_order" })).toBe("Planning SO-1");
    expect(messageSentence({ action: "event.machine.status_changed" })).toBe("Machine status changed");
  });

  it("shows an open task first, then a recent message, then nothing", () => {
    const task = message({ summary: "Planning SO-1" });
    expect(currentActivity([task], "planning", now)).toBe("Planning SO-1");
    const done = message({ type: "result", from_agent: "planning", to_agent: "orchestrator", in_reply_to: task.message_id,
      summary: "Made 2 plan options for SO-1", sent_at: "2026-11-29T05:59:30Z" });
    expect(currentActivity([task, done], "planning", now)).toBe("Made 2 plan options for SO-1");
    expect(currentActivity([task, done], "planning", now + 11 * 60_000)).toBeNull();
    expect(currentActivity([], "quality", now)).toBeNull();
  });
});

describe("AgentBadge", () => {
  it("names known agents and hides unknown ones", () => {
    render(<MemoryRouter><AgentBadge agent="maintenance" link={false} /><AgentBadge agent="someone" /></MemoryRouter>);
    expect(screen.getAllByTestId("agent-badge")).toHaveLength(1);
    expect(screen.getByText("Maintenance agent")).toBeTruthy();
  });
});
