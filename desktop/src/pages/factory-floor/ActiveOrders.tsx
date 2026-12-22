import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { apiFetch } from "../../api/client";
import type { FloorMachine, OrderSummary, Page } from "../../api/types";
import { STAGE_STEP_COUNT, stageStep } from "../../components/StageTrack";
import { useText } from "../../i18n/locale";
import { Icon } from "../../shell/icons";

const ORDERS_PATH = "/orders?page_size=200"; // the same request as the Orders page, so both share one copy
const SHOWN_ORDERS = 4;
const NO_DATE = "9999";

/** Unfinished orders: the ones on a machine first, then late risks, then the closest date. */
export function activeOrders(orders: OrderSummary[], machines: FloorMachine[]): OrderSummary[] {
  const onMachine = new Set(machines.map((machine) => machine.current_order_number));
  const rank = (order: OrderSummary) => onMachine.has(order.order_number) ? 0 : order.late_risk ? 1 : 2;
  const date = (order: OrderSummary) => order.promised_date ?? order.due_date ?? NO_DATE;
  return orders
    .filter((order) => order.stage?.current_stage)
    .sort((first, second) => rank(first) - rank(second) || date(first).localeCompare(date(second)));
}

export function ActiveOrders({ machines }: { machines: FloorMachine[] }) {
  const t = useText();
  const [open, setOpen] = useState(() => window.matchMedia?.("(min-width: 1100px)")?.matches ?? true);
  const orders = useQuery({
    queryKey: ["orders", "browse", ORDERS_PATH],
    queryFn: ({ signal }) => apiFetch<Page<OrderSummary>>(ORDERS_PATH, { signal }),
  });
  const active = activeOrders(orders.data?.items ?? [], machines);
  if (!active.length) return null;
  return <section className="floor-orders floor-panel" aria-label={t("Active orders")}>
    <button type="button" className="floor-orders-heading" aria-expanded={open} onClick={() => setOpen(!open)}>
      <strong>{t("Active orders")}</strong><span>{active.length}</span>
      <Icon name={open ? "chevron-up" : "chevron-down"} size={16} />
    </button>
    {open && <>
      <ul>
        {active.slice(0, SHOWN_ORDERS).map((order) => {
          const step = stageStep(order.stage!, order.status);
          const machineNames = machines.filter((machine) => machine.current_order_number === order.order_number).map((machine) => machine.name);
          return <li key={order.id}>
            <Link to={`/orders/${order.id}`}>
              <strong>{order.order_number}{order.customer_name ? <> {order.customer_name}</> : null}</strong>
              <small>{machineNames.length ? t("on {machine}", { machine: machineNames.join(", ") }) : order.stage!.label ? t(order.stage!.label) : t("No machine yet")}</small>
              <span className="floor-order-progress">
                <i aria-hidden="true"><b style={{ width: `${step / STAGE_STEP_COUNT * 100}%` }} /></i>
                <span className="sr-only">{t("Step {current} of {total}", { current: step, total: STAGE_STEP_COUNT })}</span>
                <span aria-hidden="true">{step}/{STAGE_STEP_COUNT}</span>
              </span>
            </Link>
          </li>;
        })}
      </ul>
      <Link className="floor-orders-all" to="/orders">{t("All orders")}<Icon name="chevron-right" size={14} /></Link>
    </>}
  </section>;
}
