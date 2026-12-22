import { act, renderHook, screen, waitFor } from "@testing-library/react";
import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PlanOptionOut } from "../../src/api/types";
import { orders } from "../../src/components/mock-data";
import { PlanComparison } from "../../src/components/PlanComparison";
import { MaterialBars } from "../../src/components/MaterialBars";
import { StageTrack } from "../../src/components/StageTrack";
import { HIGHLIGHT_MS, useChangedRows } from "../../src/components/use-changed-rows";
import { OrdersPage } from "../../src/pages/orders/OrdersPage";
import { logInAs, renderPage } from "./helpers";

vi.mock("../../src/api/client", async (importOriginal) => (await import("./mock-api")).mockedClient(importOriginal));

describe("changed rows", () => {
  afterEach(() => vi.useRealTimers());
  type Row = { id: string; status: string };
  const start = { rows: [{ id: "1", status: "A" }, { id: "2", status: "A" }] as Row[], scope: "all", ready: true };
  const run = () => renderHook(({ rows, scope, ready }: typeof start) =>
    useChangedRows(rows, { scope, ready, rowKey: (row) => row.id, signature: (row) => row.status }), { initialProps: start });

  it("marks a changed row and a new row, then clears them, even if the list refreshes in between", () => {
    vi.useFakeTimers();
    const { result, rerender } = run();
    expect(result.current.size).toBe(0);
    const changed = [{ id: "1", status: "B" }, { id: "2", status: "A" }, { id: "3", status: "A" }];
    rerender({ ...start, rows: changed });
    expect([...result.current]).toEqual(["1", "3"]);
    rerender({ ...start, rows: [...changed] });
    act(() => { vi.advanceTimersByTime(HIGHLIGHT_MS); });
    expect(result.current.size).toBe(0);
  });

  it("does not mark rows when the filter changes or the list is still loading", () => {
    const { result, rerender } = run();
    rerender({ rows: [{ id: "9", status: "A" }], scope: "other", ready: true });
    expect(result.current.size).toBe(0);
    rerender({ rows: [], scope: "other", ready: false });
    expect(result.current.size).toBe(0);
  });
});

describe("plan comparison", () => {
  const option = { finish_date: "2027-01-06", impacted_orders: [] } as unknown as PlanOptionOut;
  it("compares the promise with the new plan and lists moved orders", () => {
    render(<PlanComparison orderNumber="SO-1" promisedDate="2027-01-04" dueDate="2027-01-01" option={{
      ...option, impacted_orders: [{ order_id: "x", order_number: "SO-2", old_finish: "2027-01-05", new_finish: "2027-01-04", still_meets_due_date: true }],
    } as PlanOptionOut} />);
    expect(screen.getByRole("region", { name: "SO-1" })).toHaveTextContent("2 days later");
    expect(screen.getByRole("region", { name: "SO-1" })).toHaveTextContent("Promised now");
    expect(screen.getByRole("region", { name: "SO-2" })).toHaveTextContent("1 day earlier");
  });
  it("uses the customer's date before anything is promised, and shows nothing without dates", () => {
    const view = render(<PlanComparison orderNumber="SO-1" promisedDate={null} dueDate="2027-01-06" option={option} />);
    expect(view.container).toHaveTextContent("Customer asked");
    expect(view.container).toHaveTextContent("Same date");
    view.rerender(<PlanComparison orderNumber="SO-1" promisedDate={null} dueDate={null} option={option} />);
    expect(view.container).toBeEmptyDOMElement();
  });
});

describe("orders search", () => {
  it("starts from the search in the address and Clear filters brings every order back", async () => {
    logInAs("manager");
    renderPage(<OrdersPage />, { path: "/orders?search=zzzz&late_risk=true", route: "/orders" });
    expect(await screen.findByText("No orders match these filters.")).toBeInTheDocument();
    expect(screen.getByRole("searchbox")).toHaveValue("zzzz");
    await userEvent.click(screen.getAllByRole("button", { name: "Clear filters" })[0]);
    await waitFor(() => expect(screen.getAllByRole("row")).toHaveLength(orders.length + 1));
    expect(screen.getByRole("searchbox")).toHaveValue("");
  });
});

describe("diagrams", () => {
  it("fills the steps before the current stage and marks the current one", () => {
    const view = render(<StageTrack status="WAITING_APPROVAL" stage={{ current_stage: "schedule", state: "waiting", label: "", blocker: null }} />);
    expect([...view.container.querySelectorAll("i")].map((step) => step.dataset.stageState)).toEqual(["done", "done", "done", "waiting", "pending", "pending", "pending"]);
  });
  it("shows the final check and the delivery as steps after production", () => {
    const stage = { current_stage: "production" as const, state: "waiting" as const, label: "", blocker: null };
    const states = (status: "IN_PRODUCTION" | "FINAL_CHECK" | "READY_TO_DELIVER") =>
      [...render(<StageTrack status={status} stage={stage} />).container.querySelectorAll("i")].slice(4).map((step) => step.dataset.stageState);
    expect(states("IN_PRODUCTION")).toEqual(["waiting", "pending", "pending"]);
    expect(states("FINAL_CHECK")).toEqual(["done", "waiting", "pending"]);
    expect(states("READY_TO_DELIVER")).toEqual(["done", "done", "waiting"]);
  });
  it("shows how much material is short and when it arrives", () => {
    const need = { material_id: "m", material_code: "SS-1", material_name: "Steel", unit: "sheet", needed: "14", available: "4", held: "4", short: "10", arrives: "2026-12-28", last_counted_at: null };
    const view = render(<MaterialBars needs={[need, { ...need, material_id: "n", short: "0", needed: "0" }]} />);
    expect(view.container).toHaveTextContent("Short 10 of 14 sheet");
    expect(view.container).toHaveTextContent("28 Dec 2026");
    expect(view.container.querySelectorAll("li")[1].dataset.short).toBeUndefined();
  });
});
