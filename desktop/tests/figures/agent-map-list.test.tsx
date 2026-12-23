import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { AgentMessageEventData, AgentSummary } from "../../src/api/types";
import type { MapNode } from "../../src/figures/agent-geometry";
import { AgentList } from "../../src/pages/agent-map/AgentList";
import { agentStates } from "../../src/pages/agent-map/model";

const nodes: MapNode[] = ["orchestrator", "order", "planning", "line_simulator", "plc"];
const message = (type: "task" | "result", agent: "order" | "plc", status: "ok" | "failed" | null) => ({
  message_id: `${type}-${agent}`, type, from_agent: type === "task" ? "orchestrator" : agent, to_agent: type === "task" ? agent : "orchestrator", status,
}) as unknown as AgentMessageEventData;
const summary = (name: string, in_progress: number) => ({ name, in_progress, queue_depth: 0 }) as unknown as AgentSummary;

describe("agent states", () => {
  it("reads the state from the newest message and the open tasks, and the orchestrator follows", () => {
    const states = agentStates(nodes, [summary("planning", 1)], [message("task", "order", null), message("result", "order", "ok"), message("result", "plc", "failed")]);
    expect(Object.fromEntries(states)).toEqual({ orchestrator: "working", order: "resting", planning: "working", line_simulator: "resting", plc: "failed" });
    expect(agentStates(nodes, [], []).get("orchestrator")).toBe("resting");
  });
});

describe("agent list", () => {
  const show = () => {
    const [onInspect, onHover] = [vi.fn(), vi.fn()];
    render(<AgentList agents={nodes.map((node) => ({ node, indent: 0 }))} summaries={[]} selected={null} onInspect={onInspect} onHover={onHover}
      states={new Map([["order", "working"], ["plc", "failed"]])} activities={new Map([["order", "Extract document"]])} />);
    return { onInspect, onHover, rows: () => within(screen.getByRole("list")).queryAllByRole("button").map((row) => row.querySelector("strong")!.textContent) };
  };

  it("counts and filters by state, without counting the simulator tool as an agent", () => {
    const { rows } = show();
    expect(rows()).toHaveLength(5);
    expect(screen.getByRole("button", { name: /^Resting\s*2$/ })).toBeInTheDocument();
    const failed = screen.getByRole("button", { name: /^Failed\s*1$/ });
    fireEvent.click(failed);
    expect(rows()).toEqual(["PLC"]);
    fireEvent.click(failed);
    expect(rows()).toHaveLength(5);
  });

  it("finds an agent by name or by what it does, opens it and points at it", () => {
    const { rows, onInspect, onHover } = show();
    const find = screen.getByRole("searchbox", { name: "Find an agent" });
    fireEvent.change(find, { target: { value: "extract" } });
    expect(rows()).toEqual(["Order"]);
    const row = within(screen.getByRole("list")).getByRole("button");
    fireEvent.pointerEnter(row);
    expect(onHover).toHaveBeenCalledWith("order");
    fireEvent.click(row);
    expect(onInspect).toHaveBeenCalledWith("order");
    fireEvent.change(find, { target: { value: "zzz" } });
    expect(screen.getByText("No matching agents.")).toBeInTheDocument();
  });
});
