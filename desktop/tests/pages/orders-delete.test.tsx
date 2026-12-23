import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { orders } from "../../src/components/mock-data";
import { OrdersPage } from "../../src/pages/orders/OrdersPage";
import { logInAs, renderPage } from "./helpers";

vi.mock("../../src/api/client", async (importOriginal) => (await import("./mock-api")).mockedClient(importOriginal));

const completed = () => orders.find((order) => order.status === "COMPLETED")!;

it("has a delete button on completed orders only", async () => {
  logInAs("manager");
  renderPage(<OrdersPage />);
  await screen.findByText(completed().order_number);
  expect(screen.getAllByRole("button", { name: /^Delete SO-/ }))
    .toHaveLength(orders.filter((order) => order.status === "COMPLETED").length);
});

it("shows no delete button to a department that may not manage orders", async () => {
  logInAs("sales");
  renderPage(<OrdersPage />);
  await screen.findByText(completed().order_number);
  expect(screen.queryByRole("button", { name: /^Delete SO-/ })).not.toBeInTheDocument();
});

it("asks first, keeps the order on Keep order, and removes it on Delete order", async () => {
  logInAs("manager");
  const { order_number: number, id } = completed();
  renderPage(<OrdersPage />);
  const button = await screen.findByTestId(`delete-order-${id}`);
  button.focus();
  await userEvent.keyboard("{Enter}"); // must not open the order behind it
  const dialog = await screen.findByRole("dialog", { name: `Delete ${number}?` });
  await userEvent.click(within(dialog).getByRole("button", { name: "Keep order" }));
  expect(orders.some((order) => order.id === id)).toBe(true);

  await userEvent.click(screen.getByTestId(`delete-order-${id}`));
  await userEvent.click(await screen.findByTestId("delete-order-submit"));
  await waitFor(() => expect(screen.queryByText(number)).not.toBeInTheDocument());
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Orders" })).toBeInTheDocument();
});
