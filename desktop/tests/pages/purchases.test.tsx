import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { materials, purchaseRequests } from "../../src/components/mock-data";
import { MaterialDetailPage } from "../../src/pages/material-detail/MaterialDetailPage";
import { logInAs, renderPage } from "./helpers";

vi.mock("../../src/api/client", async (importOriginal) => (await import("./mock-api")).mockedClient(importOriginal));

const material = materials[1];
const openPage = () => renderPage(<MaterialDetailPage />, { path: `/materials/${material.id}`, route: "/materials/:materialId" });

describe("ordering material from a supplier", () => {
  it("shows what is on order and when it arrives", async () => {
    logInAs("store");
    openPage();
    const summary = await screen.findByTestId("supply-summary");
    expect(summary).toHaveTextContent("On order");
    expect(summary).toHaveTextContent("next arrives");
    const table = screen.getByRole("table", { name: "Orders from suppliers" });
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
