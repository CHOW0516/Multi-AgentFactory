import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { materials, purchaseRequests } from "../../src/components/mock-data";
import { MaterialDetailPage } from "../../src/pages/material-detail/MaterialDetailPage";
import { PurchaseTable } from "../../src/pages/materials/Purchases";
import { logInAs, renderPage } from "./helpers";

vi.mock("../../src/api/client", async (importOriginal) => (await import("./mock-api")).mockedClient(importOriginal));

const material = materials[1];
const openPage = () => renderPage(<MaterialDetailPage />, { path: `/materials/${material.id}`, route: "/materials/:materialId" });

describe("ordering material from a supplier", () => {
  it("shows what is on order and when it arrives", async () => {
    logInAs("store");
    openPage();
    const summary = await screen.findByTestId("supply-summary");
    expect(summary).toHaveTextContent("On the way");
    expect(summary).toHaveTextContent("Next arrives");
    const table = screen.getByRole("table", { name: "Purchase history" });
    expect(within(table).getByText("Ordered")).toBeInTheDocument();
    expect(within(table).getByText("(estimated)")).toBeInTheDocument();
  });

  it("Order more fills in the supplier and saves an order", async () => {
    logInAs("store");
    openPage();
    await userEvent.click(await screen.findByRole("button", { name: "Order more" }));
    const form = screen.getByRole("form", { name: "Order more" });
    expect(within(form).getByLabelText("Supplier")).toHaveValue("5a000000-0000-4000-8000-000000000001");
    const before = purchaseRequests.length;
    await userEvent.clear(within(form).getByLabelText(/Quantity/));
    await userEvent.type(within(form).getByLabelText(/Quantity/), "25");
    await userEvent.click(within(form).getByRole("button", { name: "Ordered from supplier" }));
    await waitFor(() => expect(purchaseRequests.length).toBe(before + 1));
    expect(purchaseRequests[0]).toMatchObject({ status: "sent", quantity: "25", material_id: material.id });
  });

  it("planners can look but not order", async () => {
    logInAs("planner");
    openPage();
    await screen.findByTestId("supply-summary");
    expect(screen.queryByRole("button", { name: "Order more" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mark received" })).not.toBeInTheDocument();
  });
});

it("explains a purchase drafted by Ping with the numbers behind it", async () => {
  logInAs("store");
  const reason = { kind: "order" as const, needed: "30.9", stock: "7", usable: "2", already_ordered: "0", lead_time_days: 7 };
  renderPage(<PurchaseTable showMaterial requests={[{
    id: "why-1", material_id: "m", supplier_id: "s", order_id: "o", quantity: "28.9", needed_by: null, status: "draft", made_by: "Ping",
    material_code: "AL6061", material_unit: "m", supplier_name: "Metal Co", order_number: "SO-1", reason,
  }]} />);
  await userEvent.click(await screen.findByRole("button", { name: "Needs 30.9, has 2" }));
  const why = await screen.findByTestId("purchase-why");
  expect(why).toHaveTextContent("Why Ping wants to order 28.9 m of AL6061");
  expect(why).toHaveTextContent("7 m · 5 m reserved for other orders");
  expect(why).toHaveTextContent("Metal Co · fastest, 7 days");
});

it("does not send a purchase while the typed arrival date is wrong or in the past", async () => {
  logInAs("store");
  const draft = { ...purchaseRequests[0], id: "wrong-date", material_id: material.id, supplier_id: "s", status: "draft" as const };
  purchaseRequests.unshift(draft);
  renderPage(<PurchaseTable showMaterial requests={[draft]} />);
  await userEvent.click(await screen.findByRole("button", { name: "Approve purchase" }));
  const field = screen.getByLabelText("Expected arrival");
  for (const wrong of ["31/12/2099", "2020-01-01"]) {
    await userEvent.clear(field);
    await userEvent.type(field, wrong);
    await userEvent.click(screen.getByRole("button", { name: "Mark as sent" }));
    expect(field).toBeInvalid();
    expect(purchaseRequests[0].status).toBe("draft");
  }
  await userEvent.clear(field);
  await userEvent.type(field, "2099-12-31");
  await userEvent.click(screen.getByRole("button", { name: "Mark as sent" }));
  await waitFor(() => expect(purchaseRequests.find((request) => request.id === "wrong-date")).toMatchObject({ status: "sent" }));
});
