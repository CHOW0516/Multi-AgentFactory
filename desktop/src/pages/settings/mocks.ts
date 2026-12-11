import { registerMock } from "../../api/client";
import type { PlcAdminMachine } from "../../api/types";
import { DEFAULT_CAPABILITIES } from "../../components/roles";

// Master data mocks (users, machines, shifts, holidays, settings) live in components/mocks.ts.
registerMock("POST", "/demo/reset", () => ({ status: "ok" }));

// Department permissions (mock mode only; the real list lives in backend app/core/permissions.py).
const mockGrants: Record<string, string[]> = Object.fromEntries(
  Object.entries(DEFAULT_CAPABILITIES).map(([role, capabilities]) => [role, [...(capabilities ?? [])]]),
);
const mockCapabilities = [...new Set(Object.values(mockGrants).flat()), "settings.manage", "permissions.manage", "mail.connect", "layout.edit"];
const mockPermissions = () => ({
  capabilities: mockCapabilities.map((key) => ({ key, description: key, admin_only: ["settings.manage", "permissions.manage", "mail.connect", "layout.edit"].includes(key) })),
  departments: ["manager", "sales", "planner", "store"],
  grants: mockGrants,
});
registerMock("GET", "/admin/permissions", () => mockPermissions());
registerMock("PUT", "/admin/permissions/:role", ({ params, body }) => {
  mockGrants[params.role] = (body as { capabilities: string[] }).capabilities;
  return mockPermissions();
});

const mockPlcMachines: PlcAdminMachine[] = [
  {
    id: "00000000-0000-4000-8000-000000000001", code: "LATHE-01", name: "CNC Lathe 1", machine_type: "cnc_lathe",
    status: "running", data_source: "plc", channel: 0, latest_power_kw: 15.0,
    power_at: "2026-12-11T01:00:00Z",
    telemetry: { source: "plc", state: "live", connected: true, last_ok_at: "2026-12-11T01:00:00Z", heartbeat_value: 42, heartbeat_changed_at: "2026-12-11T01:00:00Z", consecutive_failures: 0, last_error: null },
    open_breakdown: null,
  },
  {
    id: "00000000-0000-4000-8000-000000000002", code: "MILL-01", name: "CNC Mill 1", machine_type: "cnc_mill",
    status: "idle", data_source: "simulator", channel: 2, latest_power_kw: 2.5,
    power_at: "2026-12-11T01:00:00Z",
    telemetry: { source: "simulator", state: "none", connected: false, last_ok_at: null, heartbeat_value: null, heartbeat_changed_at: null, consecutive_failures: 0, last_error: null },
    open_breakdown: null,
  },
];
const mockPlcSnapshot = () => ({
  as_of: new Date().toISOString(),
  config: {
    host: "host.docker.internal", port: 1502, unit_id: 1, mapping_file: "/plc-config/machines.json",
    poll_seconds: 1, heartbeat_seconds: 5, power_refresh_seconds: 60, mapping_loaded: true, mapping_error: null,
  },
  summary: {
    total_machines: mockPlcMachines.length,
    plc_machines: mockPlcMachines.filter((m) => m.data_source === "plc").length,
    simulator_machines: mockPlcMachines.filter((m) => m.data_source === "simulator").length,
    manual_machines: mockPlcMachines.filter((m) => m.data_source === "manual").length,
    live: mockPlcMachines.filter((m) => m.data_source === "plc" && m.telemetry.state === "live").length,
    stale: 0, disconnected: 0, uninitialized: 0,
  },
  machines: mockPlcMachines,
  adapter: { last_seen: "2026-12-11T01:00:00Z", events_today: 120, pending_outbox: 0, rejected_outbox: 0 },
});
registerMock("GET", "/admin/plc", () => mockPlcSnapshot());
registerMock("POST", "/admin/plc/probe", () => ({
  ok: true, host: "host.docker.internal", port: 1502, unit_id: 1, checked_at: new Date().toISOString(), error: null,
  channels: mockPlcMachines.map((m) => ({
    channel: m.channel ?? 0, machine_code: m.code, ok: true, protocol_version: 2, status: m.status,
    fault_code: 0, fault_label: null, heartbeat: 43, heartbeat_advanced: true, counter: 12, power_kw: m.latest_power_kw, error: null,
  })),
}));
registerMock("PATCH", "/admin/plc/machines/:id/source", ({ params, body }) => {
  const next = (body as { data_source: "plc" | "simulator" | "manual" }).data_source;
  const row = mockPlcMachines.find((m) => m.id === params.id);
  if (row) {
    row.data_source = next;
    row.telemetry.source = next;
    row.telemetry.state = next === "plc" ? "live" : "none";
  }
  return { id: params.id, code: row?.code ?? "", data_source: next };
});
registerMock("POST", "/admin/plc/bulk-source", ({ body }) => {
  const next = (body as { data_source: "plc" | "simulator" | "manual" }).data_source;
  for (const row of mockPlcMachines) {
    row.data_source = next;
    row.telemetry.source = next;
    row.telemetry.state = next === "plc" ? "live" : "none";
  }
  return { updated: mockPlcMachines.length, data_source: next, machine_codes: mockPlcMachines.map((m) => m.code) };
});
