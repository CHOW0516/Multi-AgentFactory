import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { ApiError, registerMock } from "../../src/api/client";
import type { DesignPlan, OrderLineOut } from "../../src/api/types";
import { sizeText, specificationFromCode } from "../../src/components/material-size";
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
registerMock("GET", "/orders/d3/design", () => ({ ...plan, materials: [
  { material_id: "m1", code: "AL6061-RD-20", unit: "m", grade: "", size: "", quantity: "61.8" },
  { material_id: "m2", code: "SS304-PL-12", unit: "kg", grade: "", size: "", quantity: "1" },
  { material_id: "m3", code: "SS304-RD-25", unit: "m", grade: "B", size: "1 x 1 x 1", quantity: "1" },
  { material_id: "m4", code: "M4-SCR-SS", unit: "pcs", grade: "", size: "", quantity: "1" },
] }));
registerMock("GET", "/orders/d3/design/drawings", () => []);
const bar = { material_id: "m1", code: "AL6061-RD-20", unit: "m", grade: "", size: "", quantity: "61.8" };
const choice = (id: string, code: string, grade: string) => ({ material_id: id, code, unit: "m", grade, size: "20" });
const nothingStated = { items: [], needs_drawing: true, drawing_read: false };
const readings: Record<string, unknown> = {
  "draw-same": { needs_drawing: true, drawing_read: true, items: [{ source: "drawing", text: "AL6061-T6", part_number: "P-1", status: "match",
    saved: [choice("m1", "AL6061-RD-20", "6061-T6")], suggestion: null }] },
  "draw-other": { needs_drawing: true, drawing_read: true, items: [{ source: "drawing", text: "SUS304", part_number: "P-1", status: "differs",
    saved: [choice("m1", "AL6061-RD-20", "6061")], suggestion: choice("m9", "SS304-RD-20", "304") }] },
};
for (const [order, drawing] of [["d5", "draw-same"], ["d6", "draw-other"]]) {
  registerMock("GET", `/orders/${order}/design`, () => ({ ...plan, materials: [bar] }));
  registerMock("GET", `/orders/${order}/design/drawings`, () => [{ id: drawing, name: "drawing.pdf" }]);
  registerMock("GET", `/orders/${order}/design/stated-materials`, () => nothingStated);
  registerMock("POST", `/orders/${order}/design/drawings/${drawing}/read-material`, () => readings[drawing]);
  registerMock("PATCH", `/orders/${order}/design`, ({ body }) => body);
}
registerMock("GET", "/orders/d7/design", () => ({ ...plan, drawing_id: "draw-old", materials: [bar] }));
registerMock("GET", "/orders/d7/design/drawings", () => []);
registerMock("GET", "/orders/d7/design/stated-materials", ({ query }) => {
  if (query.get("drawing_id")) throw new ApiError(404, "The selected drawing is unavailable. Upload it again.");
  return { needs_drawing: false, drawing_read: false, items: [{ source: "po", text: "SUS304", part_number: "P-1", status: "differs",
    saved: [choice("m1", "AL6061-RD-20", "6061")], suggestion: choice("m9", "SS304-RD-20", "304") }] };
});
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

it("reads the grade and size from stock codes only", () => {
  expect(["AL6061-RD-20", "BR-C360-RD-12", "S45C-RD-30", "SPCC-SH-1.2", "GI-SH-1.0", "DOWEL-6x20", "PWD-COAT-BLK"].map(specificationFromCode)).toEqual([
    { grade: "6061", size: "20" }, { grade: "C360", size: "12" }, { grade: "S45C", size: "30" },
    { grade: "SPCC", size: "x x 1.2" }, { grade: "GI", size: "x x 1.0" }, { grade: "", size: "" }, { grade: "", size: "" },
  ]);
  expect(sizeText("AL6061-RD-20", "20")).toBe("Ø20 mm");
  expect(sizeText("AL6061-PL-10", "x x 10")).toBe("– × – × 10");
  expect(sizeText("AL6061-RD-20", "1 x 1 x 1")).toBe("1 x 1 x 1");
  expect(sizeText("AL-01", "25 mm")).toBe("25 mm");
});

it("fills in grade and size from the material code and keeps what a person entered", async () => {
  logInAs("planner");
  renderPage(<DesignReview orderId="d3" lines={[]} active matches={[]} />);
  const diameter = await screen.findByLabelText("AL6061-RD-20 Diameter (mm)");
  expect(diameter).toHaveValue("20");
  expect(screen.getByLabelText("AL6061-RD-20 Grade")).toHaveTextContent("6061");
  expect(screen.queryByLabelText("AL6061-RD-20 Length (mm)")).not.toBeInTheDocument();
  expect(screen.getByLabelText("SS304-PL-12 Thickness (mm)")).toHaveValue("12");
  expect(screen.getByLabelText("SS304-PL-12 Length (mm)")).toHaveValue("");
  expect(screen.getByLabelText("SS304-RD-25 Length (mm)")).toHaveValue("1");
  expect(screen.getByLabelText("M4-SCR-SS Length (mm)")).toHaveValue("");
  expect(screen.getByLabelText("I reviewed the drawings and specifications")).not.toBeChecked();
  await userEvent.clear(diameter);
  await userEvent.type(diameter, "22");
  expect(diameter).toHaveValue("22");
});

it("refines the grade from the selected drawing when it is the saved material", async () => {
  logInAs("planner");
  renderPage(<DesignReview orderId="d5" lines={[]} active matches={[]} />);
  expect(await screen.findByLabelText("AL6061-RD-20 Grade")).toHaveTextContent("6061");
  await userEvent.click(await screen.findByRole("button", { name: "Select for review" }));
  expect(await screen.findByText(/From the drawing: “AL6061-T6”/)).toBeInTheDocument();
  expect(screen.getByLabelText("AL6061-RD-20 Grade")).toHaveTextContent("6061-T6");
  expect(screen.queryByRole("button", { name: /^Use / })).not.toBeInTheDocument();
});

it("warns when the drawing states another material and changes the row only on request", async () => {
  logInAs("planner");
  renderPage(<DesignReview orderId="d6" lines={[]} active matches={[]} />);
  await userEvent.click(await screen.findByRole("button", { name: "Select for review" }));
  expect(await screen.findByText(/The saved material for this part is AL6061-RD-20/)).toBeInTheDocument();
  expect(screen.getByLabelText("AL6061-RD-20 Diameter (mm)")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Use SS304-RD-20" }));
  expect(screen.getByLabelText("SS304-RD-20 Quantity")).toHaveValue("61.8");
  expect(screen.queryByLabelText("AL6061-RD-20 Quantity")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Use SS304-RD-20" })).not.toBeInTheDocument();
});

it("warns about the PO material before a previous design is reused", async () => {
  logInAs("planner");
  const selection = { source_order_id: "old", source_order_number: "SO-2026-0098", drawing_id: "draw-old", revision: "B", file_name: "old.pdf" };
  renderPage(<DesignReview orderId="d7" lines={[]} active matches={[]} selection={selection} />);
  expect(await screen.findByText(/From the PO: “SUS304”/)).toBeInTheDocument();
  expect(screen.getByText("To use another material, start a new DFM.")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^Use / })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Continue to Materials" })).toBeEnabled();
});
