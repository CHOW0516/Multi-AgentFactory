import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import type { PlanOptionOut, TimelineEntry } from "../../src/api/types";
import { addDays, todayIso } from "../../src/components/format";
import { PlanComparison } from "../../src/components/PlanComparison";
import { StatusChange } from "../../src/components/StatusChange";
import { RecommendedPlanSummary } from "../../src/pages/approval-detail/ApprovalPackView";
import { Timeline } from "../../src/pages/order-detail/Timeline";
import { logInAs } from "./helpers";

const stateEntry = (minute: number, before: string | null, after: string): TimelineEntry => ({
  at: `2026-12-02T05:${String(minute).padStart(2, "0")}:00Z`, kind: "state_change", title: "state_changed",
  detail: { before: before ? { state: before } : null, after: { state: after } }, actor: "orchestrator", stage: "schedule",
});
const noteEntry = (minute: number): TimelineEntry => ({
  at: `2026-12-02T05:${String(minute).padStart(2, "0")}:00Z`, kind: "human_action", title: `Note ${minute}`, detail: null, actor: "Aisha", stage: "schedule",
});

it("shows the order status before and after, from state or status", () => {
  const view = render(<StatusChange before={{ state: "PLANNED" }} after={{ state: "WAITING_APPROVAL" }} />);
  expect(view.container).toHaveTextContent("PlannedWaiting approval");
  view.rerender(<StatusChange before={{ status: "sent" }} after={{ status: "received" }} />);
  expect(view.container).toHaveTextContent("SentReceived");
  view.rerender(<StatusChange before={{ state: "PLANNED" }} after={{ state: "PLANNED" }} />);
  expect(view.container).toBeEmptyDOMElement();
  view.rerender(<StatusChange before={null} after={null} />);
  expect(view.container).toBeEmptyDOMElement();
});

it("draws an order status change instead of its raw name", () => {
  const { container } = render(<Timeline entries={[stateEntry(1, "PLANNED", "WAITING_APPROVAL")]} />);
  expect(container).toHaveTextContent("Waiting approval");
  expect(container).not.toHaveTextContent("state_changed");
});

it("shows the newest history first screen and keeps the rest one click away", async () => {
  render(<Timeline entries={Array.from({ length: 20 }, (_, minute) => noteEntry(minute))} />);
  expect(screen.queryByText("Note 13")).not.toBeInTheDocument();
  expect(screen.getByText("Note 14")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Show 14 earlier" }));
  expect(screen.getByText("Note 0")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Show fewer" }));
  expect(screen.queryByText("Note 0")).not.toBeInTheDocument();
});

it("keeps a short history whole", () => {
  render(<Timeline entries={Array.from({ length: 6 }, (_, minute) => noteEntry(minute))} />);
  expect(screen.queryByRole("button", { name: /earlier/ })).not.toBeInTheDocument();
});

it("warns when the plan would finish on a day that has passed, but not today", () => {
  const option = (finish: string) => ({ finish_date: finish, impacted_orders: [] }) as unknown as PlanOptionOut;
  const due = addDays(todayIso(), -10);
  const view = render(<PlanComparison orderNumber="SO-1" promisedDate={null} dueDate={due} option={option(addDays(todayIso(), -2))} />);
  expect(view.container).toHaveTextContent("This date has passed");
  view.rerender(<PlanComparison orderNumber="SO-1" promisedDate={null} dueDate={due} option={option(addDays(todayIso(), 1))} />);
  expect(view.container).not.toHaveTextContent("This date has passed");
});

it("shows the margin as an amount of money, not a percentage", () => {
  logInAs("manager");
  const option = {
    id: "plan-1", option_type: "delay", finish_date: "2027-01-06", impacted_orders: [], overtime_hours: "0", extra_cost: "0", margin: "-249187.33", explanation: null,
  } as unknown as PlanOptionOut;
  const { container } = render(<RecommendedPlanSummary option={option} />);
  expect(container).toHaveTextContent("MYR -249,187.33");
  expect(container).not.toHaveTextContent("%");
});
