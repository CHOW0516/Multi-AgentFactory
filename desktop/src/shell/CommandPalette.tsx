import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { apiFetch } from "../api/client";
import type { FloorOut, MaterialOut, OrderSummary, Page } from "../api/types";
import { itemsOf } from "../components/api-helpers";
import { useCan } from "../components/roles";
import { useText } from "../i18n/locale";
import { stateLabel } from "../components/format";
import { Icon } from "./icons";
import type { PageRoute } from "./routes";
import { nameText } from "../i18n/names";

interface PaletteItem {
  id: string;
  group: string;
  label: string;
  sub?: string;
  icon: string;
  to: string;
}

export function CommandPalette({
  open,
  routes,
  onClose,
}: {
  open: boolean;
  routes: PageRoute[];
  onClose: () => void;
}) {
  const t = useText();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  const canOrders = useCan("orders.view");
  const canFloor = useCan("floor.view");
  const canMaterials = useCan("materials.view");

  // Only query entity lists while the palette is open (zero idle network overhead).
  const ordersQuery = useQuery({
    queryKey: ["orders", "/orders?page_size=200"],
    enabled: open && canOrders,
    staleTime: 30_000,
    queryFn: () => apiFetch<Page<OrderSummary>>("/orders?page_size=200"),
  });
  const floorQuery = useQuery({
    queryKey: ["p5", "floor"],
    enabled: open && canFloor,
    staleTime: 30_000,
    queryFn: () => apiFetch<FloorOut>("/floor"),
  });
  const materialsQuery = useQuery({
    queryKey: ["materials"],
    enabled: open && canMaterials,
    staleTime: 30_000,
    queryFn: () => apiFetch<MaterialOut[] | Page<MaterialOut>>("/materials"),
  });

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIndex(0);
      const previousFocus = document.activeElement as HTMLElement | null;
      requestAnimationFrame(() => inputRef.current?.focus());
      return () => previousFocus?.focus?.();
    }
  }, [open]);

  const items = useMemo<PaletteItem[]>(() => {
    const q = query.trim().toLowerCase();
    const out: PaletteItem[] = [];

    for (const route of routes) {
      const label = t(route.label);
      if (!q || label.toLowerCase().includes(q) || route.path.toLowerCase().includes(q)) {
        out.push({ id: `page:${route.path}`, group: t("Pages"), label, icon: route.icon, to: route.path });
      }
    }

    if (canOrders) {
      const orders = ordersQuery.data?.items ?? [];
      let added = 0;
      for (const order of orders) {
        const hay = `${order.order_number} ${order.po_number ?? ""} ${order.customer_name ?? order.customer_hint ?? ""}`.toLowerCase();
        if (!q || hay.includes(q)) {
          out.push({
            id: `order:${order.id}`,
            group: t("Orders"),
            label: order.order_number,
            sub: order.customer_name ?? order.customer_hint ?? order.po_number ?? undefined,
            icon: "orders",
            to: `/orders/${order.id}`,
          });
          if (++added >= (q ? 8 : 4)) break;
        }
      }
    }

    if (canFloor) {
      const machines = floorQuery.data?.machines ?? [];
      let added = 0;
      for (const machine of machines) {
        const hay = `${machine.code} ${machine.name} ${nameText(machine.name)} ${machine.status}`.toLowerCase();
        if (!q || hay.includes(q)) {
          out.push({
            id: `machine:${machine.id}`,
            group: t("Machines"),
            label: `${machine.code} — ${nameText(machine.name)}`,
            sub: stateLabel(machine.status),
            icon: "factory",
            to: `/?machine=${encodeURIComponent(machine.code)}`,
          });
          if (++added >= (q ? 8 : 4)) break;
        }
      }
    }

    if (canMaterials) {
      const mats = itemsOf(materialsQuery.data);
      let added = 0;
      for (const mat of mats) {
        const hay = `${mat.code} ${mat.name} ${nameText(mat.name)}`.toLowerCase();
        if (!q || hay.includes(q)) {
          out.push({
            id: `mat:${mat.id}`,
            group: t("Materials"),
            label: `${mat.code} — ${nameText(mat.name)}`,
            sub: `${mat.available} ${mat.unit}`,
            icon: "materials",
            to: `/materials/${mat.id}`,
          });
          if (++added >= (q ? 6 : 3)) break;
        }
      }
    }

    return out;
  }, [query, routes, t, canOrders, ordersQuery.data, canFloor, floorQuery.data, canMaterials, materialsQuery.data]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  if (!open) return null;

  const grouped: [string, { item: PaletteItem; flatIndex: number }[]][] = [];
  items.forEach((item, flatIndex) => {
    const existing = grouped.find(([group]) => group === item.group);
    if (existing) existing[1].push({ item, flatIndex });
    else grouped.push([item.group, [{ item, flatIndex }]]);
  });

  function go(item: PaletteItem | undefined) {
    if (!item) return;
    onClose();
    navigate(item.to);
  }

  return (
    <div
      className="cmd-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={t("Quick jump")}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onClose();
        } else if (event.key === "ArrowDown") {
          event.preventDefault();
          setActiveIndex((prev) => (items.length ? (prev + 1) % items.length : 0));
        } else if (event.key === "ArrowUp") {
          event.preventDefault();
          setActiveIndex((prev) => (items.length ? (prev - 1 + items.length) % items.length : 0));
        } else if (event.key === "Tab") { // the results are reached with the arrow keys, so only these two take the focus
          event.preventDefault();
          (event.target === inputRef.current ? closeRef : inputRef).current?.focus();
        } else if (event.key === "Enter" && event.target !== closeRef.current) {
          event.preventDefault();
          go(items[activeIndex]);
        }
      }}
    >
      <div className="cmd-dialog">
        <div className="cmd-input-wrap">
          <Icon name="search" size={17} />
          <input
            ref={inputRef}
            type="search"
            value={query}
            placeholder={t("Jump to orders, machines, materials, or pages…")}
            aria-label={t("Search workspace")}
            onChange={(event) => setQuery(event.target.value)}
          />
          <button ref={closeRef} type="button" className="icon-button" aria-label={t("Close")} onClick={onClose}>
            <Icon name="close" size={15} />
          </button>
        </div>
        <div className="cmd-list" role="listbox" aria-label={t("Results")}>
          {grouped.length === 0 ? (
            <p className="empty-state" style={{ padding: "24px 12px" }}>{t("No matching items.")}</p>
          ) : (
            grouped.map(([group, entries]) => (
              <div key={group}>
                <div className="cmd-group-label">{group}</div>
                {entries.map(({ item, flatIndex }) => (
                  <button
                    key={item.id}
                    type="button"
                    role="option"
                    aria-selected={flatIndex === activeIndex}
                    className="cmd-item"
                    onMouseEnter={() => setActiveIndex(flatIndex)}
                    onClick={() => go(item)}
                  >
                    <span className="cmd-item-main">
                      <Icon name={item.icon} size={15} />
                      <span>{item.label}</span>
                    </span>
                    {item.sub ? <span className="cmd-item-sub tabular">{item.sub}</span> : null}
                  </button>
                ))}
              </div>
            ))
          )}
        </div>
        <div className="cmd-foot">
          <span>{t("↑↓ navigate · Enter open")}</span>
          <span>{t("Esc close")}</span>
        </div>
      </div>
    </div>
  );
}
