import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, NavLink, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dropKeptCampus } from "../../src/pages/factory-floor/campus/kept-campus";
import { useGuide } from "../../src/global/guide/guide-store";
import { installFloorMocks } from "../../src/pages/factory-floor/mocks";
import { logInAs } from "./helpers";

const campus = vi.hoisted(() => ({
  startOpen: vi.fn(),
  handlers: null as { onOpenRoof: () => void } | null,
  view: Object.fromEntries(["setFloor", "setDark", "setMotion", "setCovered", "setRoof", "playOpening", "standBefore", "stepBack", "deliverTo", "zoom", "turn", "reset", "pause", "destroy", "setEditor"]
    .map((name) => [name, vi.fn()])),
}));
vi.mock("../../src/api/client", async (importOriginal) => (await import("./mock-api")).mockedClient(importOriginal));
vi.mock("../../src/pages/factory-floor/campus/campus-view", () => ({
  createCampusView: (_canvas: unknown, handlers: { onOpenRoof: () => void }, startOpen: boolean) => { campus.handlers = handlers; campus.startOpen(startOpen); return campus.view; },
}));

async function openFloor(address: string) {
  const { FactoryFloor } = await import("../../src/pages/factory-floor/FactoryFloor");
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <RouterProvider router={createMemoryRouter([{ path: "/", element: <><NavLink to="/">Menu entry</NavLink><FactoryFloor /></> }], { initialEntries: [address] })} />
  </QueryClientProvider>);
}

beforeEach(() => {
  vi.stubGlobal("WebGL2RenderingContext", class {});
  dropKeptCampus();
  localStorage.clear();
  useGuide.getState().stop();
  vi.clearAllMocks();
  installFloorMocks();
  logInAs("manager");
});
afterEach(() => vi.unstubAllGlobals());

it("plays the opening on every press of the menu entry and closes an open machine", async () => {
  await openFloor("/");
  await waitFor(() => expect(campus.startOpen).toHaveBeenCalledOnce());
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
  await waitFor(() => expect(campus.startOpen).toHaveBeenCalledOnce());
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
  await waitFor(() => expect(campus.startOpen).toHaveBeenCalledOnce());
  expect(campus.startOpen).toHaveBeenCalledWith(true);
  expect(await screen.findByTestId("machine-drawer")).toBeInTheDocument();
  expect(campus.view.playOpening).not.toHaveBeenCalled();
});

it("keeps the factory while another page is open instead of building it again", async () => {
  const firstVisit = await openFloor("/");
  await waitFor(() => expect(campus.startOpen).toHaveBeenCalledOnce());
  const canvas = document.querySelector("canvas");
  firstVisit.unmount();
  expect(campus.view.pause).toHaveBeenCalledOnce();
  await openFloor("/");
  await waitFor(() => expect(document.querySelector("canvas")).toBe(canvas));
  // Going away closed the roof, and it stays closed until someone opens it.
  expect(await screen.findByRole("button", { name: "Open roof" })).toBeInTheDocument();
  expect(campus.view.setRoof).toHaveBeenLastCalledWith(false);
  expect(campus.view.playOpening).not.toHaveBeenCalled();
  await userEvent.click((await screen.findAllByRole("button", { name: /LASER-01/ }))[0]);
  expect(campus.view.standBefore).toHaveBeenCalledOnce();
  expect(campus.startOpen).toHaveBeenCalledOnce();
  expect(campus.view.destroy).not.toHaveBeenCalled();
});

it("opens the roof when the closed factory is pressed", async () => {
  await openFloor("/");
  await waitFor(() => expect(campus.startOpen).toHaveBeenCalledOnce());
  await userEvent.click(await screen.findByRole("button", { name: "Close roof" }));
  expect(campus.view.setRoof).toHaveBeenLastCalledWith(false);
  act(() => campus.handlers!.onOpenRoof());
  expect(campus.view.setRoof).toHaveBeenLastCalledWith(true);
  expect(screen.getByRole("button", { name: "Close roof" })).toBeInTheDocument();
});

it("edits in the same factory and gives it back when the editor closes", async () => {
  logInAs("admin");
  await openFloor("/");
  await waitFor(() => expect(campus.startOpen).toHaveBeenCalledOnce());
  const canvas = document.querySelector("canvas");
  await userEvent.click(await screen.findByRole("button", { name: "Edit floor" }));
  expect(await screen.findByRole("heading", { name: "Edit floor" })).toBeInTheDocument();
  expect(document.querySelector("canvas")).toBe(canvas);
  expect(campus.view.setEditor).toHaveBeenLastCalledWith(expect.any(Function));
  // Things on the floor stay reachable without a mouse, also the road that the usual view leaves out.
  expect(screen.getByRole("button", { name: /^CNC Lathe 1,/ })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Road / apron" })).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Exit edit mode" }));
  expect(await screen.findByRole("heading", { name: "Factory floor" })).toBeInTheDocument();
  expect(document.querySelector("canvas")).toBe(canvas);
  expect(campus.view.setEditor).toHaveBeenLastCalledWith(null);
  expect(campus.startOpen).toHaveBeenCalledOnce();
  expect(screen.queryByRole("button", { name: "About the map" })).toBeNull();
});

it("hides the machine list, remembers it, and opens it when Ping's guide points there", async () => {
  const workspace = () => document.querySelector(".floor-workspace");
  const firstVisit = await openFloor("/");
  expect(workspace()).not.toHaveAttribute("data-list-hidden");
  await userEvent.click(await screen.findByRole("button", { name: "Hide panel" }));
  expect(workspace()).toHaveAttribute("data-list-hidden");
  firstVisit.unmount();
  await openFloor("/");
  expect(await screen.findByRole("button", { name: "Show panel" })).toHaveAttribute("aria-expanded", "false");
  act(() => useGuide.getState().start({ title: "Guide", steps: [{ path: "/", text: "Press the machine.", target: "machine-list", ping_prompt: null }] }));
  expect(workspace()).not.toHaveAttribute("data-list-hidden");
  act(() => useGuide.getState().stop());
  expect(workspace()).toHaveAttribute("data-list-hidden");
  await userEvent.click(screen.getByRole("button", { name: "Show panel" }));
  expect(workspace()).not.toHaveAttribute("data-list-hidden");
});
