import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { registerMock } from "../../src/api/client";
import { approvalPackFor, approvals, machines } from "../../src/components/mock-data";
import { ApprovalDetailPage } from "../../src/pages/approval-detail/ApprovalDetailPage";
import { ApprovalPackView } from "../../src/pages/approval-detail/ApprovalPackView";
import { RejectDialog } from "../../src/pages/approval-detail/RejectDialog";
import { sortApprovals } from "../../src/pages/approvals/ApprovalsPage";
import { logInAs, renderPage } from "./helpers";

vi.mock("../../src/api/client", async (importOriginal) => (await import("./mock-api")).mockedClient(importOriginal));

function renderPack(approvalIndex = 0) {
  logInAs("manager");
  const handlers = { onApprove: vi.fn(), onCounterOffer: vi.fn(), onReject: vi.fn(), onAsk: vi.fn() };
  const pack = approvalPackFor(approvals[approvalIndex]);
  render(<MemoryRouter><ApprovalPackView pack={pack} machines={machines} handlers={handlers} /></MemoryRouter>);
  return { handlers, pack };
}

describe("approval pack", () => {
  it("renders every section with the recommended plan summary and no option selection", () => {
    renderPack();
    for (const section of ["Original purchase order", "Extracted fields", "Quotation comparison", "Material", "Recommended plan", "Schedule impact", "Customer message"]) {
      expect(screen.getByRole("region", { name: section })).toBeInTheDocument();
    }
    expect(screen.getByTestId("recommended-plan-summary")).toBeInTheDocument();
    expect(screen.getByText("Recommended")).toBeInTheDocument();
    expect(screen.queryAllByRole("radio")).toHaveLength(0);
    expect(screen.getByTestId("approve-button")).toBeEnabled();
    expect(screen.getByTestId("counter-offer-button")).toBeEnabled();
    expect(screen.getByTestId("reject-button")).toBeEnabled();
  });

  it("triggers approve, counter-offer, and ask a question actions", async () => {
    const { handlers } = renderPack();
    await userEvent.click(screen.getByTestId("approve-button"));
    expect(handlers.onApprove).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByTestId("counter-offer-button"));
    expect(handlers.onCounterOffer).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole("button", { name: "Ask a question" }));
    expect(handlers.onAsk).toHaveBeenCalledTimes(1);
  });

  it("shows what changed on a re-plan", () => {
    const replanIndex = approvals.findIndex((approval) => approval.approval_type === "replan");
    renderPack(replanIndex);
    expect(within(screen.getByTestId("approval-what-changed")).getByText(/PRS-01 is down/)).toBeInTheDocument();
  });
});

const decideApprove = vi.fn(() => ({ status: "decided" }));
const decideCounter = vi.fn(() => ({ status: "decided" }));
registerMock("GET", "/approvals/test-approve", () => ({ ...approvalPackFor(approvals[0]), id: "test-approve", status: "waiting" }));
registerMock("POST", "/approvals/test-approve/decision", decideApprove);
registerMock("GET", "/approvals/test-counter", () => ({ ...approvalPackFor(approvals[0]), id: "test-counter", status: "waiting" }));
registerMock("POST", "/approvals/test-counter/decision", decideCounter);

describe("approval detail API payloads", () => {
  it("sends approve without chosen_option_id", async () => {
    logInAs("manager");
    decideApprove.mockClear();
    renderPage(<ApprovalDetailPage />, { path: "/approvals/test-approve", route: "/approvals/:approvalId" });
    await userEvent.click(await screen.findByTestId("approve-button"));
    await waitFor(() => expect(decideApprove).toHaveBeenCalled());
    expect(decideApprove).toHaveBeenCalledWith(expect.objectContaining({ body: { decision: "approve" } }));
  });

  it("sends counter-offer as reject_reason counter_offer without chosen_option_id", async () => {
    logInAs("manager");
    decideCounter.mockClear();
    renderPage(<ApprovalDetailPage />, { path: "/approvals/test-counter", route: "/approvals/:approvalId" });
    await userEvent.click(await screen.findByTestId("counter-offer-button"));
    await waitFor(() => expect(decideCounter).toHaveBeenCalled());
    expect(decideCounter).toHaveBeenCalledWith(expect.objectContaining({ body: { decision: "reject", reject_reason: "counter_offer" } }));
  });
});

describe("reject dialog", () => {
  it("needs a reason before it sends", async () => {
    const onSubmit = vi.fn();
    render(<RejectDialog open onClose={() => {}} onSubmit={onSubmit} />);
    await userEvent.click(screen.getByTestId("reject-submit"));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("Choose a reason");

    await userEvent.click(screen.getByTestId("reject-reason-replan"));
    fireEvent.change(screen.getByTestId("reject-comment"), { target: { value: "  Try another machine  " } });
    await userEvent.click(screen.getByTestId("reject-submit"));
    expect(onSubmit).toHaveBeenCalledWith("replan", "Try another machine");
  });
});

describe("approval inbox order", () => {
  it("sorts by due date, no date last, then by waiting time", () => {
    const base = approvals[0];
    const sorted = sortApprovals([
      { ...base, id: "late", due_date: "2026-12-20", waiting_since: "2026-11-01T00:00:00Z" },
      { ...base, id: "none", due_date: null, waiting_since: "2026-10-01T00:00:00Z" },
      { ...base, id: "soon-new", due_date: "2026-12-01", waiting_since: "2026-11-20T00:00:00Z" },
      { ...base, id: "soon-old", due_date: "2026-12-01", waiting_since: "2026-11-10T00:00:00Z" },
    ]);
    expect(sorted.map((approval) => approval.id)).toEqual(["soon-old", "soon-new", "late", "none"]);
  });
});
