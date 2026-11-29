import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import type { HuddleOut } from "../../src/api/types";
import { HuddleCard } from "../../src/components/AgentHuddle";
import { PlanOptionCards } from "../../src/pages/approval-detail/PlanOptionCards";
import { huddleLines } from "../../src/pages/agent-map/HuddlePanel";

const huddle: HuddleOut = {
  id: "h1", created_at: "2026-11-29T06:00:00Z", finished_at: "2026-11-29T06:01:00Z", reason: "CNC-02 is unavailable: breakdown",
  status: "done", summary: "Keep ACME on time.",
  orders: [{ order_id: "o1", order_number: "SO-1" }, { order_id: "o2", order_number: "SO-2" }],
  views: {
    planning: { facts: { o1: ["A: overtime, finishes 01 Dec", "B: delay, finishes 03 Dec"], o2: ["A: delay, finishes 04 Dec"] }, view: null, failed: false },
    material: { facts: { o1: ["all material is in stock or held"] }, view: "Steel for SO-2 arrives Friday.", failed: false },
    quality: { facts: { o1: ["no quality problems recorded"] }, view: null, failed: false },
    order: { facts: {}, view: null, failed: true },
  },
  picks: { o1: { option_id: "p1", reason: "ACME is the biggest customer." } },
};

describe("agent huddle", () => {
  it("lists what each agent said, in speaking order", () => {
    const lines = huddleLines(huddle);
    expect(lines.map((line) => line.agent)).toEqual(["planning", "material", "quality", "order", "orchestrator"]);
    expect(lines[0].text).toContain("3 options for 2 orders");
    expect(lines[1].text).toBe("Steel for SO-2 arrives Friday.");
    expect(lines[2].text).toBe("SO-1: no quality problems recorded");
    expect(lines[3].text).toBe("I could not answer.");
    expect(lines[4].text).toBe("Keep ACME on time. SO-1: ACME is the biggest customer.");
  });

  it("shows the order's pick on the card and the option", () => {
    render(<QueryClientProvider client={new QueryClient()}><MemoryRouter>
      <HuddleCard huddle={huddle} orderId="o1" optionName={() => "Overtime"} />
    </MemoryRouter></QueryClientProvider>);
    expect(screen.getByText(/Huddle pick: Overtime/)).toBeTruthy();
    expect(screen.getByText(/also about SO-2/)).toBeTruthy();
  });

  it("marks the picked option card", () => {
    const option = { id: "p1", option_type: "overtime", finish_date: "2026-12-01", overtime_hours: "4", extra_cost: "0",
      impacted_orders: [], explanation: null, is_recommended: false, margin: null } as never;
    render(<PlanOptionCards options={[option]} selectedId={null} onSelect={() => undefined}
      huddlePick={{ option_id: "p1", reason: "ACME is the biggest customer." }} />);
    expect(screen.getByTestId("huddle-pick")).toBeTruthy();
    expect(screen.getByText("ACME is the biggest customer.")).toBeTruthy();
  });
});
