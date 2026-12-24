// Routes come from src/pages/*/route.tsx (auto-discovered). Do not register pages here.
import { Suspense, useEffect } from "react";
import { Link, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { useCapabilitiesSync } from "./components/roles";
import { useAuthStore } from "./shell/auth-store";
import { Layout } from "./shell/Layout";
import { LoginFallback } from "./shell/LoginFallback";
import { PageBoundary } from "./shell/PageBoundary";
import { LoadingSkeleton } from "./components/QueryState";
import { Icon } from "./shell/icons";
import { canOpen, discoverRoutes, type PageRoute } from "./shell/routes";
import { useAccountPreferences } from "./i18n/preferences";
import { useText } from "./i18n/locale";

export function App({ routes = discoverRoutes() }: { routes?: PageRoute[] }) {
  const { token, user, ready, restore } = useAuthStore();
  useCapabilitiesSync();
  const location = useLocation();
  const t = useText();
  useAccountPreferences();

  useEffect(() => {
    if (!ready) void restore();
  }, [ready, restore]);

  if (!ready) return null;

  const loginRoute = routes.find((route) => route.path === "/login");
  const loginElement = loginRoute?.element ?? <LoginFallback />;
  const appRoutes = routes.filter((route) => route.path !== "/login");
  const firstPage = appRoutes.find((route) => route.showInSidebar !== false && canOpen(route, user?.role));

  if (!token || !user) {
    return (
      <Suspense fallback={<LoadingSkeleton />}><Routes>
        <Route path="/login" element={loginElement} />
        <Route path="*" element={<Navigate to="/login" replace state={{ from: location.pathname + location.search + location.hash }} />} />
      </Routes></Suspense>
    );
  }

  return (
    <Layout routes={appRoutes}>
      <PageBoundary page={location.pathname}><Suspense fallback={<LoadingSkeleton />}><Routes>
        {appRoutes.map((route) => (
          <Route key={route.path} path={route.path}
            element={canOpen(route, user.role) ? route.element : <p className="empty-state">{t("You do not have access to this page.")}</p>} />
        ))}
        <Route path="/login" element={<Navigate to="/" replace />} />
        <Route path="*" element={firstPage && firstPage.path !== "/" ? <Navigate to={firstPage.path} replace />
          : <div className="empty-page"><Icon name="search" /><p>{t(appRoutes.length === 0 ? "No pages yet" : "Page not found.")}</p>{firstPage ? <Link className="button" to={firstPage.path}>{t(firstPage.label)}</Link> : null}</div>} />
      </Routes></Suspense></PageBoundary>
    </Layout>
  );
}
