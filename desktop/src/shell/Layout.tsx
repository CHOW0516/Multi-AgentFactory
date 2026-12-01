// App frame: sidebar (from discovered routes), top bar, and every src/global/*/index.tsx piece.
import { useState, type ComponentType, type CSSProperties, type ReactNode } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { useThemeStore } from "../theme/theme-store";
import { apiFetch, queryClient } from "../api/client";
import { useText } from "../i18n/locale";
import { preferenceKey, type Preferences } from "../i18n/preferences";
import { useAssistantDock } from "../components/chat-store";
import { nameLabel } from "../components/format";
import { useAuthStore } from "./auth-store";
import { Icon } from "./icons";
import { sidebarRoutes, type PageRoute } from "./routes";

type GlobalModule = { default: ComponentType };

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
  const visibleRoutes = sidebarRoutes(routes, user?.role);
  const location = useLocation();
  const [sidebarOpen, setSidebarOpen] = useState(() => !(window.matchMedia?.("(max-width: 760px)")?.matches));
  const dock = useAssistantDock();
  const initials = user?.name.split(/\s+/).slice(0, 2).map((word) => word[0]?.toUpperCase()).join("");
  const sidebarLabel = t(sidebarOpen ? "Collapse sidebar" : "Expand sidebar");
  const chatGlobals = globals.filter((item) => item.name === "chat");
  const rightGlobals = globals.filter((item) => item.name !== "chat");
  const shellStyle = dock.side ? ({ "--assistant-dock-width": `${dock.width}px` } as CSSProperties) : undefined;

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
            <Icon name="sidebar" size={19} />
          </button>
          <div className="shell-brand"><span className="shell-brand-icon"><Icon name="factory" size={19} /></span>Factory Commit</div>
        </div>
        <div className="shell-topbar-center">
          {chatGlobals.map(({ name, Component }) => <Component key={name} />)}
        </div>
        <div className="shell-topbar-right">
          {rightGlobals.map(({ name, Component }) => <Component key={name} />)}
          <button className="icon-button" type="button" onClick={() => void toggleTheme()} disabled={savingTheme}
            aria-label={t(theme === "light" ? "Switch to dark theme" : "Switch to light theme")}>
            <Icon name={theme === "light" ? "moon" : "sun"} />
          </button>
          <div className="shell-user"><span className="shell-avatar" aria-hidden="true">{initials}</span>
            <span><strong>{user?.name}</strong><small>{user ? nameLabel(user.role) : ""}</small></span>
          </div>
          <button className="icon-button" type="button" onClick={() => {
            const event = new CustomEvent("workspace-leave", { cancelable: true, detail: { proceed: logout } });
            if (window.dispatchEvent(event)) logout();
          }} aria-label={t("Log out")} data-tooltip={t("Log out")}>
            <Icon name="logout" />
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
        <span className="shell-nav-title">{t("Workspace")}</span>
        <nav className="shell-nav" aria-label={t("Main")}>
          {visibleRoutes.map((route) => (
            <NavLink key={route.path} to={route.path} end={route.path === "/"}
              data-tooltip={sidebarOpen ? undefined : t(route.label)} aria-label={t(route.label)} onClick={() => {
              if (window.matchMedia?.("(max-width: 760px)")?.matches) setSidebarOpen(false);
            }}>
              <Icon name={route.icon} /><span>{t(route.label)}</span>
            </NavLink>
          ))}
          {visibleRoutes.length === 0 ? <p className="empty-state">{t("No pages yet")}</p> : null}
        </nav>
      </aside>
      <div id="assistant-dock-slot" className="shell-assistant-dock" hidden={!dock.side} />
      <main className="shell-content">{children}</main>
    </div>
  );
}
