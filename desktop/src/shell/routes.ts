// Page auto-discovery. Each desktop/src/pages/<name>/route.tsx default-exports a PageRoute.
import type { ReactNode } from "react";
import type { Capability, Role } from "../api/types";
import { useAuthStore } from "./auth-store";

export interface PageRoute {
  path: string;          // e.g. "/approvals" or "/orders/:orderId"
  label: string;         // sidebar text
  icon: string;          // name from shell/icons.tsx
  roles: Role[];         // who can open it (admin always can); [] = everyone logged in
  order: number;         // sidebar position (lower first)
  element: ReactNode;
  showInSidebar?: boolean; // default true; false for detail pages and /login
  public?: boolean;        // true only for /login: reachable without a token
}

type RouteModule = { default: PageRoute };

export function discoverRoutes(
  modules: Record<string, unknown> = import.meta.glob("../pages/*/route.tsx", { eager: true }),
): PageRoute[] {
  const routes = Object.entries(modules).flatMap(([file, module]) => {
    const route = (module as RouteModule).default;
    if (!route || typeof route.path !== "string") {
      console.warn(`${file} does not default-export a PageRoute; skipped`);
      return [];
    }
    return [route];
  });
  return routes.sort((first, second) => first.order - second.order);
}

// Department capability needed to open each page (backend app/core/permissions.py). Pages not listed
// fall back to their `roles`. Kept here so page modules don't each restate the permission model.
export const ROUTE_CAPABILITIES: Record<string, Capability[]> = {
  "/": ["floor.view"],
  "/approvals": ["approvals.view", "approvals.decide", "assistant.actions", "email.send"],  // email.send: review sends
  "/approvals/:approvalId": ["approvals.view", "approvals.decide"],
  "/orders": ["orders.view"],
  "/orders/:orderId": ["orders.view"],
  "/mailbox": ["email.view"],
  "/schedule": ["schedule.view"],
  "/materials": ["materials.view"],
  "/materials/:materialId": ["materials.view"],
  "/quotations": ["quotations.view"],
  "/dashboards": ["dashboards.view"],
  "/line-simulator": ["simulator.use"],
  "/agent-map": ["agent_map.view"],
  "/history": ["history.view"],
  "/agent-chat": ["assistant.use"],
};

/** `capabilities` null means not loaded yet: fall back to the page's roles until /auth/me answers. */
export function canOpen(
  route: PageRoute,
  role: Role | undefined,
  capabilities: Capability[] | null = useAuthStore.getState().capabilities,
): boolean {
  if (route.public) return true;
  if (!role) return false;
  if (role === "admin") return true;
  const needed = ROUTE_CAPABILITIES[route.path];
  if (needed && Array.isArray(capabilities)) return needed.some((name) => capabilities.includes(name));
  return route.roles.length === 0 || route.roles.includes(role);
}

export function sidebarRoutes(routes: PageRoute[], role: Role | undefined): PageRoute[] {
  return routes.filter((route) => route.showInSidebar !== false && !route.public && canOpen(route, role));
}
