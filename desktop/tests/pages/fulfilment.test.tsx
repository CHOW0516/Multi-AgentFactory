import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { registerMock } from "../../src/api/client";
import type { FulfilmentOut, OrderDetail, OrderMaterialUse } from "../../src/api/types";
import { Fulfilment } from "../../src/pages/order-detail/Fulfilment";
import { MaterialUsedTab } from "../../src/pages/materials/MaterialUsed";
import { logInAs, renderPage } from "./helpers";

vi.mock("../../src/api/client", async (importOriginal) => (await import("./mock-api")).mockedClient(importOriginal));

const order = { id: "f1", order_number: "SO-9", status: "FINAL_CHECK", customer_name: "Acme", po_number: "PO-7", delivery_address: "1 Port Road" } as OrderDetail;
let data: FulfilmentOut;
let sent: { path: string; body: unknown } | null;

beforeEach(() => {
  sent = null;
  data = {
    status: "FINAL_CHECK", material_recorded: false, checks: [], deliveries: [],
    lines: [{ order_line_id: "l1", line_number: 1, part_number: "PX-14", revision: "A", ordered: "10.000", good: "0", rejected: "0", delivered: "0" }],
  };
});
const waiting: OrderMaterialUse[] = [{ order_id: "f1", order_number: "SO-9", customer_name: "Acme", status: "FINAL_CHECK",
    materials: [{ material_id: "m1", material_code: "AL-01", material_name: "Aluminium", unit: "kg", needed: "20.000" }] }];
registerMock("GET", "/material-use", () => waiting);
registerMock("GET", "/orders/f1/fulfilment", () => data);
for (const path of ["checks", "deliveries", "close-short", "material-use"]) {
  registerMock("POST", `/orders/f1/${path}`, ({ body }) => { sent = { path, body }; return data; });
}

it("records good and bad parts, and never offers delivery before a check", async () => {
  logInAs("manager");
  renderPage(<Fulfilment order={order} />);
  fireEvent.click(await screen.findByRole("button", { name: "Record check" }));
  expect(screen.queryByRole("button", { name: "Record delivery" })).toBeNull();
  const dialog = within(screen.getByTestId("check-dialog"));
  fireEvent.change(dialog.getByLabelText(/Good parts/), { target: { value: "8" } });
  fireEvent.change(dialog.getByLabelText(/Bad parts/), { target: { value: "2" } });
  fireEvent.click(dialog.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(sent).toEqual({ path: "checks", body: { note: null, lines: [{ order_line_id: "l1", good_quantity: "8", rejected_quantity: "2" }] } }));
});

it("offers only the checked parts for delivery and prints a note", async () => {
  Object.assign(data.lines[0], { good: "8.000", delivered: "3.000" });
  data.deliveries = [{ id: "d1", delivery_number: "SO-9-D1", delivered_on: "2026-12-20", note: null, created_by: "Sam", cancelled_at: null, lines: [{ order_line_id: "l1", quantity: "3.000" }] }];
  logInAs("sales");
  renderPage(<Fulfilment order={order} />);
  fireEvent.click(await screen.findByRole("button", { name: "Record delivery" }));
  expect(within(screen.getByTestId("delivery-dialog")).getByLabelText(/Quantity/)).toHaveValue(5);
  expect(screen.queryByRole("button", { name: "Record check" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Close with fewer parts" })).toBeNull();
  fireEvent.click(within(screen.getByTestId("delivery-dialog")).getByRole("button", { name: "Cancel" }));
  fireEvent.click(screen.getByRole("button", { name: "Delivery note" }));
  const note = screen.getByTestId("delivery-note-dialog");
  for (const text of ["SO-9-D1", "Acme", "PO-7", "1 Port Road", "PX-14"]) expect(note).toHaveTextContent(text);
});

it("lets the store change the planned material before recording it", async () => {
  logInAs("store");
  renderPage(<MaterialUsedTab />);
  const used = await screen.findByLabelText("Used AL-01");
  expect(used).toHaveValue(20);
  fireEvent.change(used, { target: { value: "23.5" } });
  fireEvent.click(screen.getByRole("button", { name: "Record material used" }));
  await waitFor(() => expect(sent).toEqual({ path: "material-use", body: { lines: [{ material_id: "m1", quantity: "23.5" }] } }));
});
