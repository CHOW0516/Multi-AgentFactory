import { screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { registerMock } from "../../src/api/client";
import { MaterialSummary } from "../../src/pages/order-detail/MaterialSummary";
import { logInAs, renderPage } from "./helpers";

vi.mock("../../src/api/client", async (importOriginal) => (await import("./mock-api")).mockedClient(importOriginal));

registerMock("GET", "/orders/ms1/material-status", () => ({
  material_ready_date: "2026-12-20", hold_expires_at: null, data_warnings: [],
  needs: [
    { material_id: "a", material_code: "AL-6061", material_name: "Aluminium bar", unit: "kg", needed: "180", available: "500", held: "180", short: "0", arrives: null, last_counted_at: null },
    { material_id: "b", material_code: "SS316", material_name: "Stainless sheet", unit: "sheet", needed: "14", available: "4", held: "4", short: "10", arrives: "2026-12-20", last_counted_at: null },
  ],
}));

it("shows what was reserved and that a shortage waits for supplies", async () => {
  logInAs("planner");
  renderPage(<MaterialSummary orderId="ms1" />);
  const summary = await screen.findByTestId("material-summary");
  expect(summary).toHaveTextContent("The order waits for supplies; it is not rejected.");
  expect(summary).toHaveTextContent("AL-6061 · Aluminium bar");
  expect(screen.getAllByRole("row")).toHaveLength(3);
});
