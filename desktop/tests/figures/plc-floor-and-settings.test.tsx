import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __answerFromMockForTests, emitMockEvent } from "../../src/api/client";
import type { FloorOut } from "../../src/api/types";
import { useGuide } from "../../src/global/guide/guide-store";
import { FactoryFloor } from "../../src/pages/factory-floor/FactoryFloor";
import { installFloorMocks } from "../../src/pages/factory-floor/mocks";
import { SettingsPage } from "../../src/pages/settings/SettingsPage";
import "../../src/pages/settings/mocks";
import "../../src/components/mocks";
import { useAuthStore } from "../../src/shell/auth-store";

describe("PLC floor badges, Ping Guide deep-link, and Settings PLC panel", () => {
  let client: QueryClient;

  beforeEach(() => {
    installFloorMocks();
    useGuide.getState().stop();
    useAuthStore.setState({
      token: "test-token",
      user: { id: "u1", name: "Admin", email: "admin@factory.local", role: "admin", is_active: true, capabilities: [] } as never,
      ready: true,
    });
    client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  });

  afterEach(() => {
    client.clear();
    useGuide.getState().stop();
    vi.unstubAllGlobals();
  });

  it("renders on-floor PLC badges and opens machine drawer + Ping Guide via ?machine=...&guide=1", async () => {
    const baseFloor = await __answerFromMockForTests("GET", "/floor", undefined) as FloorOut;
    const floorWithPlc: FloorOut = {
      ...baseFloor,
      machines: baseFloor.machines.map((m, idx) =>
        idx === 0
          ? { ...m, telemetry: { source: "plc", state: "disconnected", last_ok_at: "2026-12-11T01:00:00Z" } }
          : idx === 1
            ? { ...m, telemetry: { source: "plc", state: "live", last_ok_at: "2026-12-11T01:00:00Z" } }
            : m,
      ),
    };
    const first = floorWithPlc.machines[0];
    const second = floorWithPlc.machines[1];
    let floorLoads = 0;

    vi.stubGlobal("fetch", vi.fn(async (input: string) => {
      const path = input.split("/api")[1];
      if (path === "/floor") {
        floorLoads++;
        return Response.json(floorWithPlc);
      }
      if (path === `/machines/${encodeURIComponent(first.code)}/guide`) {
        return Response.json({
          order_id: first.id,
          order_number: first.code,
          code: "plc_disconnected",
          title: "PLC connection lost",
          fix: `${first.code} lost its PLC connection.`,
          capability: "floor.view",
          owner: "system",
          steps: [{ path: `/?machine=${first.code}`, text: "Inspect telemetry", target: `machine:${first.code}`, ping_prompt: null }],
          glow: [`machine:${first.code}`],
          link: `/?machine=${first.code}&guide=1`,
        });
      }
      return Response.json(await __answerFromMockForTests("GET", path, undefined));
    }));

    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/?machine=${first.code}&guide=1`]}>
          <Routes>
            <Route path="/" element={<FactoryFloor />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const offlineBadge = await screen.findByTestId(`plc-badge-${first.code}`);
    expect(offlineBadge).toHaveAttribute("data-plc-state", "disconnected");
    const liveBadge = await screen.findByTestId(`plc-badge-${second.code}`);
    expect(liveBadge).toHaveAttribute("data-plc-state", "live");

    // Deep-link auto-opened the machine drawer with its PLC badge & telemetry notice
    expect(await screen.findByTestId("machine-drawer")).toBeInTheDocument();
    expect(screen.getByTestId("drawer-plc-badge")).toHaveTextContent(/PLC Offline/i);

    // ?guide=1 started the Ping Guide on the disconnected PLC machine
    await waitFor(() => expect(useGuide.getState().guide?.code).toBe("plc_disconnected"));

    // Live plc_telemetry notification triggers a floor refresh
    const before = floorLoads;
    act(() => emitMockEvent({
      type: "notification",
      at: "2026-12-11T01:01:00Z",
      data: { user_ids: ["u1"], kind: "plc_telemetry", title: `${first.code}: telemetry live`, body: "Recovered", link: "/" },
    }));
    await waitFor(() => expect(floorLoads).toBeGreaterThan(before));
  });

  it("opens Settings PLC tab via ?tab=plc, probes OpenPLC, and switches telemetry source", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
      const path = input.split("/api")[1];
      const method = (init?.method ?? "GET").toUpperCase() as "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      return Response.json(await __answerFromMockForTests(method, path, body));
    }));

    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/settings?tab=plc"]}>
          <Routes>
            <Route path="/settings" element={<SettingsPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByTestId("plc-settings-tab")).toBeInTheDocument();
    expect(await screen.findByText("LATHE-01")).toBeInTheDocument();
    expect(screen.getByText("15.00 kW")).toBeInTheDocument();

    // Run Probe
    fireEvent.click(screen.getByTestId("plc-probe-btn"));
    const probeResult = await screen.findByTestId("plc-probe-result");
    expect(probeResult).toHaveTextContent(/OpenPLC probe succeeded/i);
    expect(probeResult).toHaveTextContent(/v2/);

    // Switch MILL-01 source to PLC
    const select = screen.getByLabelText("Telemetry source for MILL-01") as HTMLSelectElement;
    expect(select.value).toBe("simulator");
    fireEvent.change(select, { target: { value: "plc" } });
    await waitFor(() => expect(select.value).toBe("plc"));
  });
});
