import { fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { orders } from "../../src/components/mock-data";
import { logInAs, renderPage } from "./helpers";
import { describe, expect, it, vi } from "vitest";
import { groupedByCustomer, orderTitle, OrdersPage } from "../../src/pages/orders/OrdersPage";

vi.mock("../../src/api/client", async (importOriginal) => (await import("./mock-api")).mockedClient(importOriginal));

it("keeps late and production counts independent and shows both filters together", async () => {
  logInAs("manager");
  const job = orders.find(order => order.status === "IN_PRODUCTION")!;
  const previous = job.late_risk;
  job.late_risk = true;
  try {
    renderPage(<OrdersPage />);
    await screen.findByText(job.order_number);
    const production = screen.getByRole("button", { name: /^In production/ });
    const risk = screen.getByRole("button", { name: /^Late risk/ });
    const productionCount = production.textContent;
    const riskCount = risk.textContent;
    await userEvent.click(risk);
    expect(production.textContent).toBe(productionCount);
    await userEvent.click(production);
    expect(risk.textContent).toBe(riskCount);
    await userEvent.click(risk);
    await userEvent.click(screen.getByRole("button", { name: "Filters" }));
    fireEvent.change(document.getElementById("order-status")!, { target: { value: "IN_PRODUCTION" } });
    expect(risk).toHaveAttribute("aria-pressed", "true");
    expect(production).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(job.order_number)).toBeInTheDocument();
    expect(screen.queryByText(orders.find(order => order.status === "COMPLETED")!.order_number)).not.toBeInTheDocument();
  } finally {
    job.late_risk = previous;
  }
});

it("shows and finds an order by its sender while no customer is matched", async () => {
  logInAs("sales");
  const job = orders[0];
  const before = { ...job };
  Object.assign(job, { customer_id: null, customer_name: null, customer_hint: "Ali <ali@newbuyer.example>", status: "SENDER_REVIEW" });
  try {
    renderPage(<OrdersPage />);
    expect(await screen.findByText("Ali <ali@newbuyer.example>")).toBeInTheDocument();
    expect(screen.getByText(job.order_number)).toBeInTheDocument();
    expect(screen.getByText("Customer not matched yet")).toBeInTheDocument();
    expect(orderTitle(job)).toContain("Ali <ali@newbuyer.example>");
  } finally {
    Object.assign(job, before);
    delete job.customer_hint;
  }
});

describe("group orders by customer", () => {
  it("puts each customer's orders together, A to Z, keeping their order and unknown customers last", () => {
    const orders = [
      { id: "1", customer_name: "Zeta" },
      { id: "2", customer_name: null },
      { id: "3", customer_name: "acme" },
      { id: "4", customer_name: "Zeta" },
      { id: "5", customer_name: "Acme" },
    ];
    expect(groupedByCustomer(orders).map((order) => order.id)).toEqual(["3", "5", "1", "4", "2"]);
  });
});
