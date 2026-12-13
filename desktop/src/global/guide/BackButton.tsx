// When Ping (its guide or a chat link) takes the user to another page, offer one press back to where they were.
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
  const back = (location.state as { back?: BackTo } | null)?.back;
  if (!back || back.path.split("?")[0] === location.pathname) return null;
  return <button type="button" className="button button-small back-button" data-testid="ping-back"
    onClick={() => navigate(back.path)}>← {t("Back to {page}", { page: back.label })}</button>;
}
