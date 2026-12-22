import type { MachineStatus, OrderState } from "../api/types";
import { statusColor } from "../theme/theme-store";
import { stateLabel } from "./format";

const NEEDS_ACTION: OrderState[] = [
  "NEEDS_FIELD_CHECK", "DESIGNING", "WAITING_APPROVAL", "REPLAN_NEEDED", "SCHEDULE_BLOCKED",
  "REPLY_DRAFTED", "WAITING_CUSTOMER", "SENDER_REVIEW", "FINAL_CHECK", "READY_TO_DELIVER",
];
const PROBLEM: OrderState[] = ["FAILED", "REJECTED", "DECLINED", "CANCELLED"];
const FINISHED: OrderState[] = ["COMPLETED"];

// Keep workflow states intact for actions and history. Group them only for browsing.
export function orderGroup(state: string): string {
  switch (state) {
    case "CUSTOMER_REPLIED": return "IN_PRODUCTION";
    case "MATERIALS_WAITING": return "VERIFIED";
    case "MATERIAL_CHECKED": return "PLANNED";
    case "REJECTED": return "DECLINED";
    default: return state;
  }
}

export function orderLabel(state: OrderState): string {
  if (state === "REJECTED") return stateLabel("SUPERSEDED");
  if (state === "CUSTOMER_REPLIED") return stateLabel("PRODUCTION");
  if (orderGroup(state) === "VERIFIED") return stateLabel("MATERIALS");
  if (orderGroup(state) === "PLANNED") return stateLabel("SCHEDULE");
  return stateLabel(state);
}

export function orderTone(state: OrderState): "action" | "problem" | "done" | "neutral" {
  if (NEEDS_ACTION.includes(state)) return "action";
  if (PROBLEM.includes(state)) return "problem";
  if (FINISHED.includes(state)) return "done";
  return "neutral";
}

export function OrderStatusBadge({ state, testId }: { state: OrderState; testId?: string }) {
  return <span className={`badge badge-${orderTone(state)}`} data-testid={testId}>{orderLabel(state)}</span>;
}

export function MachineStatusBadge({ status }: { status: MachineStatus }) {
  return (
    <span className="badge badge-neutral">
      <span className="status-dot" style={{ background: statusColor(status) }} aria-hidden="true" />
      {stateLabel(status)}
    </span>
  );
}
