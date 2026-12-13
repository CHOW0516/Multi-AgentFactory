// App frame: grouped sidebar (from discovered routes), breadcrumb top bar, Ctrl+K quick jump, and global overlays.
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState, type ComponentType, type CSSProperties, type ReactNode } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { useThemeStore } from "../theme/theme-store";
import { apiFetch, queryClient } from "../api/client";
import type { AttentionItem } from "../api/types";
import { useText } from "../i18n/locale";
import { preferenceKey, type Preferences } from "../i18n/preferences";
import { useAssistantDock } from "../components/chat-store";
import { nameLabel } from "../components/format";
import { useAuthStore } from "./auth-store";
import { BackButton } from "../global/guide/BackButton";
import { CommandPalette } from "./CommandPalette";
import { Icon } from "./icons";
import { sidebarRoutes, type PageRoute } from "./routes";

type GlobalModule = { default: ComponentType };

type NavGroupKey = "operations" | "production" | "intelligence" | "system";
const GROUP_ORDER: { key: NavGroupKey; label: string }[] = [
  { key: "operations", label: "Operations" },
  { key: "production", label: "Production" },
  { key: "intelligence", label: "Intelligence" },
  { key: "system", label: "System" },
];

const ROUTE_GROUP: Record<string, NavGroupKey> = {
  "/": "operations",
  "/dashboards": "operations",
  "/orders": "production",
  "/schedule": "production",
  "/materials": "production",
  "/quotations": "production",
  "/approvals": "production",
  "/agent-map": "intelligence",
  "/line-simulator": "intelligence",
  "/history": "system",
  "/settings": "system",
};

function groupForRoute(path: string): NavGroupKey {
  if (path in ROUTE_GROUP) return ROUTE_GROUP[path];
  if (path.startsWith("/orders") || path.startsWith("/materials") || path.startsWith("/approvals")) return "production";
  return "operations";
}

export function discoverGlobals(
  modules: Record<string, unknown> = import.meta.glob("../global/*/index.tsx", { eager: true }),
): { name: string; Component: ComponentType }[] {
  return Object.entries(modules)
    .filter(([, module]) => typeof (module as GlobalModule).default === "function")
    .map(([file, module]) => ({ name: file.split("/").at(-2) ?? file, Component: (module as GlobalModule).default }))
    .sort((first, second) => first.name.localeCompare(second.name));
}

const globals = discoverGlobals();

export function Layout({ routes, children }: { routes: PageRoute[]; children: ReactNode }) {
  const user = useAuthStore((state) => state.user);
  const logout = useAuthStore((state) => state.logout);
  const theme = useThemeStore((state) => state.theme);
  const t = useText();
  const [savingTheme, setSavingTheme] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const visibleRoutes = sidebarRoutes(routes, user?.role);
  const location = useLocation();
  const [sidebarOpen, setSidebarOpen] = useState(() => !(window.matchMedia?.("(max-width: 760px)")?.matches));
  const dock = useAssistantDock();
  const initials = user?.name.split(/\s+/).slice(0, 2).map((word) => word[0]?.toUpperCase()).join("");
  const sidebarLabel = t(sidebarOpen ? "Collapse sidebar" : "Expand sidebar");
  const chatGlobals = globals.filter((item) => item.name === "chat");
  const rightGlobals = globals.filter((item) => item.name !== "chat");
  const shellStyle = dock.side ? ({ "--assistant-dock-width": `${dock.width}px` } as CSSProperties) : undefined;

  // Lightweight live urgency badges for grouped sidebar links (reuses shared ["attention"] cache).
  const attentionQuery = useQuery({
    queryKey: ["attention"],
    enabled: Boolean(user),
    staleTime: 30_000,
    retry: false,
    queryFn: () => apiFetch<AttentionItem[]>("/attention"),
  });

  const navBadges = useMemo(() => {
    const items = Array.isArray(attentionQuery.data) ? attentionQuery.data : [];
    let floorDown = 0;
    let ordersAction = 0;
    let materialsShort = 0;
    for (const item of items) {
      if (item.kind === "machine_down") floorDown++;
      else if (item.kind === "material_short") materialsShort++;
      else if (
        item.kind === "approval_waiting"
        || item.kind === "order_at_risk"
        || item.kind === "person_needed"
        || item.kind === "customer_replied"
      ) {
        ordersAction++;
      }
    }
    const map: Record<string, { label: string; tone: "danger" | "warn" | "accent" }> = {};
    if (floorDown > 0) map["/"] = { label: `${floorDown}`, tone: "danger" };
    if (ordersAction > 0) map["/orders"] = { label: `${ordersAction}`, tone: "warn" };
    if (materialsShort > 0) map["/materials"] = { label: `${materialsShort}`, tone: "danger" };
    return map;
  }, [attentionQuery.data]);

  const groupedRoutes = useMemo(() => {
    return GROUP_ORDER
      .map((group) => ({
        ...group,
        routes: visibleRoutes.filter((route) => groupForRoute(route.path) === group.key),
      }))
      .filter((group) => group.routes.length > 0);
  }, [visibleRoutes]);

  const currentBreadcrumb = useMemo(() => {
    const pathname = location.pathname;
    const direct = routes.find((route) => route.path === pathname);
    if (direct) {
      const group = GROUP_ORDER.find((g) => g.key === groupForRoute(direct.path))?.label ?? "Operations";
      return { group: t(group), page: t(direct.label) };
    }
    if (pathname.startsWith("/orders/")) return { group: t("Production"), page: t("Orders") };
    if (pathname.startsWith("/materials/")) return { group: t("Production"), page: t("Materials") };
    if (pathname.startsWith("/approvals")) return { group: t("Production"), page: t("Approvals") };
    return { group: t("Operations"), page: t("Factory floor") };
  }, [location.pathname, routes, t]);

  // Global Ctrl+K / Cmd+K quick-jump command palette shortcut
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  async function toggleTheme() {
    setSavingTheme(true);
    const next = theme === "light" ? "dark" : "light";
    try {
      const saved = await apiFetch<Preferences>("/me/preferences", { method: "PATCH", body: { theme: next } });
      queryClient.setQueryData(preferenceKey(user?.id), saved);
      if (useAuthStore.getState().user?.id === user?.id) useThemeStore.getState().setTheme(saved.theme);
    } catch {
      if (useAuthStore.getState().user?.id === user?.id) useThemeStore.getState().setTheme(next);
    } finally { setSavingTheme(false); }
  }

  return (
    <div
      className="shell"
      style={shellStyle}
      data-sidebar-open={sidebarOpen || undefined}
      data-assistant-dock={dock.side ?? undefined}
      data-floor={(location.pathname === "/" || location.pathname === "/agent-map") || undefined}
    >
      <header className="shell-topbar">
        <div className="shell-topbar-left">
          <button className="icon-button shell-sidebar-toggle" type="button" onClick={() => setSidebarOpen(!sidebarOpen)}
            aria-expanded={sidebarOpen} aria-controls="workspace-navigation"
            aria-label={sidebarLabel} data-tooltip={sidebarLabel}>
            <Icon name="sidebar" size={18} />
          </button>
          <div className="shell-brand">
            <span className="shell-brand-icon"><Icon name="factory" size={17} /></span>
            Factory Commit
          </div>
          <div className="shell-breadcrumb" aria-label={t("Current location")}>
            <span>{currentBreadcrumb.group}</span>
            <span className="shell-breadcrumb-sep" aria-hidden="true">/</span>
            <strong>{currentBreadcrumb.page}</strong>
          </div>
        </div>

        <div className="shell-topbar-center">
          <button
            type="button"
            className="shell-cmd-trigger"
            aria-label={t("Search orders, machines, materials")}
            onClick={() => setPaletteOpen(true)}
          >
            <span className="shell-cmd-trigger-left">
              <Icon name="search" size={14} />
              <span>{t("Search orders, machines, materials…")}</span>
            </span>
            <kbd aria-hidden="true">Ctrl+K</kbd>
          </button>
        </div>

        <div className="shell-topbar-right">
          {rightGlobals.map(({ name, Component }) => <Component key={name} />)}
          {chatGlobals.map(({ name, Component }) => <Component key={name} />)}
          <button className="icon-button" type="button" onClick={() => void toggleTheme()} disabled={savingTheme}
            aria-label={t(theme === "light" ? "Switch to dark theme" : "Switch to light theme")}
            data-tooltip={t(theme === "light" ? "Dark theme" : "Light theme")}>
            <Icon name={theme === "light" ? "moon" : "sun"} size={17} />
          </button>
          <div className="shell-user"><span className="shell-avatar" aria-hidden="true">{initials}</span>
            <span><strong>{user?.name}</strong><small>{user ? nameLabel(user.role) : ""}</small></span>
          </div>
          <button className="icon-button" type="button" onClick={() => {
            const event = new CustomEvent("workspace-leave", { cancelable: true, detail: { proceed: logout } });
            if (window.dispatchEvent(event)) logout();
          }} aria-label={t("Log out")} data-tooltip={t("Log out")}>
            <Icon name="logout" size={17} />
          </button>
        </div>
      </header>

      {sidebarOpen && <button type="button" aria-label={t("Dismiss navigation")} className="shell-scrim" onClick={() => setSidebarOpen(false)} />}

      <aside className="shell-sidebar" id="workspace-navigation" onKeyDown={(event) => {
        if (event.key === "Escape" && sidebarOpen) {
          setSidebarOpen(false);
          event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(".shell-sidebar-toggle")?.focus();
        }
      }}>
        <nav className="shell-nav" aria-label={t("Main")}>
          {groupedRoutes.map((group) => (
            <div key={group.key} className="shell-nav-group">
              <span className="shell-nav-group-label">{t(group.label)}</span>
              {group.routes.map((route) => {
                const badge = navBadges[route.path];
                return (
                  <NavLink key={route.path} to={route.path} end={route.path === "/"}
                    data-tooltip={sidebarOpen ? undefined : t(route.label)}
                    data-has-alert={badge ? "true" : undefined}
                    aria-label={t(route.label)}
                    onClick={() => {
                      if (window.matchMedia?.("(max-width: 760px)")?.matches) setSidebarOpen(false);
                    }}>
                    <Icon name={route.icon} size={17} />
                    <span className="shell-nav-label">{t(route.label)}</span>
                    {badge ? <span className="shell-nav-badge" data-tone={badge.tone} aria-hidden="true">{badge.label}</span> : null}
                  </NavLink>
                );
              })}
            </div>
          ))}
          {visibleRoutes.length === 0 ? <p className="empty-state">{t("No pages yet")}</p> : null}
        </nav>
      </aside>

      <div id="assistant-dock-slot" className="shell-assistant-dock" hidden={!dock.side} />
      <main className="shell-content"><BackButton />{children}</main>
      <CommandPalette open={paletteOpen} routes={visibleRoutes} onClose={() => setPaletteOpen(false)} />
    </div>
  );
}
