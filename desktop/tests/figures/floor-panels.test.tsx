import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import type { FloorMachine, OrderSummary } from "../../src/api/types";
import { stageStep } from "../../src/components/StageTrack";
import { demoMachines } from "../../src/figures/demo-events";
import { activeOrders } from "../../src/pages/factory-floor/ActiveOrders";
import { MachineCards } from "../../src/pages/factory-floor/MachineCards";

const order = (order_number: string, change: Partial<OrderSummary> = {}): OrderSummary => ({
  id: order_number, order_number, customer_id: null, customer_name: null, po_number: null, status: "IN_PRODUCTION",
  due_date: null, promised_date: null, late_risk: false, created_at: "2026-12-01T00:00:00Z",
  stage: { current_stage: "production", state: "active", label: "Production", blocker: null }, ...change,
});

it("lists orders on a machine first, then late risks, then the closest date, without finished ones", () => {
  const machines = [{ ...demoMachines[0], current_order_number: "ON-MACHINE" }] as FloorMachine[];
  const orders = [
    order("NO-DATE"), order("LATER", { due_date: "2027-02-01" }), order("SOON", { due_date: "2027-01-01" }),
    order("RISK", { late_risk: true, due_date: "2027-03-01" }), order("ON-MACHINE"),
    order("FINISHED", { status: "COMPLETED", stage: { current_stage: null, state: "done", label: "Completed", blocker: null } }),
    order("OLD-SERVER", { stage: undefined }),
  ];
  expect(activeOrders(orders, machines).map((entry) => entry.order_number)).toEqual(["ON-MACHINE", "RISK", "SOON", "LATER", "NO-DATE"]);
});

it("counts the step an order is at from 1", () => {
  expect(stageStep({ current_stage: "po_review", state: "active", label: "", blocker: null }, "RECEIVED")).toBe(1);
  expect(stageStep({ current_stage: "production", state: "active", label: "", blocker: null }, "READY_TO_DELIVER")).toBe(7);
});

it("filters machine cards by status and by text, and opens a machine", () => {
  const onInspect = vi.fn();
  render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><MachineCards machines={demoMachines as FloorMachine[]} onInspect={onInspect} /></MemoryRouter></QueryClientProvider>);
  const deck = screen.getByRole("region", { name: "Machines on the floor" });
  expect(within(deck).getAllByRole("listitem")).toHaveLength(demoMachines.length);
  fireEvent.click(within(deck).getByRole("button", { name: /^Down \(/ }));
  const down = demoMachines.filter((machine) => machine.status === "down");
  expect(within(deck).getAllByRole("listitem")).toHaveLength(down.length);
  fireEvent.click(within(within(deck).getAllByRole("listitem")[0]).getByRole("button"));
  expect(onInspect).toHaveBeenCalledWith(down[0].id);
  fireEvent.change(within(deck).getByRole("searchbox"), { target: { value: "nothing like this" } });
  expect(within(deck).getByText("No matching machines.")).toBeInTheDocument();
});
