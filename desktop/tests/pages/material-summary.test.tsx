import { screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { registerMock } from "../../src/api/client";
import { shapeOf } from "../../src/pages/order-detail/MaterialDrawing";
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

registerMock("GET", "/orders/ms2/material-status", () => ({
  material_ready_date: "2026-12-20", hold_expires_at: null, data_warnings: [],
  needs: [{ material_id: "a", material_code: "AL-6061", material_name: "Aluminium bar", unit: "kg", needed: "180", available: "500", held: "0", short: "0", arrives: null, last_counted_at: null }],
}));

it("shows what was reserved and that a shortage waits for supplies", async () => {
  logInAs("planner");
  renderPage(<MaterialSummary orderId="ms1" />);
  const summary = await screen.findByTestId("material-summary");
  expect(summary).toHaveTextContent("The order waits for supplies; it is not rejected.");
  const [bar, sheet] = screen.getAllByRole("listitem");
  expect(bar).toHaveTextContent("180 kgreserved, 180 kg needed");
  expect(bar).toHaveTextContent("320 kgleft over, 500 kg in stock");
  expect(sheet).toHaveTextContent("4 sheetreserved, 14 sheet needed");
  expect(sheet).toHaveTextContent("10 sheetshort, arrives 20 Dec 2026");
});

it("does not say reserved when the stock is only free", async () => {
  logInAs("planner");
  renderPage(<MaterialSummary orderId="ms2" />);
  const summary = await screen.findByTestId("material-summary");
  expect(summary).toHaveTextContent("not all of it is reserved for this order yet");
});

registerMock("GET", "/orders/ms3/material-status", () => ({
  material_ready_date: "2026-12-20", hold_expires_at: null, data_warnings: [],
  needs: [{ material_id: "a", material_code: "AL-6061", material_name: "Aluminium bar", unit: "kg", needed: "0", available: "500", held: "0", short: "0", arrives: null, last_counted_at: null }],
}));

it("says the material was taken once production used it", async () => {
  logInAs("planner");
  renderPage(<MaterialSummary orderId="ms3" />);
  const summary = await screen.findByTestId("material-summary");
  expect(summary).toHaveTextContent("The material was taken from stock. Nothing more is needed.");
  expect(summary).not.toHaveTextContent("reserved");
  expect(summary).not.toHaveTextContent("Ready on");
});

it("draws each material in its own shape", () => {
  expect(shapeOf("Aluminium 6061 plate 10mm", "kg")).toBe("plate");
  expect(shapeOf("Stainless 316 round bar 20mm", "m")).toBe("bar");
  expect(shapeOf("Mild steel sheet SPCC 1.2mm", "sheet")).toBe("sheet");
  expect(shapeOf("M8 PEM self-clinching nut", "pcs")).toBe("nut");
  expect(shapeOf("NBR O-ring 20mm", "pcs")).toBe("ring");
  expect(shapeOf("Black powder coat", "kg")).toBe("tin");
});
