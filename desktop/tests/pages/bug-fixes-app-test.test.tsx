// Bugs found while testing the whole app: wrong shift days, duplicate POs at approval, new customers on uploaded POs.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, registerMock } from "../../src/api/client";
import type { ExtractedFieldOut } from "../../src/api/types";
import { approvalPackFor, approvals, orders } from "../../src/components/mock-data";
import { FieldCheck } from "../../src/pages/order-detail/FieldCheck";
import { PROGRESS_FIXTURES } from "../../src/pages/order-detail/fixtures";
import { OrderProgress } from "../../src/pages/order-detail/OrderProgress";
import { SchedulePlanReview } from "../../src/pages/order-detail/SchedulePlanReview";
import { SettingsPage } from "../../src/pages/settings/SettingsPage";
import { logInAs, renderPage } from "./helpers";

vi.mock("../../src/api/client", async (importOriginal) => (await import("./mock-api")).mockedClient(importOriginal));

const addShift = vi.fn((_request: { body?: unknown }) => ({}));
registerMock("GET", "/shifts", () => [
  { id: "s0", name: "Monday shift", weekday: 0, start_time: "08:00", end_time: "17:00" },
  { id: "s6", name: "Sunday shift", weekday: 6, start_time: "08:00", end_time: "17:00" },
]);
registerMock("POST", "/shifts", addShift);

const pack = approvalPackFor(approvals[0]);
registerMock("GET", "/approvals/duplicate", () => ({
  ...pack, id: "duplicate", status: "waiting", duplicate_orders: [{ id: "first", order_number: "SO-2026-T010", status: "PLANNED" }],
}));
// The approval of the "plan review waiting" order.
registerMock("GET", "/approvals/22222222-2222-2222-2222-222222222222", () => ({
  ...pack, duplicate_orders: [{ id: "first", order_number: "SO-2026-T010", status: "PLANNED" }],
}));
registerMock("GET", "/approvals/single", () => ({ ...pack, id: "single", status: "waiting", duplicate_orders: [] }));

const addCustomer = vi.fn((_request: { body?: unknown }): unknown => ({ id: "c9", code: "NEWCO", name: "New Co", email: null, address: null }));
registerMock("POST", "/orders/o9/new-customer", addCustomer);

beforeEach(() => { localStorage.clear(); vi.clearAllMocks(); });

describe("shift days", () => {
  it("shows and saves the server's days, where 0 is Monday", async () => {
    logInAs("admin");
    renderPage(<SettingsPage />, { path: "/settings?tab=calendar", route: "/settings" });
    const monday = (await screen.findByText("Monday shift")).closest("tr") as HTMLElement;
    expect(within(monday).getByText("Mon")).toBeInTheDocument();
    const sunday = screen.getByText("Sunday shift").closest("tr") as HTMLElement;
    expect(within(sunday).getByText("Sun")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Add shift" }));
    await waitFor(() => expect(addShift).toHaveBeenCalled());
    expect(addShift.mock.calls[0][0].body).toMatchObject({ weekday: 0 });
  });
});

describe("duplicate PO at approval", () => {
  const review = (id: string) => (
    <SchedulePlanReview approvalId={id} orderId={pack.order_id} onClose={() => {}}
      actions={[{ code: "approve_plan", label: "Approve", stage: "schedule", path: "", method: "POST" } as never]} />
  );
  it("warns above Approve with a link to the other order", async () => {
    logInAs("manager");
    renderPage(review("duplicate"));
    const warning = await screen.findByTestId("duplicate-warning");
    expect(within(warning).getByRole("link", { name: "SO-2026-T010" })).toHaveAttribute("href", "/orders/first");
    expect(screen.getByTestId("schedule-approve-button")).toBeEnabled();
  });
  it("also warns beside the quick approve button on the order page", async () => {
    logInAs("manager");
    const { progress } = PROGRESS_FIXTURES.plan_review_waiting;
    const order = { ...orders[0], progress };
    renderPage(<OrderProgress order={order} progress={progress} timeline={[]} />);
    expect(await screen.findByTestId("duplicate-warning")).toHaveTextContent("SO-2026-T010");
    expect(screen.getByTestId("progress-action-approve_plan")).toBeEnabled();
  });
  it("says nothing for a normal PO", async () => {
    logInAs("manager");
    renderPage(review("single"));
    await screen.findByTestId("schedule-approve-button");
    expect(screen.queryByTestId("duplicate-warning")).not.toBeInTheDocument();
  });
});

describe("new customer on an uploaded PO", () => {
  const field = (value: string): ExtractedFieldOut => ({
    id: "f1", field_name: "customer_name", value, corrected_value: null, confidence: "0.95", needs_check: true,
    check_reason: "Customer could not be matched", corrected_by: null,
  } as unknown as ExtractedFieldOut);

  it("adds the customer with one press", async () => {
    logInAs("sales");
    renderPage(<FieldCheck orderId="o9" fields={[field("New Co")]} editable onConfirm={() => {}} />);
    await userEvent.click(await screen.findByTestId("add-new-customer"));
    expect(await screen.findByRole("status")).toHaveTextContent("New Co was added as customer NEWCO");
    expect(addCustomer.mock.calls[0][0].body).toEqual({ name: "New Co" });
  });
  it("uses the corrected spelling and shows why adding failed", async () => {
    logInAs("sales");
    addCustomer.mockImplementationOnce(() => { throw new ApiError(409, "New Company is already a customer. Type its customer code instead."); });
    renderPage(<FieldCheck orderId="o9" fields={[field("New C")]} editable onConfirm={() => {}} />);
    await userEvent.type(screen.getByLabelText("Customer name"), "ompany");
    await userEvent.click(await screen.findByTestId("add-new-customer"));
    expect(await screen.findByRole("alert")).toHaveTextContent("already a customer");
    expect(addCustomer.mock.calls[0][0].body).toEqual({ name: "New Company" });
  });
});
