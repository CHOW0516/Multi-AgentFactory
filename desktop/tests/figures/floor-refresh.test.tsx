import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __answerFromMockForTests, emitMockEvent } from "../../src/api/client";
import type { FloorOut } from "../../src/api/types";
import { FactoryFloor } from "../../src/pages/factory-floor/FactoryFloor";
import { installFloorMocks } from "../../src/pages/factory-floor/mocks";
import { floorKey } from "../../src/pages/factory-floor/model";
import { createRefresher, FLOOR_REFRESH_MS } from "../../src/pages/factory-floor/refresh-scheduler";
import { useAuthStore } from "../../src/shell/auth-store";

const at = "2026-11-25T00:00:00Z";

describe("createRefresher", () => {
  let client: QueryClient;
  let pending: Array<() => void>;
  let starts: number;
  beforeEach(() => {
    vi.useFakeTimers();
    pending = []; starts = 0;
    client = new QueryClient();
    vi.spyOn(client, "invalidateQueries").mockImplementation(() => {
      starts++;
      return new Promise<void>((resolve) => pending.push(resolve));
    });
  });
  afterEach(() => vi.useRealTimers());
  const settle = async () => { pending.splice(0).forEach((resolve) => resolve()); await vi.advanceTimersByTimeAsync(0); };

  it("turns a burst into one refetch now and one trailing refetch, never overlapping", async () => {
    const refresher = createRefresher(client, floorKey);
    for (let index = 0; index < 20; index++) refresher.request();
    await vi.advanceTimersByTimeAsync(0);
    expect(starts).toBe(1);
    for (let index = 0; index < 20; index++) refresher.request(); // arrive while the first is loading
    await vi.advanceTimersByTimeAsync(FLOOR_REFRESH_MS * 3);
    expect(starts).toBe(1);
    await settle();
    await vi.advanceTimersByTimeAsync(FLOOR_REFRESH_MS);
    expect(starts).toBe(2);
    await settle();
    await vi.advanceTimersByTimeAsync(FLOOR_REFRESH_MS * 3);
    expect(starts).toBe(2); // nothing arrived since: no further request
  });

  it("spaces refetches by the interval and stays eventually fresh", async () => {
    const refresher = createRefresher(client, floorKey);
    refresher.request();
    await vi.advanceTimersByTimeAsync(0);
    await settle();
    refresher.request();
    await vi.advanceTimersByTimeAsync(FLOOR_REFRESH_MS - 1);
    expect(starts).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(starts).toBe(2);
  });

  it("drops queued work when stopped", async () => {
    const refresher = createRefresher(client, floorKey);
    refresher.request();
    refresher.stop();
    await vi.advanceTimersByTimeAsync(FLOOR_REFRESH_MS * 2);
    expect(starts).toBe(0);
  });
});

describe("factory floor live refresh", () => {
  let client: QueryClient;
  let floor: FloorOut;
  let floorRequests: number;
  let release: Array<() => void>;
  beforeEach(async () => {
    installFloorMocks();
    useAuthStore.setState({ token: null, user: null, ready: true });
    client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    floor = await __answerFromMockForTests("GET", "/floor", undefined) as FloorOut;
    floorRequests = 0; release = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string) => {
      if (input.split("/api")[1] === "/floor") {
        floorRequests++;
        if (floorRequests > 1) await new Promise<void>((resolve) => release.push(resolve)); // later loads are slow
        return Response.json(floor);
      }
      return Response.json(await __answerFromMockForTests("GET", input.split("/api")[1], undefined));
    }));
  });
  afterEach(() => { client.clear(); vi.unstubAllGlobals(); });

  it("shows a status change at once while a burst of events costs at most two more loads", async () => {
    render(<QueryClientProvider client={client}><MemoryRouter><FactoryFloor /></MemoryRouter></QueryClientProvider>);
    const bay = await screen.findByRole("button", { name: /CNC Lathe 1, Running/ });
    const light = bay.querySelector("[data-stack-light]");
    const machine = floor.machines.find((item) => item.code === "LATHE-01")!;
    expect(floorRequests).toBe(1);
    act(() => emitMockEvent({ type: "machine_status_changed", at, data: { machine_id: machine.id, status: "down" } }));
    await waitFor(() => expect(light).toHaveAttribute("data-status", "down")); // without waiting for the slow reload
    act(() => {
      for (let index = 0; index < 19; index++) emitMockEvent({ type: "order_state_changed", at, data: { order_id: "o", state: "IN_PRODUCTION" } } as never);
    });
    await waitFor(() => expect(floorRequests).toBe(2));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(floorRequests).toBe(2); // the first reload is still loading, so no cancelled-and-restarted copies
    await act(async () => { release.splice(0).forEach((resolve) => resolve()); });
    await waitFor(() => expect(floorRequests).toBe(3), { timeout: 3000 }); // one trailing refresh for what arrived meanwhile
    await act(async () => { release.splice(0).forEach((resolve) => resolve()); });
    await new Promise((resolve) => setTimeout(resolve, FLOOR_REFRESH_MS + 100));
    expect(floorRequests).toBe(3);
  });

  it("refreshes the floor after a PLC raw count event even without a status change", async () => {
    render(<QueryClientProvider client={client}><MemoryRouter><FactoryFloor /></MemoryRouter></QueryClientProvider>);
    await screen.findByRole("button", { name: /CNC Lathe 1, Running/ });
    const machine = floor.machines.find((item) => item.code === "LATHE-01")!;
    expect(floorRequests).toBe(1);
    act(() => emitMockEvent({
      type: "agent_message",
      at,
      data: {
        message_id: "00000000-0000-4000-8000-000000000099",
        correlation_id: "00000000-0000-4000-8000-000000000098",
        order_id: null,
        type: "event",
        from_agent: "plc",
        to_agent: null,
        action: "event.machine.raw",
        status: "ok",
        payload: { machine_id: machine.id, kind: "count", value: "102", at },
        sent_at: at,
      },
    } as never));
    await waitFor(() => expect(floorRequests).toBe(2), { timeout: 2000 });
    await act(async () => { release.splice(0).forEach((resolve) => resolve()); });
  });
});
