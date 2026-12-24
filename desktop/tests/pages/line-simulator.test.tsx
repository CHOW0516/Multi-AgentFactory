import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { machines, orders } from "../../src/components/mock-data";
import { registerMock } from "../../src/api/client";
import { OrderDetailPage } from "../../src/pages/order-detail/OrderDetailPage";
import { LineSimulatorPage } from "../../src/pages/line-simulator/LineSimulatorPage";
import { designFromMachines, designFromOrder, freeSpot, makeBlock, newDesign } from "../../src/pages/line-simulator/model";
import { logInAs } from "./helpers";

vi.mock("../../src/api/client", async (importOriginal) => (await import("./mock-api")).mockedClient(importOriginal));

/** Like renderPage in helpers, with the router the app uses: asking before leaving a page needs it. */
function renderPage(element: ReactElement, { path = "/", route = "/" }: { path?: string; route?: string } = {}) {
  const router = createMemoryRouter([{ path: route, element }, { path: "*", element: <div>Other page</div> }], { initialEntries: [path] });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return { router, ...render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>) };
}

function blocks() {
  return screen.getAllByTestId(/^line-block-/);
}

/** Drag from the port of one block to the centre of another (jsdom: canvas units = client pixels). */
function link(fromIndex: number, toIndex: number) {
  const all = blocks();
  const port = all[fromIndex].querySelector("[data-port]") as Element;
  const target = all[toIndex].getAttribute("transform")?.match(/translate\(([-\d.]+) ([-\d.]+)\)/) as RegExpMatchArray;
  const canvas = screen.getByTestId("line-canvas");
  fireEvent.pointerDown(port, { button: 0, clientX: 0, clientY: 0, pointerId: 1 });
  fireEvent.pointerUp(canvas, { clientX: Number(target[1]) + 50, clientY: Number(target[2]) + 30, pointerId: 1 });
}

describe("line model", () => {
  it("starts with Material in, Ship out and one job", () => {
    const design = newDesign();
    expect(design.blocks.map((block) => block.name)).toEqual(["Material in", "Ship out"]);
    expect(design.jobs).toHaveLength(1);
  });

  it("names blocks in order and finds free spots", () => {
    const design = newDesign();
    const first = makeBlock(design, "cnc_lathe", 300, 300);
    const second = makeBlock({ ...design, blocks: [...design.blocks, first] }, "cnc_lathe", 300, 300);
    expect([first.name, second.name]).toEqual(["CNC lathe 1", "CNC lathe 2"]);
    expect(makeBlock(design, "sink", 0, 0).name).toBe("Ship out 2");
    const spot = freeSpot({ ...design, blocks: [...design.blocks, { ...first, x: 80, y: 100 }] });
    expect(spot).not.toEqual({ x: 80, y: 100 });
  });

  it("copies real machines and fixes typed machine types", () => {
    const design = designFromMachines([
      { id: "m1", code: "QC-02", name: "QC 2", machine_type: "qc-station", status: "idle", floor_x: 500, floor_y: 300 },
    ]);
    const machine = design.blocks.find((block) => block.kind === "machine");
    expect(machine).toMatchObject({ name: "QC-02", machineType: "qc_station" });
    expect(design.links).toEqual([]);
  });

  it("never stacks copied machines on top of each other", () => {
    const sameSpot = [1, 2, 3].map((number) => ({
      id: `m${number}`, code: `M-0${number}`, name: "M", machine_type: "cnc_mill", status: "idle" as const, floor_x: 0, floor_y: 0,
    }));
    const placed = designFromMachines(sameSpot).blocks;
    const spots = new Set(placed.map((block) => `${block.x},${block.y}`));
    expect(spots.size).toBe(placed.length);
  });

  it("keeps snapped positions beyond every edge of the original board", () => {
    expect(makeBlock(newDesign(), "cnc_mill", 2013, -213)).toMatchObject({ x: 2010, y: -210 });
  });

  it("finds free positions after filling the original board", () => {
    const design = newDesign();
    for (let i = 0; i < 60; i++) {
      const spot = freeSpot(design);
      expect(design.blocks.some((block) => Math.abs(block.x - spot.x) < 112 && Math.abs(block.y - spot.y) < 64)).toBe(false);
      design.blocks.push(makeBlock(design, "cnc_mill", spot.x, spot.y));
    }
    expect(design.blocks.some((block) => block.y > 600)).toBe(true);
  });

  it("adds palette blocks in the visible area, including beyond the old board", () => {
    const area = { x: 2000, y: -1000, width: 320, height: 200 };
    const design = newDesign();
    expect(freeSpot(design, area)).toEqual({ x: 2080, y: -900 });
  });
});

describe("LineSimulatorPage", () => {
  it("builds a line, links it and runs it", async () => {
    logInAs("planner");
    const user = userEvent.setup();
    renderPage(<LineSimulatorPage />);
    expect(blocks()).toHaveLength(2);

    await user.click(screen.getByRole("button", { name: "CNC lathe" }));
    expect(blocks()).toHaveLength(3);
    expect(screen.getByLabelText("Cycle time per part (s)")).toHaveValue(90);

    await user.click(screen.getByTestId("line-run"));
    expect(screen.getByText("Fix these before running:")).toBeInTheDocument();
    expect(screen.getByText("Material in has no outgoing link.")).toBeInTheDocument();

    link(0, 2); // Material in -> lathe
    link(2, 1); // lathe -> Ship out
    expect(screen.queryByText("Fix these before running:")).not.toBeInTheDocument();

    await user.click(screen.getByTestId("line-run"));
    const results = await screen.findByTestId("line-results");
    expect(within(results).getByText("Good parts").nextSibling).toHaveTextContent("100");
    await user.click(screen.getByRole("button", { name: "Skip to end" }));
    expect(screen.getByTestId("line-clock")).toHaveTextContent("Day 1, 03:00"); // 30 min setup + 100 x 90 s
  });

  it("saves a line and opens it again", async () => {
    logInAs("manager");
    const user = userEvent.setup();
    renderPage(<LineSimulatorPage />);
    const nameInput = screen.getByLabelText("Line name");
    await user.clear(nameInput);
    await user.type(nameInput, "Bracket line");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText('Saved "Bracket line".')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("option", { name: "Bracket line" })).toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: "New" }));
    expect(screen.getByLabelText("Line name")).toHaveValue("New line");
    await user.selectOptions(screen.getByLabelText("Open a saved line"), "Bracket line");
    await waitFor(() => expect(screen.getByLabelText("Line name")).toHaveValue("Bracket line"));
  });

  it("asks before throwing away changes and copies the factory", async () => {
    logInAs("planner");
    const user = userEvent.setup();
    renderPage(<LineSimulatorPage />);
    await user.click(screen.getByRole("button", { name: "Packing" }));
    await user.click(screen.getByRole("button", { name: "Start from my factory" }));
    expect(screen.getByRole("dialog", { name: "Discard changes?" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(blocks()).toHaveLength(machines.length + 2));
  });

  it("removes the selected block with the Delete key", async () => {
    logInAs("planner");
    const user = userEvent.setup();
    renderPage(<LineSimulatorPage />);
    await user.click(screen.getByRole("button", { name: "CNC mill" }));
    expect(blocks()).toHaveLength(3);
    fireEvent.keyDown(screen.getByTestId("line-canvas"), { key: "Delete" });
    expect(blocks()).toHaveLength(2);
  });

  it("deletes a block and its connections from the right-click menu", async () => {
    logInAs("planner");
    renderPage(<LineSimulatorPage />);
    await userEvent.click(screen.getByRole("button", { name: "CNC mill" }));
    link(0, 2);
    link(2, 1);
    expect(screen.getAllByTestId(/^line-link-/)).toHaveLength(2);
    fireEvent.contextMenu(blocks()[2], { clientX: 200, clientY: 150 });
    const menu = screen.getByRole("menu", { name: "Element actions" });
    await userEvent.click(within(menu).getByRole("menuitem", { name: /Delete block/ }));
    expect(blocks()).toHaveLength(2);
    expect(screen.queryAllByTestId(/^line-link-/)).toHaveLength(0);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("zooms and right-drags without changing or deleting the design", async () => {
    logInAs("planner");
    renderPage(<LineSimulatorPage />);
    const canvas = screen.getByTestId("line-canvas");
    const start = canvas.getAttribute("viewBox");
    fireEvent.wheel(canvas, { deltaY: -100, clientX: 300, clientY: 200 });
    await waitFor(() => expect(canvas.getAttribute("viewBox")).not.toBe(start));
    const zoomed = canvas.getAttribute("viewBox");
    fireEvent.pointerDown(blocks()[0], { button: 2, pointerId: 1, clientX: 80, clientY: 300 });
    fireEvent.contextMenu(blocks()[0], { clientX: 80, clientY: 300 });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    fireEvent.pointerMove(canvas, { buttons: 2, pointerId: 1, clientX: 180, clientY: 350 });
    fireEvent.pointerUp(canvas, { button: 2, pointerId: 1, clientX: 180, clientY: 350 });
    expect(canvas.getAttribute("viewBox")).not.toBe(zoomed);
    fireEvent.contextMenu(blocks()[0], { clientX: 180, clientY: 350 });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(blocks()).toHaveLength(2);
    expect(screen.queryByText("Not saved")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Name", { exact: true })).not.toBeInTheDocument();
  });

  it("opens actions by keyboard and dismisses without deleting", async () => {
    logInAs("planner");
    renderPage(<LineSimulatorPage />);
    fireEvent.keyDown(blocks()[0], { key: "F10", shiftKey: true });
    const action = screen.getByRole("menuitem", { name: /Delete block/ });
    expect(action).toHaveFocus();
    fireEvent.keyDown(action, { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(screen.getByTestId("line-canvas")).toHaveFocus();
    expect(blocks()).toHaveLength(2);
    fireEvent.contextMenu(blocks()[0]);
    fireEvent.pointerDown(screen.getByLabelText("Line name"), { button: 0 });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("deletes only the connection when its menu is used", async () => {
    logInAs("planner");
    renderPage(<LineSimulatorPage />);
    link(0, 1);
    fireEvent.contextMenu(screen.getByTestId(/^line-link-/), { clientX: 200, clientY: 250 });
    await userEvent.click(screen.getByRole("menuitem", { name: /Delete connection/ }));
    expect(screen.queryAllByTestId(/^line-link-/)).toHaveLength(0);
    expect(blocks()).toHaveLength(2);
  });
});

describe("assistant scenario handoff", () => {
  it("opens a scenario from the assistant, runs it and says it is simulated", async () => {
    const { apiFetch } = await import("../../src/api/client");
    logInAs("planner");
    const block = { machineType: "", cycleSeconds: 0, setupMinutes: 0, scrapPercent: 0, breakdownsPerDay: 0, repairMinutes: 0 };
    const design = {
      blocks: [
        { ...block, id: "in", kind: "source", name: "Material in", x: 40, y: 200 },
        { ...block, id: "m1", kind: "machine", name: "Lathe 1", machineType: "cnc_lathe", x: 240, y: 200, cycleSeconds: 60 },
        { ...block, id: "out", kind: "sink", name: "Ship out", x: 440, y: 200 },
      ],
      links: [{ id: "l1", from: "in", to: "m1" }, { id: "l2", from: "m1", to: "out" }],
      jobs: [{ id: "j1", name: "Job 1", quantity: 100, startHour: 0, dueHour: 24 }],
    };
    const saved = await apiFetch<{ id: string }>("/sim-lines", { method: "POST", body: { name: "Line A — scenario", design } });
    renderPage(<LineSimulatorPage />, { path: `/line-simulator?line=${saved.id}&autorun=1`, route: "/line-simulator" });
    expect(await screen.findByTestId("line-results")).toBeInTheDocument();
    expect(screen.getByText(/Simulated results only/)).toBeInTheDocument();
  });
});

describe("order shortcut", () => {
  const step = (step_number: number, machine_type: string, cycle: string, setup_minutes = 30) =>
    ({ id: `step-${step_number}`, step_number, machine_type, setup_minutes, cycle_seconds_per_part: cycle });
  const machine = (code: string, machine_type: string, status: "idle" | "down" = "idle") =>
    ({ id: code, code, name: code, machine_type, status, floor_x: 0, floor_y: 0 });
  const line = (id: string, part: string | null, quantity = "50") =>
    ({ id, line_number: Number(id.slice(-1)), part_id: part, part_number_text: part, revision_text: "A", quantity, unit_price: null });
  const machinesOf = (design: ReturnType<typeof designFromOrder>) => design.blocks.filter((block) => block.kind === "machine");

  it("follows the route in order and uses the plan's machine", () => {
    const design = designFromOrder({
      line: line("line-1", "P-1"), dueHour: 48, plannedCodes: ["MILL-02"],
      steps: [step(2, "cnc_mill", "120.50"), step(1, "cnc_lathe", "60")],
      machines: [machine("LATHE-01", "cnc_lathe", "down"), machine("LATHE-02", "cnc_lathe"), machine("MILL-01", "cnc_mill"), machine("MILL-02", "cnc_mill")],
    });
    expect(design.blocks.map((block) => block.name)).toEqual(["Material in", "LATHE-02", "MILL-02", "Ship out"]);
    expect(machinesOf(design)[1]).toMatchObject({ cycleSeconds: 120.5, setupMinutes: 30, machineType: "cnc_mill" });
    expect(design.links.map((entry) => [entry.from, entry.to])).toEqual([0, 1, 2].map((index) => [design.blocks[index].id, design.blocks[index + 1].id]));
    expect(design.jobs).toMatchObject([{ name: "P-1", quantity: 50, dueHour: 48 }]);
  });

  it("names a repeated machine by its step and keeps a step with no machine", () => {
    const design = designFromOrder({
      line: line("line-1", "P-1"), dueHour: 0, plannedCodes: [], machines: [machine("MILL-01", "cnc_mill")],
      steps: [step(1, "cnc_mill", "60"), step(2, "packing", "20"), step(3, "cnc_mill", "60")],
    });
    expect(machinesOf(design).map((block) => block.name)).toEqual(["MILL-01", "Packing 1", "MILL-01 (3)"]);
  });

  const order = { ...orders[0], id: "order-sim", order_number: "SO-SIM-1", lines: [line("line-1", null), line("line-2", "P-2"), line("line-3", "P-3", "20")] };
  registerMock("GET", "/orders/order-sim", () => order);
  registerMock("GET", "/orders/order-empty", () => ({ ...order, id: "order-empty", lines: [line("line-1", "P-4")] }));
  registerMock("GET", "/orders/order-unread", () => ({ ...order, id: "order-unread", lines: [line("line-1", null)] }));
  registerMock("GET", "/orders/order-sim/plan-options", () => [{ is_recommended: true, status: "proposed", finish_date: "2027-01-06", machine_load: {} }]);
  registerMock("GET", "/parts/P-2/routing", () => [step(1, "cnc_lathe", "60")]);
  registerMock("GET", "/parts/P-3/routing", () => [step(1, "cnc_mill", "60"), step(2, "packing", "20", 0)]);
  registerMock("GET", "/parts/P-4/routing", () => []);
  const openSimulator = (orderId: string) =>
    renderPage(<LineSimulatorPage />, { path: `/line-simulator?order=${orderId}`, route: "/line-simulator" });

  it("builds and runs the order's line, and switches to its other part", async () => {
    logInAs("planner");
    openSimulator("order-sim");
    const results = await screen.findByTestId("line-results");
    expect(within(results).getByText("Good parts").nextSibling).toHaveTextContent("50");
    expect(screen.getByLabelText("Line name")).toHaveValue("SO-SIM-1 · P-2");
    expect(screen.getByTestId("line-order")).toHaveTextContent("The order's plan finishes on 06 Jan 2027.");
    expect(within(results).queryByText("On time")).not.toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText("Part"), "line-3");
    await waitFor(() => expect(screen.getByLabelText("Line name")).toHaveValue("SO-SIM-1 · P-3"));
    expect(blocks()).toHaveLength(4);
    await waitFor(() => expect(within(screen.getByTestId("line-results")).getByText("Good parts").nextSibling).toHaveTextContent("20"));
    await userEvent.click(screen.getByRole("button", { name: "New" }));
    expect(screen.queryByTestId("line-order")).not.toBeInTheDocument();
  });

  it("says why when the part has no machine steps", async () => {
    logInAs("planner");
    openSimulator("order-empty");
    expect(await screen.findByRole("alert")).toHaveTextContent("This part has no machine steps yet.");
  });

  const openOrder = (orderId: string) => renderPage(<OrderDetailPage />, { path: `/orders/${orderId}`, route: "/orders/:orderId" });

  it("shows the button on the order to people who can use the simulator", async () => {
    logInAs("planner");
    openOrder("order-sim");
    expect(await screen.findByRole("link", { name: "Try in simulator" })).toHaveAttribute("href", "/line-simulator?order=order-sim");
  });

  it("hides the button without permission or before a part is known", async () => {
    logInAs("sales");
    const { unmount } = openOrder("order-sim");
    await screen.findByRole("button", { name: "Ask Ping" });
    expect(screen.queryByTestId("open-simulator")).not.toBeInTheDocument();
    unmount();
    logInAs("planner");
    openOrder("order-unread");
    await screen.findByRole("button", { name: "Ask Ping" });
    expect(screen.queryByTestId("open-simulator")).not.toBeInTheDocument();
  });
});

describe("unsaved line", () => {
  it("asks before leaving the page, logging out or closing the window", async () => {
    logInAs("manager");
    const { router } = renderPage(<LineSimulatorPage />);
    expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "CNC lathe" }));
    expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(false);

    const proceed = vi.fn();
    act(() => { window.dispatchEvent(new CustomEvent("workspace-leave", { cancelable: true, detail: { proceed } })); });
    fireEvent.click(within(screen.getByRole("dialog", { name: "Discard changes?" })).getByRole("button", { name: "Cancel" }));
    expect(proceed).not.toHaveBeenCalled();

    await act(async () => { await router.navigate("/other"); });
    expect(blocks()).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
    expect(await screen.findByText("Other page")).toBeInTheDocument();
  });

  it("stops at the 100 blocks the server can save, and shows the number that is used", () => {
    logInAs("manager");
    renderPage(<LineSimulatorPage />);
    const add = screen.getByRole("button", { name: "CNC lathe" });
    fireEvent.click(add);
    const cycle = screen.getByLabelText("Cycle time per part (s)");
    fireEvent.change(cycle, { target: { value: "-5" } });
    fireEvent.blur(cycle);
    expect(cycle).toHaveValue(0);
    for (let added = 0; added < 100; added++) fireEvent.click(add);
    expect(blocks()).toHaveLength(100);
    expect(screen.getByText(/at most 100 blocks/)).toBeInTheDocument();
  });
});
