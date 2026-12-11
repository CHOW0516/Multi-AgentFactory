import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { registerMock } from "../../src/api/client";
import "../../src/pages/dashboards/mocks";
import { DashboardsPage } from "../../src/pages/dashboards/DashboardsPage";
import { queryKeysFor } from "../../src/global/live-refresh";
import { useAuthStore } from "../../src/shell/auth-store";
import { logInAs, renderPage } from "./helpers";

vi.mock("../../src/api/client", async (importOriginal) => (await import("./mock-api")).mockedClient(importOriginal));

function seedSnapshotMocks() {
  const now = Date.now();
  registerMock("GET", "/floor", () => ({
    orders_in_production: 2,
    pending_approvals: 1,
    machines: [
      {
        id: "m-1", code: "CNC-01", name: "Mill 1", machine_type: "cnc_mill", status: "running",
        floor_x: 0, floor_y: 0, current_order_number: "SO-100", part_count: 10, utilisation_today: 0.8,
        telemetry: { source: "plc", state: "disconnected", last_ok_at: new Date(now - 120_000).toISOString() },
      },
      {
        id: "m-2", code: "LATHE-02", name: "Lathe 2", machine_type: "lathe", status: "down",
        floor_x: 2, floor_y: 0, current_order_number: "SO-101", part_count: 0, utilisation_today: 0.2,
        telemetry: { source: "simulator", state: "live", last_ok_at: new Date(now).toISOString() },
      },
    ],
  }));
  registerMock("GET", "/orders", () => ({
    total: 2, page: 1, page_size: 200,
    items: [
      {
        id: "ord-risk", order_number: "SO-RISK-1", customer_id: "c1", customer_name: "Acme", po_number: "PO-1",
        status: "IN_PRODUCTION", due_date: "2020-01-01", promised_date: "2020-01-01", late_risk: true,
        created_at: new Date(now).toISOString(),
      },
      {
        id: "ord-intake", order_number: "SO-NEW-2", customer_id: "c1", customer_name: "Beta", po_number: "PO-2",
        status: "NEEDS_FIELD_CHECK", due_date: "2099-12-31", promised_date: null, late_risk: false,
        created_at: new Date(now).toISOString(),
      },
    ],
  }));
  registerMock("GET", "/materials", () => ([
    {
      id: "mat-1", code: "AL-6061", name: "Aluminium", unit: "kg", min_stock: "50", unit_cost: "12.00",
      stock: "20", held: "5", available: "15", last_counted_at: null, warnings: ["Not counted recently"],
    },
  ]));
  registerMock("GET", "/purchase-requests", () => ([
    { id: "pr-1", material_id: "mat-1", supplier_id: null, order_id: null, quantity: "100", needed_by: "2026-12-10", status: "draft" },
  ]));
  registerMock("GET", "/approvals", () => ([
    {
      id: "app-1", order_id: "ord-risk", order_number: "SO-RISK-1", customer_name: "Acme",
      approval_type: "order", status: "waiting", due_date: "2026-12-05", waiting_since: new Date(now - 3_600_000).toISOString(), reminded: true,
    },
  ]));
  registerMock("GET", "/action-proposals", () => ([
    {
      id: "prop-1", kind: "send_email", status: "pending", requester_id: "u1", decided_by: null,
      created_at: new Date(now).toISOString(), target_label: "SO-NEW-2", result: null, conflicts: [],
      change: { outbound_id: "o1", recipient: "buyer@example.com", subject: "Update", body: "Hello", document_ids: [], delivery_policy: "at-most-once" },
    },
  ]));
  registerMock("GET", "/machines", () => ([
    { id: "m-1", code: "CNC-01", name: "Mill 1", machine_type: "cnc_mill", status: "running", floor_x: 0, floor_y: 0 },
  ]));
  registerMock("GET", "/schedule", () => ({
    slots: [{
      id: "s-1", order_id: "ord-risk", order_number: "SO-RISK-1", machine_id: "m-1", routing_step: 1,
      quantity: "50", start_at: new Date(now + 3_600_000).toISOString(), end_at: new Date(now + 5 * 3_600_000).toISOString(),
      status: "locked", is_overtime: true,
    }],
    maintenance: [],
  }));
}

describe("dashboard operational snapshot and gating", () => {
  beforeEach(() => {
    seedSnapshotMocks();
  });

  it("renders operational snapshot cards and distinguishes disconnected telemetry from breakdowns", async () => {
    logInAs("manager");
    useAuthStore.setState({ capabilities: null });
    renderPage(<DashboardsPage />);

    const machinesCard = await screen.findByTestId("ops-machines");
    expect(await within(machinesCard).findByText("Telemetry disconnected")).toBeInTheDocument();
    expect(within(machinesCard).getByText("Signal issue — not a breakdown")).toBeInTheDocument();
    expect(within(machinesCard).getByText("LATHE-02")).toBeInTheDocument();

    const deliveryCard = screen.getByTestId("ops-delivery-risk");
    expect(await within(deliveryCard).findByText("SO-RISK-1")).toBeInTheDocument();
    expect(within(deliveryCard).getByText("Overdue")).toBeInTheDocument();

    const materialsCard = screen.getByTestId("ops-materials");
    expect(await within(materialsCard).findAllByText("AL-6061")).toHaveLength(2);
    expect(within(materialsCard).getByText("Low stock")).toBeInTheDocument();
    expect(within(materialsCard).getByText(/PR · draft/)).toBeInTheDocument();
    expect(materialsCard.textContent).not.toContain("12.00");

    const approvalsCard = screen.getByTestId("ops-approvals");
    expect(await within(approvalsCard).findByText("SO-RISK-1")).toBeInTheDocument();
    expect(await within(approvalsCard).findByText("SO-NEW-2")).toBeInTheDocument();

    const bottlenecksCard = screen.getByTestId("ops-bottlenecks");
    expect(await within(bottlenecksCard).findByText("CNC-01")).toBeInTheDocument();

    const clientCard = screen.getByTestId("ops-client-requests");
    expect(await within(clientCard).findByText("SO-NEW-2")).toBeInTheDocument();
  });

  it("hides cost charts and approvals card when department lacks prices.view and approval capabilities", async () => {
    logInAs("planner");
    useAuthStore.setState({ capabilities: ["dashboards.view", "floor.view", "schedule.view"] });
    const approvalsFetched = vi.fn();
    registerMock("GET", "/approvals", () => { approvalsFetched(); return []; });

    renderPage(<DashboardsPage />);
    expect(await screen.findByTestId("ops-machines")).toBeInTheDocument();
    expect(screen.queryByTestId("ops-approvals")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Electricity cost per day")).not.toBeInTheDocument();
    expect(approvalsFetched).not.toHaveBeenCalled();

    await userEvent.click(screen.getByTestId("dashboard-reports-toggle"));  // charts are folded away by default
    await userEvent.click(screen.getByRole("button", { name: /Workflow diagnostics/i }));
    expect(screen.queryByLabelText("AI cost per day")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Failed workflows")).toBeInTheDocument();
  });

  it("invalidates attention and dashboard caches on live operational events", () => {
    expect(queryKeysFor({ type: "order_state_changed", at: "", data: { order_id: "o1", from_state: null, to_state: "PLANNED" } })).toContainEqual(["attention"]);
    expect(queryKeysFor({ type: "approval_created", at: "", data: { approval_id: "a1", order_id: "o1", approval_type: "order" } })).toContainEqual(["attention"]);
    expect(queryKeysFor({ type: "machine_status_changed", at: "", data: { machine_id: "m1", status: "down" } })).toContainEqual(["attention"]);
    expect(queryKeysFor({ type: "factory_action_applied", at: "", data: { kind: "stock_count" } })).toContainEqual(["dashboard"]);
    expect(queryKeysFor({ type: "chat_proposal_changed", at: "", data: { proposal_id: "p1" } })).toContainEqual(["action-proposals"]);
  });
});
