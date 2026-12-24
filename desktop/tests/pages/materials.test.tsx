import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { registerMock } from "../../src/api/client";
import { materials } from "../../src/components/mock-data";
import { MaterialsPage } from "../../src/pages/materials/MaterialsPage";
import { signedQuantity, validateMovement, type MovementDraft } from "../../src/pages/materials/movement-rules";
import { MovementForm } from "../../src/pages/materials/MovementForm";
import { logInAs, renderPage } from "./helpers";

vi.mock("../../src/api/client", async (importOriginal) => (await import("./mock-api")).mockedClient(importOriginal));

const draft = (change: Partial<MovementDraft>): MovementDraft => ({
  materialCode: materials[0].code, movementType: "issue", quantity: "10", adjustDirection: "add", reference: "", reason: "", orderId: "", ...change,
});

describe("stock movement rules", () => {
  it("accepts a normal issue", () => {
    expect(validateMovement(draft({}), materials)).toEqual({});
  });
  it("rejects unknown codes, zero or text quantities, and over-issuing", () => {
    expect(validateMovement(draft({ materialCode: "NOPE" }), materials).materialCode).toBeTruthy();
    expect(validateMovement(draft({ quantity: "0" }), materials).quantity).toBeTruthy();
    expect(validateMovement(draft({ quantity: "abc" }), materials).quantity).toBeTruthy();
    expect(validateMovement(draft({ quantity: String(Number(materials[0].stock) + 1) }), materials).quantity).toMatch(/Only/);
  });
  it("needs a reason for scrap and adjust, and a reference for receive", () => {
    expect(validateMovement(draft({ movementType: "scrap" }), materials).reason).toBeTruthy();
    expect(validateMovement(draft({ movementType: "adjust" }), materials).reason).toBeTruthy();
    expect(validateMovement(draft({ movementType: "receive" }), materials).reference).toBeTruthy();
  });
  it("matches codes without caring about case (barcode scanners)", () => {
    expect(validateMovement(draft({ materialCode: materials[0].code.toLowerCase() }), materials)).toEqual({});
  });
  it("signs quantities by movement type", () => {
    expect(signedQuantity(draft({ movementType: "receive" }))).toBe(10);
    expect(signedQuantity(draft({ movementType: "issue" }))).toBe(-10);
    expect(signedQuantity(draft({ movementType: "adjust", adjustDirection: "remove" }))).toBe(-10);
  });
});

describe("movement form", () => {
  it("shows problems and does not save an empty form", async () => {
    logInAs("store");
    renderPage(<MovementForm materials={materials} />);
    await userEvent.click(screen.getByRole("button", { name: "Save movement" }));
    expect(screen.getByText("Scan or type a material code.")).toBeInTheDocument();
    expect(screen.getByText("Enter a plain number, like 1500 or 2.5.")).toBeInTheDocument();
  });

  it("Enter in the code field (scanner) moves to quantity", async () => {
    logInAs("store");
    renderPage(<MovementForm materials={materials} />);
    await userEvent.type(screen.getByLabelText("Material code"), `${materials[0].code}{Enter}`);
    expect(screen.getByLabelText(/Quantity/)).toHaveFocus();
  });
});

it("shows what an order still has out before a return, and refuses more", async () => {
  logInAs("store");
  const row = (order_id: string | null, movement_type: string, quantity: string, reference: string | null) => ({
    id: `${order_id}${quantity}`, material_id: materials[0].id, order_id, movement_type, quantity, reference, reason: null, user_id: null, created_at: "2026-01-01T00:00:00Z",
  });
  registerMock("GET", "/stock-movements", () => [
    row("one", "return", "2.1", null), row("one", "issue", "-20.3", "SO-1"), row("one", "receive", "50", "GRN"),
    row("two", "issue", "-5", "SO-2"), row("two", "return", "5", null), row(null, "issue", "-9", "x"),
  ]);
  const saved = vi.fn();
  registerMock("POST", "/stock-movements", ({ body }) => { saved(body); return {}; });
  renderPage(<MovementForm materials={materials} />);
  await userEvent.type(screen.getByLabelText("Material code"), materials[0].code);
  await userEvent.selectOptions(screen.getByLabelText("Type"), "return");
  const order = await screen.findByLabelText("Which order brings it back?");
  expect(screen.queryByRole("option", { name: "SO-2" })).not.toBeInTheDocument();
  await userEvent.selectOptions(order, "one");
  expect(screen.getByText(`This order took out 18.2 ${materials[0].unit}.`)).toBeInTheDocument();
  await userEvent.type(screen.getByLabelText(/Quantity/), "19");
  expect(screen.getByRole("alert")).toHaveTextContent("more than the order took out: 18.2");
  await userEvent.click(screen.getByRole("button", { name: "Save movement" }));
  expect(saved).not.toHaveBeenCalled();
  await userEvent.clear(screen.getByLabelText(/Quantity/));
  await userEvent.type(screen.getByLabelText(/Quantity/), "18.2");
  await userEvent.click(screen.getByRole("button", { name: "Save movement" }));
  await waitFor(() => expect(saved).toHaveBeenCalledWith(expect.objectContaining({ order_id: "one", quantity: 18.2 })));
});

it("selects a cycle count material by part of its name", async () => {
  logInAs("store");
  renderPage(<MaterialsPage />);
  await screen.findByText(materials[0].code);
  await userEvent.click(screen.getByRole("tab", { name: "Cycle count" }));
  const field = screen.getByLabelText("Material (oldest count first)");
  await userEvent.click(field);
  await userEvent.keyboard("316 sheet{Enter}");
  expect(field).toHaveValue(materials[3].id);
  const quantity = screen.getByLabelText(/Counted quantity/);
  await userEvent.type(quantity, "5");
  await userEvent.click(field);
  await userEvent.keyboard("al6061-50{Enter}");
  expect(field).toHaveValue(materials[0].id);
  expect(quantity).toHaveValue("");
});

describe("prices by role", () => {
  it("store staff see no unit cost", async () => {
    logInAs("store");
    renderPage(<MaterialsPage />);
    await waitFor(() => expect(screen.getByText(materials[0].code)).toBeInTheDocument());
    expect(screen.queryByText("Unit cost")).not.toBeInTheDocument();
    expect(screen.queryByText(/MYR/)).not.toBeInTheDocument();
  });

  it("managers see the unit cost", async () => {
    logInAs("manager");
    renderPage(<MaterialsPage />);
    await waitFor(() => expect(screen.getByText("Unit cost")).toBeInTheDocument());
    expect(screen.getAllByText(/MYR/).length).toBeGreaterThan(0);
  });
});
