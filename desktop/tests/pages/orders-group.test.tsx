import { describe, expect, it } from "vitest";
import { groupedByCustomer } from "../../src/pages/orders/OrdersPage";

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
