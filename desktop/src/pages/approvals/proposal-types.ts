export type ProposalKind = "schedule" | "machine_status" | "breakdown" | "stock_count";
export type ProposalStatus = "pending" | "applied" | "rejected" | "stale" | "superseded";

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
}

interface ProposalBase {
  id: string;
  requester_id: string;
  decided_by: string | null;
  created_at: string;
  status: ProposalStatus;
  target_label: string;
  result: { reason?: string } | null;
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
};

export const proposalStatuses: Record<ProposalStatus, string> = {
  pending: "Pending review", applied: "Applied", rejected: "Rejected", stale: "Stale", superseded: "Superseded",
};
