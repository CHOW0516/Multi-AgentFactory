import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, expect, it, vi } from "vitest";
import { ApiError, apiFetch } from "../../src/api/client";
import type { SiteArea, SiteChoice } from "../../src/api/types";
import { demoFloorSite } from "../../src/pages/factory-floor/demo-site";
import { SettingsPage } from "../../src/pages/settings/SettingsPage";
import { frontSide, onGlobe, rectBetween } from "../../src/pages/settings/site-map";
import { logInAs, renderPage } from "./helpers";

vi.mock("../../src/api/client", async (original) => ({
  ...await original<typeof import("../../src/api/client")>(), apiFetch: vi.fn(),
}));

const one = (id: string, x: number, z: number, width: number, depth: number) => ({
  id, kind: "industrial" as const, levels: null, height: null, rect: { x, z, width, depth, angle: 0 },
  outline: [[x - width / 2, z - depth / 2], [x + width / 2, z - depth / 2], [x + width / 2, z + depth / 2], [x - width / 2, z + depth / 2]] as [number, number][],
});
const area: SiteArea = {
  latitude: 3, longitude: 101, radius: 450, grounds: [], roads: [{ kind: "street", line: [[-100, 40], [100, 40]] }],
  buildings: [one("a", 0, 0, 60, 40), one("b", 100, 0, 30, 30)],
};
let site: unknown;
let sent: { method: string; path: string; body: unknown }[];
let areaError: ApiError | null;
let forgot: boolean;
let direct: boolean; // the map services can be asked from here, not only through the server

beforeEach(() => {
  [site, sent, areaError, forgot, direct] = [null, [], null, false, false];
  vi.mocked(apiFetch).mockImplementation((async (path: string, options: { method?: string; body?: unknown } = {}) => {
    const method = options.method ?? "GET";
    if (path.startsWith("/floor/site") && method !== "GET") sent.push({ method, path, body: options.body });
    if (path === "/floor/site") {
      if (method === "PUT" && forgot) { forgot = false; throw new ApiError(503, "The map service did not answer. Try again in a minute."); }
      if (method === "PUT") site = demoFloorSite(options.body as SiteChoice, "v1", area);
      if (method === "DELETE") site = null;
      return site;
    }
    if (path === "/floor/site/search") return [{ label: "Jalan <b>Utas</b>", latitude: 3, longitude: 101 }];
    if (path.endsWith("/question") && !direct) throw new ApiError(404, "Not Found");
    if (path === "/floor/site/search/question") return { url: "https://map.test/search?q=Jalan+Utas" };
    if (path === "/floor/site/question") return { urls: ["https://map.test/ask", "https://map.test/second"], query: "around" };
    if (path === "/floor/site/area") { if (areaError) throw areaError; return area; }
    return path === "/settings" ? { app_mode: "demo", values: {} } : [];
  }) as typeof apiFetch);
  logInAs("admin");
});

async function openMap() {
  const page = renderPage(<SettingsPage />, { path: "/settings?tab=location", route: "/settings" });
  fireEvent.change(await screen.findByLabelText("Address or coordinates"), { target: { value: " Jalan Utas " } });
  fireEvent.click(screen.getByRole("button", { name: "Search" }));
  fireEvent.click(await screen.findByRole("button", { name: "Jalan <b>Utas</b>" })); // shown as text
  return page;
}

it("turns the front as the server does", () => {
  const facing = (angle: number, front: number) => { const { x, z } = frontSide(angle, front); return [Math.round(x * 100) / 100 + 0, Math.round(z * 100) / 100 + 0]; };
  expect(facing(0, 0)).toEqual([0, 1]);
  expect(facing(0, 1)).toEqual([-1, 0]);
  expect(facing(90, 0)).toEqual([0, 1]);
  expect(facing(170, 0)).toEqual([0.17, 0.98]);
  expect([0, 90, 170].map((angle) => frontSide(angle, 0).shortSide)).toEqual([false, true, false]);
  expect(frontSide(0, 1).shortSide).toBe(true);
  const turned = demoFloorSite({ label: "", latitude: 3, longitude: 101, building_id: "a", rect: area.buildings[0].rect, front: 1 }, "1", area);
  expect(turned.building).toEqual({ width: 40, depth: 60 });
  expect(turned.buildings).toHaveLength(1);
});

it("finds a place, picks a building, turns the front, saves, and changes the floor at once", async () => {
  const { client, container } = await openMap();
  await screen.findByRole("group", { name: /Map of the buildings/ });
  const shape = container.querySelector("[data-building='0']")!;
  fireEvent.pointerDown(shape, { button: 0, clientX: 5, clientY: 5 });
  fireEvent.pointerUp(shape, { button: 0, clientX: 5, clientY: 5 });
  expect(screen.getByText("Industrial building, 60 × 40 m")).toBeInTheDocument();
  expect(screen.getByTestId("site-front")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Turn front" }));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("Saved. The factory floor now shows this place.")).toBeInTheDocument();
  expect(sent.at(-1)).toEqual({ method: "PUT", path: "/floor/site", body: { label: "Jalan <b>Utas</b>", latitude: 3, longitude: 101, building_id: "a", rect: area.buildings[0].rect, front: 1 } });
  expect(client.getQueryData(["floor-site"])).toMatchObject({ version: "v1" });
  expect(screen.getByRole("link", { name: "See it on the factory floor" })).toHaveAttribute("href", "/");

  fireEvent.click(screen.getByRole("button", { name: "Use the drawn scenery" }));
  expect(sent.at(-1)!.method).toBe("PUT"); // asks first
  fireEvent.click(screen.getAllByRole("button", { name: "Use the drawn scenery" }).at(-1)!);
  await waitFor(() => expect(client.getQueryData(["floor-site"])).toBeNull());
  expect(sent.at(-1)!.method).toBe("DELETE");
});

it("asks the map service itself, and brings the map again when the server forgot it", async () => {
  const answer = { elements: [] };
  const places = [{ display_name: "Jalan Utas", lat: "3", lon: "101" }];
  const ask = vi.fn(async (url: string) => new Response(JSON.stringify(url.includes("search") ? places : answer)));
  vi.stubGlobal("fetch", ask);
  forgot = direct = true;
  await openMap();
  fireEvent.click(await screen.findByRole("button", { name: /30 × 30 m/ }));
  expect(sent).toContainEqual({ method: "POST", path: "/floor/site/search", body: { query: "Jalan Utas", answer: places } });
  expect(ask).toHaveBeenCalledWith("https://map.test/ask", expect.objectContaining({ method: "POST", credentials: "omit" }));
  const brought = { method: "POST", path: "/floor/site/area", body: { latitude: 3, longitude: 101, answer } };
  expect(sent.at(-1)).toEqual(brought);
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("Saved. The factory floor now shows this place.")).toBeInTheDocument();
  expect(sent.slice(-4).map(({ method, path }) => `${method} ${path}`)).toEqual(["PUT /floor/site", "POST /floor/site/question", "POST /floor/site/area", "PUT /floor/site"]);
});

it("asks a busy map service again", async () => {
  direct = true;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
  try {
    const ask = vi.fn(async () => new Response("[]")).mockResolvedValueOnce(new Response("", { status: 429 }));
    vi.stubGlobal("fetch", ask);
    renderPage(<SettingsPage />, { path: "/settings?tab=location", route: "/settings" });
    fireEvent.change(await screen.findByLabelText("Address or coordinates"), { target: { value: "Jalan Utas" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => expect(sent.at(-1)).toMatchObject({ path: "/floor/site/search", body: { answer: [] } }), { timeout: 4000 });
    expect(ask).toHaveBeenCalledTimes(2);
  } finally { vi.useRealTimers(); }
});

it("asks the next map server when the first one hangs", async () => {
  direct = true;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
  try {
    const answers: Record<string, string> = { "https://map.test/search?q=Jalan+Utas": "[]", "https://map.test/second": '{"elements":[]}' };
    vi.stubGlobal("fetch", vi.fn((url: string) => url in answers ? Promise.resolve(new Response(answers[url])) : new Promise(() => {})));
    await openMap();
    await act(() => vi.advanceTimersByTimeAsync(5500));
    expect(await screen.findByRole("button", { name: /30 × 30 m/ }, { timeout: 4000 })).toBeInTheDocument();
    expect(sent.at(-1)).toMatchObject({ path: "/floor/site/area", body: { answer: { elements: [] } } });
  } finally { vi.useRealTimers(); }
});

it("works from the keyboard, also for a building that is not on the map", async () => {
  await openMap();
  fireEvent.click(await screen.findByRole("button", { name: /30 × 30 m/ }));
  expect(screen.getByText("Industrial building, 30 × 30 m")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Choose another building" }));
  fireEvent.click(screen.getByRole("button", { name: "My building is not on the map" }));
  const map = screen.getByRole("group", { name: /Map of the buildings/ });
  fireEvent.keyDown(map, { key: "ArrowRight" });
  fireEvent.keyDown(map, { key: "Enter" });
  expect(screen.getByText("Your own box, 40 × 30 m")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(sent.at(-1)).toMatchObject({ method: "PUT", body: { building_id: null, rect: { x: 125, z: 0, width: 40, depth: 30 } } }));
});

it("says when the map service does not answer and tries again", async () => {
  areaError = new ApiError(503, "The map service did not answer. Try again in a minute.");
  await openMap();
  expect(await screen.findByRole("alert")).toHaveTextContent("The map service did not answer.");
  areaError = null;
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByRole("group", { name: /Map of the buildings/ })).toBeInTheDocument();
});

it("measures on the globe and between two corners", () => {
  expect(onGlobe({ latitude: 3, longitude: 101 }, 0, -1111.32)).toEqual({ latitude: expect.closeTo(3.01, 6), longitude: 101 });
  expect(rectBetween([10, 20], [-10, 0])).toEqual({ x: 0, z: 10, width: 20, depth: 20, angle: 0 });
});

it("shows the map credit once per start, folds it away and shows it again on request", async () => {
  vi.resetModules(); // a new start of the app
  const { MapCredit } = await import("../../src/pages/factory-floor/campus/MapCredit");
  const client = new QueryClient();
  client.setQueryData(["floor-site"], null);
  const page = () => <QueryClientProvider client={client}><canvas data-live-canvas="" /><MapCredit /></QueryClientProvider>;
  vi.useFakeTimers();
  try {
    const first = render(page());
    expect(screen.queryByRole("button")).toBeNull(); // the drawn scenery owes nobody a credit
    act(() => { client.setQueryData(["floor-site"], { version: "v1" }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    const button = () => screen.getByRole("button", { name: "About the map" });
    expect(button()).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("link", { name: "© OpenStreetMap contributors" })).toHaveAttribute("href", "https://www.openstreetmap.org/copyright");
    act(() => { vi.advanceTimersByTime(5000); });
    expect(button()).toHaveAttribute("aria-expanded", "false");
    first.unmount();
    render(page());
    expect(button()).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(button());
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(button()).toHaveAttribute("aria-expanded", "true");
    fireEvent.pointerDown(document.querySelector("canvas")!);
    expect(button()).toHaveAttribute("aria-expanded", "false");
  } finally {
    vi.useRealTimers();
  }
});
