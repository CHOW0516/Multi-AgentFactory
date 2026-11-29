import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { CustomerReplyOut } from "../../src/api/types";
import { orders } from "../../src/components/mock-data";
import { OrderDetailPage } from "../../src/pages/order-detail/OrderDetailPage";
import { verdictLine } from "../../src/pages/order-detail/CustomerReplies";
import { logInAs, renderPage } from "./helpers";

vi.mock("../../src/api/client", async (importOriginal) => (await import("./mock-api")).mockedClient(importOriginal));

const waitingOrder = orders.find((order) => order.status === "WAITING_CUSTOMER")!;

function openOrder() {
  return renderPage(<OrderDetailPage />, { path: `/orders/${waitingOrder.id}`, route: "/orders/:orderId" });
}

describe("customer replies", () => {
  it("says what the agent read, and how sure it is", () => {
    const reply = { verdict: "accepts", confidence: 0.94 } as CustomerReplyOut;
    expect(verdictLine(reply)).toBe("Customer accepts the new date (94% sure)");
    expect(verdictLine({ ...reply, verdict: "unread", confidence: null })).toBe("Not read by the agent. Please read the email.");
  });

  it("shows no buttons to other roles", async () => {
    logInAs("manager");
    openOrder();
    const card = await screen.findByTestId("customer-reply");
    expect(within(card).getByText(/Customer accepts/)).toBeTruthy();
    expect(within(card).queryByRole("button", { name: /Confirm/ })).toBeNull();
  });

  it("lets sales confirm the accept in one click", async () => {
    logInAs("sales");
    openOrder();
    const card = await screen.findByTestId("customer-reply");
    expect(within(card).getByText("Customer accepts the new date (94% sure)")).toBeTruthy();
    expect(within(card).getByText(/The new date works for us/, { selector: "blockquote" })).toBeTruthy();
    await userEvent.click(within(card).getByRole("button", { name: "Confirm accepted" }));
    await waitFor(() => expect(screen.getByText(/Confirmed: accepted/)).toBeTruthy());
    expect(waitingOrder.status).toBe("RECHECKING");
  });
});
