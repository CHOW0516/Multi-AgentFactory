import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { registerMock } from "../../src/api/client";
import { ApprovalsPage } from "../../src/pages/approvals/ApprovalsPage";
import { ChatProposals } from "../../src/pages/approvals/ChatProposals";
import type { ActionProposal } from "../../src/pages/approvals/proposal-types";
import { logInAs, renderPage } from "../pages/helpers";

vi.mock("../../src/api/client", async (importOriginal) => (await import("../pages/mock-api")).mockedClient(importOriginal));

const emailProposal: ActionProposal = {
  id: "mail-1",
  requester_id: "sales-1",
  decided_by: null,
  created_at: "2026-12-01T08:00:00Z",
  status: "pending",
  kind: "send_email",
  target_label: "SO-GMAIL",
  result: null,
  change: {
    outbound_id: "out-1",
    recipient: "buyer@example.invalid",
    subject: "Purchase order PO-GMAIL",
    body: "Regarding PO-GMAIL.\n<script>alert(1)</script>\nConfirmed.",
    document_ids: ["doc-1"],
    delivery_policy: "At-most-once automatically. Unknown delivery is reconciled, never automatically resent.",
  },
};

const approvalsFetch = vi.fn(() => []);
registerMock("GET", "/approvals", approvalsFetch);
registerMock("GET", "/action-proposals", () => [emailProposal]);

it("renders send_email proposal as plain text and confirms before sending", async () => {
  logInAs("sales");
  let state: ActionProposal = emailProposal;
  registerMock("GET", "/action-proposals/mail-1", () => state);
  const decide = vi.fn(() => {
    state = { ...emailProposal, status: "applied", result: { outbound_id: "out-1", status: "sent" } };
    return state;
  });
  registerMock("POST", "/action-proposals/mail-1/decision", decide);

  renderPage(<ChatProposals selected={emailProposal.id} onSelect={() => undefined} />);
  expect(await screen.findByText(/Send client email · SO-GMAIL/)).toBeInTheDocument();
  expect(screen.getByText("buyer@example.invalid")).toBeInTheDocument();
  expect(screen.getByText("Purchase order PO-GMAIL")).toBeInTheDocument();
  expect(screen.getByText(/<script>alert\(1\)<\/script>/)).toBeInTheDocument();
  expect(screen.getByText(/1 linked order document/)).toBeInTheDocument();
  expect(screen.getByText(/At-most-once automatically/)).toBeInTheDocument();

  await userEvent.click(screen.getByRole("button", { name: "Approve and send" }));
  expect(decide).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("dialog").querySelector("button.button-primary") as HTMLButtonElement);
  expect(await screen.findByText("Sent")).toBeInTheDocument();
  expect(decide).toHaveBeenCalledWith(expect.objectContaining({ body: { decision: "approve" } }));
});

it("shows delivery unknown warning and never labels unknown outcome as sent", async () => {
  logInAs("sales");
  const unknown: ActionProposal = {
    ...emailProposal,
    id: "mail-unknown",
    status: "applied",
    result: { outbound_id: "out-1", status: "unknown", error: "Google connection failed" },
  };
  registerMock("GET", "/action-proposals/mail-unknown", () => unknown);

  renderPage(<ChatProposals selected="mail-unknown" onSelect={() => undefined} />);
  expect(await screen.findByText("Delivery unknown")).toBeInTheDocument();
  expect(screen.getByRole("status")).toHaveTextContent(/Do not assume this email was sent/);
  expect(screen.queryByText("Sent")).not.toBeInTheDocument();
  expect(screen.queryByText("Applied")).not.toBeInTheDocument();
});

it("shows delivery failed alert when sending failed", async () => {
  logInAs("sales");
  const failed: ActionProposal = {
    ...emailProposal,
    id: "mail-failed",
    status: "applied",
    result: { outbound_id: "out-1", status: "failed", error: "Google request refused (HTTP 403)" },
  };
  registerMock("GET", "/action-proposals/mail-failed", () => failed);

  renderPage(<ChatProposals selected="mail-failed" onSelect={() => undefined} />);
  expect(await screen.findByText("Delivery failed")).toBeInTheDocument();
  expect(screen.getByRole("alert")).toHaveTextContent("Google request refused (HTTP 403)");
});

it("opens chat proposals directly for sales without requesting /approvals", async () => {
  logInAs("sales");
  approvalsFetch.mockClear();

  renderPage(<ApprovalsPage />);
  expect(await screen.findByText(/Send client email · SO-GMAIL/)).toBeInTheDocument();
  expect(approvalsFetch).not.toHaveBeenCalled();
});
