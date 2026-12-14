// After leaving an order for another page (by Ping, a notification, a link or the sidebar), offer one press
// back to that order. Ping's guide and chat links also pass the page they came from in router state.
import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, type Location } from "react-router-dom";
import { queryClient } from "../../api/client";
import type { OrderDetail } from "../../api/types";
import { useText } from "../../i18n/locale";
import { openPageFor } from "../chat/open-page";

export type BackTo = { path: string; label: string };

/** Router state for a jump away from `location`: remembers the page and a short name for it. */
export function backState(location: Pick<Location, "pathname" | "search" | "state">, label?: string) {
  const page = openPageFor(location.pathname, location.search);
  const cachedOrder = page?.order_id ? queryClient.getQueryData<OrderDetail>(["orders", page.order_id]) : undefined;
  const back: BackTo = {
    path: location.pathname + location.search,
    label: label ?? cachedOrder?.order_number ?? page?.title ?? "previous page",
  };
  return { back };
}

export function BackButton() {
  const t = useText();
  const navigate = useNavigate();
  const location = useLocation();
  const previous = useRef<Pick<Location, "pathname" | "search" | "state"> | null>(null);
  const [leftOrder, setLeftOrder] = useState<BackTo | null>(null);

  useEffect(() => {
    const before = previous.current;
    previous.current = location;
    if (!before || before.pathname === location.pathname) return;  // same page (tab or filter change): keep it
    const cameFromOrder = /^\/orders\/[^/]+$/.test(before.pathname);
    setLeftOrder(cameFromOrder ? backState(before).back : null);
  }, [location]);

  const back = (location.state as { back?: BackTo } | null)?.back ?? leftOrder;
  if (!back || back.path.split("?")[0] === location.pathname) return null;
  return <button type="button" className="button button-small back-button" data-testid="ping-back"
    onClick={() => navigate(back.path)}>← {t("Back to {page}", { page: back.label })}</button>;
}
