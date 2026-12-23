import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, registerMock } from "../../src/api/client";
import type { OrderWhatIfResult } from "../../src/api/types";
import { approvalPackFor, approvals, machines, parts } from "../../src/components/mock-data";
import { SchedulePlanReview } from "../../src/pages/order-detail/SchedulePlanReview";
import { logInAs, renderPage } from "./helpers";

vi.mock("../../src/api/client", async (importOriginal) => (await import("./mock-api")).mockedClient(importOriginal));

const usedMachine = machines[2];
const basePack = approvalPackFor(approvals[0]);
const pack = {
  ...basePack, id: "test-what-if", status: "waiting" as const, due_date: "2027-01-08",
  plan_options: basePack.plan_options.map((option) => ({ ...option, machine_load: { [usedMachine.code]: 40 } })),
};
const answer: OrderWhatIfResult = {
  plan_finish_date: "2027-01-06", due_date: "2027-01-08", new_finish_date: "2027-01-09",
  overtime_hours: "0.00", overtime_cost: null, out_of_time: false,
};
const checkPlan = vi.fn((_request: { body: unknown }): OrderWhatIfResult => answer);
registerMock("GET", "/approvals/test-what-if", () => pack);
registerMock("GET", "/parts", () => parts);
registerMock("POST", `/orders/${pack.order_id}/what-if`, (request) => checkPlan(request));

function renderReview(codes: ("approve_plan" | "replan")[] = ["approve_plan"]) {
  logInAs("manager");
  renderPage(
    <SchedulePlanReview
      approvalId="test-what-if"
      orderId={pack.order_id}
      actions={codes.map((code) => ({
        code, stage: "schedule" as const, label: code, method: "POST" as const, path: "/approvals/test-what-if/decision",
        link: null, body: null, needs_reason: false, approval_id: "test-what-if",
      }))}
      onClose={() => undefined}
    />,
  );
}

describe("What if? checks in plan review", () => {
  beforeEach(() => { checkPlan.mockReset(); checkPlan.mockReturnValue(answer); });

  it("shows a late answer for a machine stop and hides it when a choice changes", async () => {
    renderReview();
    await userEvent.click(await screen.findByRole("button", { name: "What if?" }));
    const stop = within(await screen.findByTestId("what-if-stop"));
    await userEvent.selectOptions(stop.getByLabelText("Days stopped"), "3");
    await userEvent.click(stop.getByRole("button", { name: "Check" }));
    expect(await stop.findByText("1 day late")).toBeInTheDocument();
    expect(checkPlan).toHaveBeenCalledWith(expect.objectContaining({
      body: { kind: "machine_stop", machine_id: usedMachine.id, days: 3 },
    }));
    expect(stop.getByText("09 Jan 2027")).toBeInTheDocument();
    await userEvent.selectOptions(stop.getByLabelText("Days stopped"), "2");
    expect(stop.queryByText("1 day late")).not.toBeInTheDocument();
  });

  it("needs a part and a quantity for a rush order, and shows a server refusal", async () => {
    renderReview();
    await userEvent.click(await screen.findByRole("button", { name: "What if?" }));
    const rush = within(screen.getByTestId("what-if-rush"));
    expect(rush.getByRole("button", { name: "Check" })).toBeDisabled();
    await waitFor(() => expect(rush.getByLabelText("Part")).toHaveTextContent(parts[0].part_number));
    await userEvent.selectOptions(rush.getByLabelText("Part"), parts[0].id);
    await userEvent.type(rush.getByLabelText("Quantity"), "1000");
    checkPlan.mockReturnValueOnce({ ...answer, new_finish_date: "2027-01-06" });
    await userEvent.click(rush.getByRole("button", { name: "Check" }));
    expect(await rush.findByText("Still on time")).toBeInTheDocument();
    checkPlan.mockImplementation(() => { throw new ApiError(422, "The rush order could not be planned"); });
    await userEvent.click(rush.getByRole("button", { name: "Check" }));
    expect(await rush.findByRole("alert")).toHaveTextContent("The rush order could not be planned");
    expect(rush.queryByText("Still on time")).not.toBeInTheDocument();
  });

  it("shows overtime hours, a missing rate, and when overtime cannot do it", async () => {
    renderReview();
    await userEvent.click(await screen.findByRole("button", { name: "What if?" }));
    const overtime = within(screen.getByTestId("what-if-overtime"));
    checkPlan.mockReturnValueOnce({ ...answer, new_finish_date: "2027-01-05", overtime_hours: "4.00" });
    await userEvent.click(overtime.getByRole("button", { name: "Check" }));
    expect(await overtime.findByText(/Overtime: 4.0 hours/)).toHaveTextContent("Set an overtime rate in Settings");
    checkPlan.mockReturnValueOnce({ ...answer, new_finish_date: null, overtime_hours: null });
    await userEvent.click(overtime.getByRole("button", { name: "Check" }));
    expect(await overtime.findByText("Not possible")).toBeInTheDocument();
  });

  it("is hidden from someone who cannot approve the plan", async () => {
    renderReview(["replan"]);
    await screen.findByTestId("schedule-decision-bar");
    expect(screen.queryByRole("button", { name: "What if?" })).not.toBeInTheDocument();
  });
});
