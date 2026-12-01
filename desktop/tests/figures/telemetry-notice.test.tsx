import { screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { FloorMachine } from "../../src/api/types";
import { MachineDrawer } from "../../src/pages/factory-floor/MachineDrawer";
import { logInAs, renderPage } from "../pages/helpers";

vi.mock("../../src/api/client", async (importOriginal) => (await import("../pages/mock-api")).mockedClient(importOriginal));

const base: FloorMachine = {
  id: "00000000-0000-0000-0000-0000000000a1", code: "PLC-1", name: "PLC test machine", machine_type: "cnc_lathe",
  status: "running", floor_x: 0, floor_y: 0, current_order_number: null, part_count: 0, utilisation_today: 0,
} as FloorMachine;

describe("PLC telemetry notice", () => {
  it("says a lost PLC connection is not a breakdown, and stays quiet when live", () => {
    logInAs("planner");
    const lost = { ...base, telemetry: { source: "plc", state: "disconnected", last_ok_at: "2026-12-02T01:00:00Z" } } as FloorMachine;
    const view = renderPage(<MachineDrawer machine={lost} onClose={() => {}} onLocate={() => {}} />);
    expect(screen.getByTestId("telemetry-notice")).toHaveTextContent(/not a breakdown/);
    view.unmount();
    const live = { ...base, telemetry: { source: "plc", state: "live", last_ok_at: null } } as FloorMachine;
    renderPage(<MachineDrawer machine={live} onClose={() => {}} onLocate={() => {}} />);
    expect(screen.queryByTestId("telemetry-notice")).toBeNull();
  });
});
