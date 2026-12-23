import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { ApiError, registerMock } from "../../src/api/client";
import type { DesignPlan, OrderLineOut } from "../../src/api/types";
import { DesignReview, joinSize, revisionCode, sizeParts } from "../../src/pages/order-detail/DesignReview";
import { fieldLabel } from "../../src/pages/order-detail/FieldCheck";
import { logInAs, renderPage } from "./helpers";

vi.mock("../../src/api/client", async (importOriginal) => (await import("./mock-api")).mockedClient(importOriginal));

const plan: DesignPlan = {
  manufacturing_steps: "Mill", tooling: "", tolerances: "", finishes: "", inspection: "", missing_information: "",
  proposed_changes: "", missing_resolved: false, customer_approved: false, drawings_reviewed: false,
  materials: [{ material_id: "m1", code: "AL-6061", unit: "kg", grade: "", size: "", quantity: "1" }],
  routes: [{ part_id: "p1", part_number: "CORAL-1154", step_number: 1, machine_type: "", setup_minutes: 0, cycle_seconds_per_part: "30" }],
};
const saved = vi.fn((body: unknown) => body);
registerMock("GET", "/orders/d1/design", () => plan);
registerMock("GET", "/orders/d1/design/drawings", () => []);
registerMock("GET", "/orders/d2/design", () => plan);
registerMock("GET", "/orders/d2/design/drawings", () => []);
registerMock("PATCH", "/orders/d2/design", () => { throw new ApiError(422, "Before completing DFM: revision."); });
registerMock("GET", "/materials", () => []);
registerMock("GET", "/machines", () => [
  { id: "a", code: "CNC-01", name: "CNC 1", machine_type: "cnc_mill", status: "idle", floor_x: 0, floor_y: 0 },
  { id: "b", code: "CNC-02", name: "CNC 2", machine_type: "cnc_mill", status: "idle", floor_x: 0, floor_y: 0 },
]);
registerMock("PATCH", "/orders/d1/design", ({ body }) => {
  if ((body as { complete: boolean }).complete) {
    throw new ApiError(422, "Before completing DFM: fill in Tooling or fixtures; enter grade and size for material AL-6061.");
  }
  return saved(body);
});

it("reads field names in plain words", () => {
  expect(fieldLabel("lines[0].part_number")).toBe("Line 1 · Part number");
  expect(fieldLabel("po_number")).toBe("PO number");
});

it("keeps size box positions", () => {
  expect(joinSize(["", "50", ""])).toBe(" x 50");
  expect(sizeParts(" x 50")).toEqual(["", "50", ""]);
  expect(sizeParts("100 × 50 × 10")).toEqual(["100", "50", "10"]);
});

it("offers machine types and grades, saves drafts by itself and lists what blocks the Materials handoff", async () => {
  logInAs("planner");
  renderPage(<DesignReview orderId="d1" lines={[]} active matches={[]} />);
  const machine = await screen.findByLabelText("CORAL-1154 1 Machine type");
  await waitFor(() => expect(machine.querySelectorAll("option")).toHaveLength(2));
  expect(machine).toHaveTextContent("cnc_mill (CNC-01, CNC-02)");
  expect(screen.getByLabelText("AL-6061 Grade")).toHaveTextContent("ABC");

  await userEvent.type(screen.getByLabelText("AL-6061 Length (mm)"), "100");
  await userEvent.type(screen.getByLabelText("AL-6061 Thickness (mm)"), "10");
  await waitFor(() => expect(saved).toHaveBeenCalled(), { timeout: 4000 });
  expect((saved.mock.calls.at(-1)![0] as DesignPlan).materials[0].size).toBe("100 x  x 10");
  expect(await screen.findByText("Draft saved")).toBeInTheDocument();

  await userEvent.click(screen.getByRole("button", { name: "Continue to Materials" }));
  const problems = await screen.findByTestId("dfm-problems");
  expect(problems.querySelectorAll("li")).toHaveLength(2);
  expect(problems).toHaveTextContent("fill in Tooling or fixtures");
});

it("reads Rev B, revision: b and B as the same revision", () => {
  expect(["Rev B", "Revision: b", "revb", " B "].map(revisionCode)).toEqual(["B", "B", "B", "B"]);
  expect(["Rev", "Reverse", "", null].map(revisionCode)).toEqual(["REV", "REVERSE", "", ""]);
});

it("fills in the confirmed revision, and marks and focuses the box when it does not match", async () => {
  logInAs("planner");
  const lines = [{ id: "l1", part_id: "p1", line_number: 1, part_number_text: "GAMMA-1042", revision_text: "Rev B", quantity: "200" }] as OrderLineOut[];
  renderPage(<DesignReview orderId="d2" lines={lines} active matches={[]} />);
  const box = await screen.findByLabelText("Revision");
  expect(box).toHaveValue("B");
  expect(box).toHaveAccessibleDescription(/Check that the drawing shows the same/);

  await userEvent.clear(box);
  await userEvent.type(box, "C");
  expect(box).not.toHaveAttribute("aria-invalid");
  await userEvent.click(screen.getByRole("button", { name: "Continue to Materials" }));
  await waitFor(() => expect(box).toHaveAttribute("aria-invalid", "true"));
  expect(box).toHaveFocus();
  expect(box).toHaveAccessibleDescription(/upload the right drawing/);
  await userEvent.clear(box);
  await userEvent.type(box, "rev b");
  expect(box).not.toHaveAttribute("aria-invalid");
});
