import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import type { CustomerMessageOut, OrderDetail } from "../../src/api/types";
import { orders } from "../../src/components/mock-data";
import { OrderConfirmation } from "../../src/pages/order-detail/OrderConfirmation";
import { CompanyTab } from "../../src/pages/settings/CompanyTab";
import { logInAs, renderPage } from "./helpers";

vi.mock("../../src/api/client", async (importOriginal) => (await import("./mock-api")).mockedClient(importOriginal));

const order = orders[0] as unknown as OrderDetail;
const show = (change: Partial<CustomerMessageOut>) => renderPage(
  <OrderConfirmation order={order} message={{ status: "draft", requires_gmail: true, ...change } as CustomerMessageOut} />,
  { path: "/", route: "/" });

it("opens the PDF that is attached to the email", async () => {
  logInAs("sales");
  show({ confirmation: "ready" });
  const row = screen.getByTestId("order-confirmation");
  expect(row).toHaveTextContent(`Attached: Order confirmation ${order.order_number}.pdf`);
  expect(within(row).queryByRole("button", { name: "Download" })).toBeNull();
  await userEvent.click(within(row).getByRole("button", { name: "View PDF" }));
  expect(await screen.findByRole("dialog")).toHaveTextContent(`Order confirmation ${order.order_number}.pdf`);
});

it("offers a download when the reply is sent outside the app", () => {
  logInAs("sales");
  show({ confirmation: "ready", requires_gmail: false });
  expect(screen.getByRole("button", { name: "Download" })).toBeInTheDocument();
});

it("says when the company name is missing, with a link only for an admin", () => {
  logInAs("admin");
  const { unmount } = show({ confirmation: "needs_company" });
  expect(screen.getByRole("link", { name: "Add company details" })).toHaveAttribute("href", "/settings?tab=company");
  unmount();
  logInAs("sales");
  show({ confirmation: "needs_company" });
  expect(screen.queryByRole("link")).toBeNull();
  expect(screen.getByText(/Ask an admin to add it/)).toBeInTheDocument();
});

it("shows nothing for a reply that does not confirm the order", () => {
  logInAs("sales");
  show({ confirmation: null });
  expect(screen.queryByText(/confirmation/i)).toBeNull();
});

it("saves the company details", async () => {
  logInAs("admin");
  renderPage(<CompanyTab />, { path: "/", route: "/" });
  await userEvent.type(await screen.findByLabelText("Company name"), "Example Precision");
  await userEvent.type(screen.getByLabelText("Payment terms"), "30 days");
  await userEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("Saved.")).toBeInTheDocument();
});
