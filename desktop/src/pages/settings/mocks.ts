import { registerMock } from "../../api/client";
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
