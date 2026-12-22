import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { orders } from "../../src/components/mock-data";
import { OrderDetailPage } from "../../src/pages/order-detail/OrderDetailPage";
import { logInAs, renderPage } from "./helpers";

vi.mock("../../src/api/client", async (importOriginal) => (await import("./mock-api")).mockedClient(importOriginal));

const drafted = orders.find((order) => order.status === "REPLY_DRAFTED")!;

it("requires approval and Gmail delivery for the customer reply", async () => {
  logInAs("sales");
  renderPage(<OrderDetailPage />, { path: `/orders/${drafted.id}`, route: "/orders/:orderId" });
  const card = await screen.findByRole("region", { name: "Customer reply" });
  expect(await within(card).findByText(/Send to: purchasing@example.test/)).toBeInTheDocument();
  expect(within(card).queryByRole("button", { name: "I sent it myself" })).not.toBeInTheDocument();
  expect(within(card).getByTestId("send-reply-gmail")).toHaveTextContent("Approve and send by Gmail");
  await userEvent.click(within(card).getByRole("button", { name: "Edit reply" }));
  expect(within(card).queryByTestId("send-reply-gmail")).toBeNull();
  const opening = within(card).getByLabelText("Opening");
  await userEvent.clear(opening);
  await userEvent.type(opening, "Thanks for ordering");
  await userEvent.click(within(card).getByRole("button", { name: "Save draft" }));
  const preview = await within(card).findByTestId("customer-reply-draft");
  expect(preview).toHaveTextContent("Thanks for ordering");
  expect(preview).toHaveTextContent(drafted.po_number!);
  await userEvent.click(within(card).getByTestId("send-reply-gmail"));
  expect(await within(card).findByText(/sent by Gmail/)).toBeInTheDocument();
  expect(within(card).queryByTestId("send-reply-gmail")).not.toBeInTheDocument();
});
