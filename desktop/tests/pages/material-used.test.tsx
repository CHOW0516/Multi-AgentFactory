import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { registerMock } from "../../src/api/client";
import type { OrderMaterialUse } from "../../src/api/types";
import { MaterialUsedTab } from "../../src/pages/materials/MaterialUsed";
import { logInAs, renderPage } from "./helpers";

vi.mock("../../src/api/client", async (importOriginal) => (await import("./mock-api")).mockedClient(importOriginal));

let sent: unknown;
const finished: OrderMaterialUse[] = [{ order_id: "f1", order_number: "SO-9", customer_name: "Acme", recorded_at: "2026-12-20T08:00:00Z",
  materials: [{ material_id: "m1", material_code: "AL-01", material_name: "Aluminium", unit: "kg", planned: "20.000", used: "20.000" }] }];
registerMock("GET", "/material-use", () => finished);
registerMock("POST", "/orders/f1/material-use", ({ body }) => { sent = body; return null; });

beforeEach(() => { sent = null; });

it("lets the store correct what a completed order used", async () => {
  logInAs("store");
  renderPage(<MaterialUsedTab />);
  const used = await screen.findByLabelText("Used AL-01");
  expect(used).toHaveValue(20);
  expect(screen.getByRole("button", { name: "Save correction" })).toBeDisabled();
  fireEvent.change(used, { target: { value: "23.5" } });
  fireEvent.click(screen.getByRole("button", { name: "Save correction" }));
  await waitFor(() => expect(sent).toEqual({ lines: [{ material_id: "m1", quantity: "23.5" }] }));
});

it("shows the amounts to other roles without letting them change anything", async () => {
  logInAs("manager");
  renderPage(<MaterialUsedTab />);
  expect(await screen.findByLabelText("Used AL-01")).toBeDisabled();
  expect(screen.queryByRole("button", { name: "Save correction" })).toBeNull();
});
