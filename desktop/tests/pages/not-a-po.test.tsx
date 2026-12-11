import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { registerMock } from "../../src/api/client";
import { OrderStatusBadge } from "../../src/components/StatusBadge";
import { MailboxTab } from "../../src/pages/settings/MailboxTab";
import { logInAs, renderPage } from "./helpers";

vi.mock("../../src/api/client", async (importOriginal) => (await import("./mock-api")).mockedClient(importOriginal));

registerMock("GET", "/integrations/google/status", () => ({
  source: "gmail", configured: true, account_email: "orders@factory.test", status: "connected", connected: true,
  last_sync_at: null, last_error: null,
}));
const cleanup = vi.fn(() => ({ moved: 2, orders: ["SO-2026-0101", "SO-2026-0102"] }));
registerMock("POST", "/orders/not-po-cleanup", () => cleanup());

it("labels the new status in plain words", () => {
  renderPage(<OrderStatusBadge state="NOT_PO" />);
  expect(screen.getByText("Not a PO")).toBeInTheDocument();
});

it("lets an admin move old non-PO emails out of review after a confirm", async () => {
  logInAs("admin");
  renderPage(<MailboxTab />);
  await userEvent.click(await screen.findByTestId("not-po-cleanup"));
  expect(cleanup).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Move them" }));
  expect(await screen.findByTestId("not-po-cleanup-result")).toHaveTextContent(
    "Moved 2 emails to Not a PO: SO-2026-0101, SO-2026-0102",
  );
  expect(cleanup).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("link", { name: "See Not a PO emails" })).toHaveAttribute("href", "/orders?status=NOT_PO");
});
