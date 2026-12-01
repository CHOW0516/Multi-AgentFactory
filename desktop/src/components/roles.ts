// Role and department-permission helpers. Admin can do everything.
import { useEffect } from "react";
import { apiFetch, useLiveEvents } from "../api/client";
import type { Capability, MeOut, Role } from "../api/types";
import { useAuthStore } from "../shell/auth-store";

export function useRole(): Role | undefined {
  return useAuthStore((state) => state.user?.role);
}

export function roleAllows(role: Role | undefined, allowed: Role[]): boolean {
  return role === "admin" || (role !== undefined && allowed.includes(role));
}

/** True when the current user has one of the roles (admin always). Prefer useCan for access checks. */
export function useHasRole(...allowed: Role[]): boolean {
  return roleAllows(useRole(), allowed);
}

// Mirror of the server's DEFAULT_GRANTS (backend app/core/permissions.py). Used only until /auth/me
// answers (and by mock mode); the server's current grants always win once loaded.
export const DEFAULT_CAPABILITIES: Partial<Record<Role, Capability[]>> = {
  manager: ["orders.view", "orders.cancel", "orders.manage", "approvals.view", "approvals.decide", "quotations.view",
    "materials.view", "materials.count", "schedule.view", "schedule.apply", "machines.report", "floor.view",
    "agent_map.view", "history.view", "dashboards.view", "simulator.use", "prices.view", "email.view", "email.draft",
    "email.send", "assistant.use", "assistant.actions"],
  sales: ["orders.view", "orders.review", "orders.cancel", "quotations.view", "quotations.manage", "floor.view",
    "prices.view", "email.view", "email.draft", "email.send", "assistant.use"],
  planner: ["orders.view", "materials.view", "schedule.view", "machines.report", "master_data.manage", "floor.view",
    "agent_map.view", "dashboards.view", "simulator.use", "prices.view", "assistant.use"],
  store: ["materials.view", "materials.manage", "materials.count", "floor.view", "assistant.use"],
};

export function capabilityAllows(role: Role | undefined, capabilities: Capability[] | null, names: Capability[]): boolean {
  if (role === "admin") return true;
  const granted = capabilities ?? (role ? DEFAULT_CAPABILITIES[role] ?? [] : []);
  return names.some((name) => granted.includes(name));
}

/** True when the user's department has ANY of the capabilities (admin always). The server enforces
 * the same rules; this only decides what to show. */
export function useCan(...names: Capability[]): boolean {
  const role = useRole();
  const capabilities = useAuthStore((state) => state.capabilities);
  return capabilityAllows(role, capabilities, names);
}

/** Departments without prices.view never see prices, costs or margins. */
export function useCanSeePrices(): boolean {
  return useCan("prices.view");
}

const REFRESH_MILLISECONDS = 60_000;

/** Keeps the signed-in user's capabilities current: on login, when an admin changes permissions, and
 * every minute (so a missed live event still applies within a minute). */
export function useCapabilitiesSync(): void {
  const token = useAuthStore((state) => state.token);
  const setCapabilities = useAuthStore((state) => state.setCapabilities);

  async function refresh() {
    try {
      const me = await apiFetch<MeOut>("/auth/me");
      if (useAuthStore.getState().token) setCapabilities(Array.isArray(me.capabilities) ? me.capabilities : null);
    } catch {
      // apiFetch already logs out on 401; keep the last known grants on other errors.
    }
  }

  useEffect(() => {
    if (!token) return;
    void refresh();
    const timer = setInterval(() => void refresh(), REFRESH_MILLISECONDS);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  useLiveEvents(["permissions_changed"], () => void refresh());
}
