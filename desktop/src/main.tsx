import { QueryClientProvider } from "@tanstack/react-query";
import React from "react";
import ReactDOM from "react-dom/client";
import { createHashRouter, RouterProvider } from "react-router-dom";
// First, so component and page styles can override the base classes.
import "./theme/global.css";
import "./theme/touch.css";
import "./theme/travel.css";
import { queryClient } from "./api/client";
import { App } from "./App";
import { TooltipLayer } from "./components/TooltipLayer";
import { ErrorState } from "./components/QueryState";
import { initTheme } from "./theme/theme-store";
import { useLocale } from "./i18n/locale";
import { startUiUpdateChecks } from "./shell/ui-updates";
import { startPressFeedback } from "./shell/press-feedback";
import { startPageTravel } from "./shell/page-travel";

initTheme();
startUiUpdateChecks();
startPressFeedback();
document.documentElement.lang = useLocale.getState().language;
const router = createHashRouter([{
  path: "*", element: <App />,
  errorElement: <ErrorState error={new Error("The page could not be loaded. Try loading the application again.")}
    onRetry={() => window.location.reload()} />,
}]);
startPageTravel(router);

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
      <TooltipLayer />
    </QueryClientProvider>
  </React.StrictMode>,
);
