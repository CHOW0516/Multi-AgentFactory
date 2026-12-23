import { describe, expect, it } from "vitest";
import type { FloorMachine, FloorOut } from "../../src/api/types";
import { floorCentre } from "../../src/pages/factory-floor/floor-camera";
import { initialMockLayout } from "../../src/pages/factory-floor/mock-layout";
import { placeFor } from "../../src/pages/order-detail/OrderPlace";

const machine = { name: "CNC Lathe 1", floor_x: 200, floor_y: 100 } as FloorMachine;
const floor = { machines: [machine], pending_approvals: 0, orders_in_production: 1 } as unknown as FloorOut;

describe("where an order step happens", () => {
  it("shows the store for materials and the office for the PO", () => {
    expect(placeFor("materials", floor, undefined).label).toBe("Material store");
    expect(placeFor("po_review", floor, undefined).label).toBe("Office");
  });
  it("goes to the machine that makes the order", () => {
    expect(placeFor("production", floor, machine)).toMatchObject({ label: "CNC Lathe 1", point: [248, 134, 78] });
  });
  it("shows the whole floor when no machine works on the order yet", () => {
    expect(placeFor("production", floor, undefined)).toMatchObject({ label: null, point: floorCentre });
  });
  it("follows the office when an admin moves it", () => {
    const layout = initialMockLayout();
    const office = layout.decor.find((item) => item.kind === "office")!;
    const before = placeFor("po_review", { ...floor, layout } as FloorOut, undefined).point;
    office.x += 10;
    expect(placeFor("po_review", { ...floor, layout } as FloorOut, undefined).point[0]).toBe(before[0] + 100);
  });
});
