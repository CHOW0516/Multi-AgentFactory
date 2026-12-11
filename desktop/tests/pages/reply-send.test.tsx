import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { orders } from "../../src/components/mock-data";
import { OrderDetailPage } from "../../src/pages/order-detail/OrderDetailPage";
import { logInAs, renderPage } from "./helpers";

vi.mock("../../src/api/client", async (importOriginal) => (await import("./mock-api")).mockedClient(importOriginal));

const drafted = orders.find((order) => order.status === "REPLY_DRAFTED")!;

it("sends the customer reply by Gmail, with sending it yourself as the other choice", async () => {
  logInAs("sales");
  renderPage(<OrderDetailPage />, { path: `/orders/${drafted.id}`, route: "/orders/:orderId" });
  const card = await screen.findByRole("region", { name: "Customer reply" });
  expect(await within(card).findByText(/Send to: purchasing@example.test/)).toBeInTheDocument();
  expect(within(card).getByRole("button", { name: "I sent it myself" })).toBeInTheDocument();
  await userEvent.click(within(card).getByTestId("send-reply-gmail"));
  expect(await within(card).findByText(/sent by Gmail/)).toBeInTheDocument();
  expect(within(card).queryByTestId("send-reply-gmail")).not.toBeInTheDocument();
});
