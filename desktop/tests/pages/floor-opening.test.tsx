import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, NavLink } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installFloorMocks } from "../../src/pages/factory-floor/mocks";
import { logInAs } from "./helpers";

const campus = vi.hoisted(() => ({
  startOpen: vi.fn(),
  view: Object.fromEntries(["setFloor", "setDark", "setMotion", "setCovered", "setRoof", "playOpening", "standBefore", "stepBack", "deliverTo", "zoom", "turn", "reset", "destroy"]
    .map((name) => [name, vi.fn()])),
}));
vi.mock("../../src/api/client", async (importOriginal) => (await import("./mock-api")).mockedClient(importOriginal));
vi.mock("../../src/pages/factory-floor/campus/campus-view", () => ({
  createCampusView: (_canvas: unknown, _handlers: unknown, startOpen: boolean) => { campus.startOpen(startOpen); return campus.view; },
}));

async function openFloor(address: string) {
  const { FactoryFloor } = await import("../../src/pages/factory-floor/FactoryFloor");
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={[address]}><NavLink to="/">Menu entry</NavLink><FactoryFloor /></MemoryRouter>
  </QueryClientProvider>);
  await waitFor(() => expect(campus.startOpen).toHaveBeenCalledOnce());
}

beforeEach(() => {
  vi.stubGlobal("WebGL2RenderingContext", class {});
  vi.clearAllMocks();
  installFloorMocks();
  logInAs("manager");
});
afterEach(() => vi.unstubAllGlobals());

it("plays the opening on every press of the menu entry and closes an open machine", async () => {
  await openFloor("/");
  expect(campus.startOpen).toHaveBeenCalledWith(false);
  expect(campus.view.playOpening).not.toHaveBeenCalled();
  await userEvent.click(screen.getAllByRole("button", { name: /LASER-01/ })[0]);
  expect(await screen.findByTestId("machine-drawer")).toBeInTheDocument();
  await userEvent.click(screen.getByText("Menu entry"));
  expect(screen.queryByTestId("machine-drawer")).toBeNull();
  await userEvent.click(screen.getByText("Menu entry"));
  expect(campus.view.playOpening).toHaveBeenCalledTimes(2);
});

it("walks up to a pressed machine and steps back when it is closed", async () => {
  await openFloor("/");
  await userEvent.click(screen.getAllByRole("button", { name: /LASER-01/ })[0]);
  await screen.findByTestId("machine-drawer");
  expect(campus.view.standBefore).toHaveBeenCalledOnce();
  expect(screen.queryByRole("button", { name: "Close roof" })).toBeNull();
  campus.view.stepBack.mockClear();
  await userEvent.click(screen.getByRole("button", { name: "Whole factory" }));
  expect(screen.queryByTestId("machine-drawer")).toBeNull();
  expect(campus.view.stepBack).toHaveBeenCalledOnce();
});

it("goes straight to the machine when a link names one", async () => {
  await openFloor("/?machine=LASER-01");
  expect(campus.startOpen).toHaveBeenCalledWith(true);
  expect(await screen.findByTestId("machine-drawer")).toBeInTheDocument();
  expect(campus.view.playOpening).not.toHaveBeenCalled();
});
