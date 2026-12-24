import type { DesignMatch, DesignPlan } from "../../api/types";

export type ProposalKind = "schedule" | "machine_status" | "breakdown" | "stock_count" | "send_email" | "confirm_fields" | "reuse_design" | "approve_plan" | "add_part" | "calibrate_routing" | "send_reply" | "replan";
/** Kinds that Ping's chat card can apply with one tap. */
export const oneTapKinds: ProposalKind[] = ["confirm_fields", "reuse_design", "approve_plan", "add_part", "calibrate_routing", "send_reply", "replan", "machine_status"];
export type ProposalStatus = "pending" | "applied" | "rejected" | "stale" | "superseded";
export type EmailDeliveryStatus = "draft" | "approved" | "sending" | "sent" | "failed" | "unknown";

interface Booking { order: string; start: string; end: string; id: string }
export interface ProposedSlot {
  machine: string;
  step: number;
  quantity: string;
  start: string;
  end: string;
  overtime: boolean;
}

interface ChangeByKind {
  schedule: {
    current: { id: string; machine: string; start_at: string; end_at: string; step: number; quantity: string; overtime: boolean }[];
    slots: ProposedSlot[];
    finish_date: string;
    target_date: string | null;
    meets_target: boolean;
    promise_date: string;
    previous_promise_date: string | null;
    overtime_hours: string;
    extra_cost: string;
    energy_kwh: string | null;
    energy_cost: string | null;
    currency: string;
    timezone: string;
  };
  machine_status: { before: string; after: string; bookings: Booking[] };
  breakdown: { before: string; after: string; expected_hours: number | null; note: string | null; bookings: Booking[] };
  stock_count: { before: string; after: string; unit: string; adjustment: string; note: string | null };
  confirm_fields: { status_before: string };
  reuse_design: DesignMatch & { order_id: string; quantity: string; plan: DesignPlan };
  add_part: {
    line: number;
    part_number: string;
    revision: string;
    customer: string;
    copy_from: {
      part_number: string;
      revision: string;
      routing: { step_number: number; machine_type: string; setup_minutes: number; cycle_seconds_per_part: string }[];
      materials: { code: string; unit: string; quantity_per_part: string; scrap_rate: string }[];
    } | null;
    alternatives: string[];
    other_missing: string[];
  };
  approve_plan: {
    approval_type: string;
    option_type: string;
    recommended: boolean;
    finish_date: string;
    due_date: string | null;
    overtime_hours: string;
    duplicate_orders?: string[];
    other_options: { option_type: string; finish_date: string }[];
  };
  replan: { reason: string };
  send_email: {
    outbound_id: string;
    recipient: string;
    subject: string;
    body: string;
    document_ids: string[];
    delivery_policy: string;
  };
  send_reply: {
    po_number: string | null;
    recipient: string;
    subject: string;
    body: string;
    on_po_thread: boolean;
    confirmation?: "ready" | "needs_company" | null;
  };
  calibrate_routing: {
    part_number: string;
    machine_code: string;
    machine_type: string;
    step_number: number;
    cycle_before: string;
    cycle_after: string;
    setup_before: number;
    setup_after: number;
    note?: string | null;
  };
}

interface ProposalBase {
  id: string;
  requester_id: string;
  decided_by: string | null;
  created_at: string;
  status: ProposalStatus;
  target_label: string;
  bundle_id?: string | null;
  source?: "chat" | "proactive" | "order_page";
  result: { reason?: string; outbound_id?: string; status?: EmailDeliveryStatus; error?: string | null } | null;
  conflicts?: { proposal_id: string; order: string; machine: string; start: string; end: string }[];
}

export type ActionProposal = {
  [K in ProposalKind]: ProposalBase & { kind: K; change: ChangeByKind[K] }
}[ProposalKind];

export const proposalLabels: Record<ProposalKind, string> = {
  schedule: "Schedule change",
  machine_status: "Machine status change",
  breakdown: "Breakdown report",
  stock_count: "Physical stock count",
  send_email: "Send client email",
  confirm_fields: "Confirm PO fields",
  reuse_design: "Reuse drawing and DFM",
  approve_plan: "Approve plan",
  add_part: "Add part",
  calibrate_routing: "Calibrate routing",
  send_reply: "Send customer reply",
  replan: "Re-plan",
};

export const proposalStatuses: Record<ProposalStatus, string> = {
  pending: "Pending review", applied: "Applied", rejected: "Rejected", stale: "Stale", superseded: "Superseded",
};

const emailDeliveryLabels: Record<EmailDeliveryStatus, string> = {
  draft: "Draft",
  approved: "Approved",
  sending: "Sending…",
  sent: "Sent",
  failed: "Delivery failed",
  unknown: "Delivery unknown",
};

/** Never label an unconfirmed email delivery as Sent or Applied. */
export function proposalStatusLabel(proposal: ActionProposal): string {
  if (proposal.kind === "send_email" && proposal.status === "applied") {
    return emailDeliveryLabels[proposal.result?.status ?? "unknown"];
  }
  return proposalStatuses[proposal.status];
}
