// "← Back to <last page>" on every page you reached from another page in the app, however you got there
// (Ping, a notification, a link or the sidebar). It goes back one step in the app's own history.
import { Icon } from "../../shell/icons";
import { useEffect, useState } from "react";
import { useLocation, useNavigate, useNavigationType } from "react-router-dom";
import { queryClient } from "../../api/client";
import type { OrderDetail } from "../../api/types";
import { useText } from "../../i18n/locale";
import { openPageFor } from "../chat/open-page";

/** Short name for a page: the SO number for an order (when loaded), else the page name. */
export function pageLabel(path: string): string {
  const [pathname, search = ""] = path.split("?");
  const page = openPageFor(pathname, search ? `?${search}` : "");
  const order = page?.order_id ? queryClient.getQueryData<OrderDetail>(["orders", page.order_id]) : undefined;
  return order?.order_number ?? page?.title ?? "previous page";
}

// Page visited at each history position. The router keeps the position in history.state.idx.
const visited = new Map<number, string>();

function historyIndex(): number {
  const index = (window.history.state as { idx?: number } | null)?.idx;
  return typeof index === "number" ? index : 0;
}

/** The nearest earlier history entry on a different page (tab and filter changes do not count). */
export function previousPage(index: number, pathname: string): { steps: number; path: string } | null {
  for (let earlier = index - 1; earlier >= 0; earlier -= 1) {
    const path = visited.get(earlier);
    if (path === undefined) return null;
    if (path.split("?")[0] !== pathname) return { steps: index - earlier, path };
  }
  return null;
}

export function BackButton() {
  const t = useText();
  const navigate = useNavigate();
  const location = useLocation();
  const navigationType = useNavigationType();
  const [index, setIndex] = useState(historyIndex);

  useEffect(() => {
    const current = historyIndex();
    visited.set(current, location.pathname + location.search);
    if (navigationType === "PUSH") for (const key of visited.keys()) if (key > current) visited.delete(key);
    setIndex(current);
  }, [location, navigationType]);

  const back = previousPage(index, location.pathname);
  // Opened straight on an order or material (no page before it): go up to its list instead.
  const parent = back ? null : location.pathname.match(/^\/(orders|materials)\/[^/]+$/)?.[1];
  if (!back && !parent) return null;
  return <button type="button" className="button button-small back-button" data-testid="page-back"
    onClick={() => back ? navigate(-back.steps) : navigate(`/${parent}`)}>
    <Icon name="chevron-left" size={15} />{t("Back to {page}", { page: back ? pageLabel(back.path) : pageLabel(`/${parent}`) })}
  </button>;
}
