// The screen the user has open, sent with each Ping message so "why is this stuck?" needs no SO number.
import { useLocation } from "react-router-dom";

export type OpenPage = { title: string; order_id?: string; stage?: string };

const PAGE_TITLES: Record<string, string> = {
  "": "Factory floor",
  orders: "Orders",
  schedule: "Schedule",
  materials: "Materials",
  quotations: "Quotations",
  dashboards: "Dashboards",
  "line-simulator": "Line simulator",
  "agent-map": "Agent map",
  "agent-chat": "Agent Chat",
  history: "History",
  approvals: "Approvals",
  settings: "Settings",
};

// Same names as the order page tabs (OrderProgress STAGE_LABELS). Kept here so the chat does not load that page.
export const STAGE_NAMES: Record<string, string> = {
  po_review: "PO review",
  designing: "Designing (DFM)",
  materials: "Materials",
  schedule: "Schedule",
  production: "Production",
  final_check: "Final check",
  delivery: "Delivery",
};

export function openPageFor(pathname: string, search: string): OpenPage | null {
  const [section = "", id] = pathname.split("/").filter(Boolean);
  if (section === "orders" && id) {
    const stage = new URLSearchParams(search).get("stage") ?? undefined;
    return { title: "Order", order_id: id, stage };
  }
  const title = PAGE_TITLES[section];
  return title ? { title } : null;
}

export function useOpenPage(): OpenPage | null {
  const { pathname, search } = useLocation();
  return openPageFor(pathname, search);
}
