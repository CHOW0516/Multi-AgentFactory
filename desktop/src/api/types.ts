// Response types for every REST endpoint and WebSocket event (contract section I).
// Mirrors backend/app/schemas/api.py. Owned by P1: ask in docs/requests/<id>.md to change.
// Decimals arrive as strings (e.g. "12.50"); dates as "YYYY-MM-DD"; datetimes as ISO-8601 UTC.

export type Uuid = string;
export type DecimalString = string;
export type IsoDate = string;
export type IsoDateTime = string;

export type Role = "manager" | "sales" | "planner" | "store" | "qc" | "admin"; // qc: retired accounts only
export type AssignableRole = Exclude<Role, "qc">;
/** Department capability, e.g. "materials.view" (backend app/core/permissions.py). */
export type Capability = string;
export type MachineStatus = "running" | "idle" | "setup" | "down" | "maintenance";
export type OrderState =
  | "RECEIVED" | "EXTRACTED" | "NEEDS_FIELD_CHECK" | "DESIGNING" | "VERIFIED" | "MATERIALS_WAITING" | "MATERIAL_CHECKED" | "PLANNED"
  | "WAITING_APPROVAL" | "RECHECKING" | "CONFIRMED" | "REPLY_DRAFTED" | "CUSTOMER_REPLIED"
  | "IN_PRODUCTION" | "COMPLETED" | "REJECTED" | "DECLINED" | "REPLAN_NEEDED" | "SCHEDULE_BLOCKED" | "FAILED"
  | "WAITING_CUSTOMER" | "CANCELLED" | "SENDER_REVIEW" | "NOT_PO";
export type AgentName =
  | "orchestrator" | "order" | "material" | "planning" | "quality" | "plc" | "monitoring" | "maintenance" | "simulator" | "api";

export interface Page<T> { items: T[]; total: number; page: number; page_size: number }

// ---- material used by finished orders ----
export interface OrderMaterialUse { order_id: Uuid; order_number: string; customer_name: string | null; recorded_at: IsoDateTime; materials: { material_id: Uuid; material_code: string; material_name: string; unit: string; planned: DecimalString; used: DecimalString }[] }

// ---- auth / users / master data (P1) ----
export interface MeOut extends UserOut { capabilities: Capability[] }
export interface PermissionsOut { capabilities: { key: Capability; description: string; admin_only: boolean }[]; departments: AssignableRole[]; grants: Record<string, Capability[]> }
export interface UserOut { id: Uuid; name: string; email: string; role: Role; backup_approver_id: Uuid | null; is_active: boolean }
export interface TokenResponse { access_token: string; token_type: "bearer"; user: UserOut }
export interface UserCreate { name: string; email: string; role: AssignableRole; password: string; backup_approver_id?: Uuid | null }
export interface UserUpdate { name?: string; role?: AssignableRole; password?: string; backup_approver_id?: Uuid | null; is_active?: boolean }
export interface CustomerOut { id: Uuid; code: string; name: string; email: string | null; address: string | null }
export interface PartOut { id: Uuid; part_number: string; revision: string; description: string | null; customer_id: Uuid | null; qc_sample_every: number; qc_notes: string | null }
export interface BomLineOut { id: Uuid; material_id: Uuid; quantity_per_part: DecimalString; scrap_rate: DecimalString }
export interface RoutingStepOut { id: Uuid; step_number: number; machine_type: string; setup_minutes: number; cycle_seconds_per_part: DecimalString }
export interface SupplierOut { id: Uuid; name: string; email: string | null }
export interface MachineOut { id: Uuid; code: string; name: string; machine_type: string; status: MachineStatus; floor_x: number; floor_y: number; running_kw?: DecimalString | null; idle_kw?: DecimalString | null }
export interface ShiftOut { id: Uuid; name: string; weekday: number; start_time: string; end_time: string }
export interface HolidayOut { id: Uuid; holiday_date: IsoDate; name: string }
export interface FactoryMemoryOut { id: Uuid; scope_type: string; scope_key: string; summary: string; source_type: string; source_id: Uuid | null; confidence: number; created_at: IsoDateTime; created_by_name: string | null }
export interface SettingsOut { app_mode: "demo" | "production"; currency: string; timezone: string; values: Record<string, number> }
export interface CompanyDetails { company_name: string; company_address: string; company_phone: string; company_email: string; payment_terms: string }
export interface HealthOut { status: "ok" | "degraded"; database: boolean; app_mode: string }

// ---- orders (P2) ----
export interface OrderLineOut { id: Uuid; line_number: number; part_id: Uuid | null; part_number_text: string | null; revision_text: string | null; quantity: DecimalString; unit_price: DecimalString | null }
export interface OrderSummary { id: Uuid; order_number: string; customer_id: Uuid | null; customer_name: string | null; customer_hint?: string | null; po_number: string | null; status: OrderState; due_date: IsoDate | null; promised_date: IsoDate | null; late_risk: boolean; created_at: IsoDateTime; stage?: StageSummary }
export interface OrderDetail extends OrderSummary { po_revision: string | null; delivery_address: string | null; notes: string | null; quotation_id: Uuid | null; source_document_id: Uuid | null; lines: OrderLineOut[]; progress?: OrderProgress }
export interface ExtractedFieldOut { id: Uuid; field_name: string; value: string | null; confidence: DecimalString; source_page: number | null; source_text: string | null; needs_check: boolean; check_reason: string | null; corrected_value: string | null; corrected_by: Uuid | null }
export interface FieldCorrection { field_id: Uuid; corrected_value: string }
export interface ImpactedOrder { order_id: Uuid; order_number: string; old_finish: IsoDate | null; new_finish: IsoDate | null; still_meets_due_date: boolean }
export type PlanOptionType = "as_requested" | "delay" | "split" | "overtime" | "move_other_order" | "cheaper_energy";
export interface DeliveryConfidence { chance_on_time: number | null; likely_date: IsoDate; safe_date: IsoDate; runs: number; low_history?: boolean }
export interface PlanOptionOut { id: Uuid; option_type: PlanOptionType; finish_date: IsoDate; split_quantity_first: DecimalString | null; split_finish_date_first: IsoDate | null; overtime_hours: DecimalString; extra_cost: DecimalString; energy_kwh?: DecimalString | null; energy_cost?: DecimalString | null; margin: DecimalString | null; machine_load: Record<string, number> | null; impacted_orders: ImpactedOrder[]; explanation: string | null; is_recommended: boolean; status: string; confidence?: DeliveryConfidence | null }
export interface MaterialNeed { material_id: Uuid; material_code: string; material_name: string; unit: string; needed: DecimalString; available: DecimalString; held: DecimalString; short: DecimalString; on_the_way?: DecimalString; arrives: IsoDate | null; last_counted_at: IsoDateTime | null }
export interface MaterialStatusOut { material_ready_date: IsoDate | null; hold_expires_at: IsoDateTime | null; needs: MaterialNeed[]; data_warnings: string[]; predicted_finish_date?: IsoDate | null; predicted_late?: boolean }
export interface CustomerMessageOut { id: Uuid; order_id: Uuid; plan_option_id: Uuid | null; subject: string; draft_text: string; status: "draft" | "sent_by_sales" | "sent_by_gmail"; sent_at: IsoDateTime | null; send_to?: string | null; can_send_by_gmail?: boolean; requires_gmail?: boolean; confirmation?: "ready" | "needs_company" | null }

// ---- materials / quotations / planning (P2) ----
export type MovementType = "receive" | "issue" | "scrap" | "return" | "adjust";
export interface MaterialOut { id: Uuid; code: string; name: string; unit: string; min_stock: DecimalString; unit_cost: DecimalString | null; stock: DecimalString; held: DecimalString; available: DecimalString; last_counted_at: IsoDateTime | null; warnings: string[] }
export interface StockMovementIn { material_id: Uuid; quantity: DecimalString | number; movement_type: MovementType; reference?: string | null; reason?: string | null; order_id?: Uuid | null }
export interface StockMovementOut { id: Uuid; material_id: Uuid; quantity: DecimalString; movement_type: MovementType; reference: string | null; reason: string | null; order_id: Uuid | null; user_id: Uuid | null; created_at: IsoDateTime }
export interface StockHoldOut { id: Uuid; material_id: Uuid; order_id: Uuid; quantity: DecimalString; hold_type: "temporary" | "firm"; expires_at: IsoDateTime | null }
export type PurchaseStatus = "draft" | "sent" | "received" | "cancelled";
export interface PurchaseRequestOut {
  id: Uuid; material_id: Uuid; supplier_id: Uuid | null; order_id: Uuid | null; quantity: DecimalString; needed_by: IsoDate | null; status: PurchaseStatus | string;
  created_at?: IsoDateTime | null; sent_at?: IsoDateTime | null; expected_on?: IsoDate | null; received_at?: IsoDateTime | null; received_quantity?: DecimalString | null;
  material_code?: string | null; material_unit?: string | null; supplier_name?: string | null; order_number?: string | null;
  expected_arrival?: IsoDate | null; arrival_is_estimate?: boolean; is_late?: boolean;
  arrival_if_sent_today?: IsoDate | null; made_by?: string | null; reason?: PurchaseReason | null;
}
/** The numbers the material agent saw when it drafted a purchase. */
export interface PurchaseReason {
  kind: "order" | "low_stock"; needed: DecimalString; stock: DecimalString; usable: DecimalString;
  already_ordered: DecimalString; lead_time_days: number | null;
}
export interface PurchaseRequestIn { material_id: Uuid; supplier_id?: Uuid | null; order_id?: Uuid | null; quantity: DecimalString | number; needed_by?: IsoDate | null; send?: boolean; expected_on?: IsoDate | null }
export interface SupplierChoice { supplier_id: Uuid; supplier_name: string; lead_time_days: number; unit_price: DecimalString | null }
export interface OrderNeed { order_id: Uuid; order_number: string; needed: DecimalString; due_date: IsoDate | null }
export interface MaterialSupplyOut {
  available: DecimalString; min_stock: DecimalString; needed_by_orders: DecimalString; orders: OrderNeed[];
  on_order: DecimalString; in_draft: DecimalString; next_arrival: IsoDate | null;
  suggested_quantity: DecimalString; suggested_needed_by: IsoDate | null; suppliers: SupplierChoice[];
}
export interface CycleCountIn { material_id: Uuid; counted_quantity: DecimalString | number; note?: string | null }
export interface QuotationOut { id: Uuid; quote_number: string; customer_id: Uuid; part_id: Uuid; quantity: DecimalString; unit_price: DecimalString; quoted_due_date: IsoDate | null; status: string }
export interface QuotationIn { customer_id: Uuid; part_id: Uuid; quantity: DecimalString | number; unit_price: DecimalString | number; quoted_due_date?: IsoDate | null }
export interface WhatIfRequest { part_id: Uuid; quantity: DecimalString | number; due_date: IsoDate }
export type OrderWhatIfRequest =
  | { kind: "machine_stop"; machine_id: Uuid; days: number }
  | { kind: "rush_order"; part_id: Uuid; quantity: DecimalString }
  | { kind: "overtime"; days_sooner: number };
export interface OrderWhatIfResult { plan_finish_date: IsoDate; due_date: IsoDate | null; new_finish_date: IsoDate | null; overtime_hours: DecimalString | null; overtime_cost: DecimalString | null; out_of_time: boolean }
export interface WhatIfResult { can_meet_due_date: boolean; earliest_finish_date: IsoDate; material_ready_date: IsoDate; explanation: string | null; confidence?: DeliveryConfidence | null }
export interface ScheduleSlotOut { id: Uuid; order_id: Uuid; order_number: string; machine_id: Uuid; routing_step: number; quantity: DecimalString; start_at: IsoDateTime; end_at: IsoDateTime; status: "tentative" | "locked" | "done"; is_overtime: boolean }
export interface MaintenanceWindowOut { machine_id: Uuid; start_at: IsoDateTime; end_at: IsoDateTime | null; maintenance_type: "breakdown" | "planned"; note?: string | null }
export interface ScheduleOut { slots: ScheduleSlotOut[]; maintenance: MaintenanceWindowOut[] }

// ---- approvals / chat / agents / dashboard / history / quality / machines (P3) ----
export interface ApprovalSummary { id: Uuid; order_id: Uuid; order_number: string; customer_name: string | null; approval_type: "order" | "replan"; status: "waiting" | "decided" | "cancelled"; due_date: IsoDate | null; waiting_since: IsoDateTime; reminded: boolean }
export interface QuotationComparison { field: string; po_value: string | null; quote_value: string | null; matches: boolean }
export interface ApprovalPack extends ApprovalSummary { actions?: ActionOut[]; document_url: string | null; fields: ExtractedFieldOut[]; quotation_comparison: QuotationComparison[]; material: MaterialStatusOut; plan_options: PlanOptionOut[]; gantt_slots: ScheduleSlotOut[]; customer_message: CustomerMessageOut | null; what_changed: string[] | null; duplicate_orders?: { id: Uuid; order_number: string; status: string }[] }
export interface ApprovalDecisionIn { decision: "approve" | "reject" | "choose_option" | "question"; chosen_option_id?: Uuid | null; reject_reason?: "replan" | "counter_offer" | "decline" | null; comment?: string | null }
export interface ChatRequest { message: string; order_id?: Uuid | null }
export interface AgentSummary { name: AgentName; parent?: AgentName | null; job_scope: string; uses_llm: boolean; queue_depth: number; in_progress: number; success_rate_today: number; average_latency_ms: number; tokens_today: number; cost_today_usd: number; dead_letter_count: number; last_seen: IsoDateTime | null }
export interface LocalizedMessage { key: string; values: Record<string, string | number> }
export interface AgentMessageOut { message_id: Uuid; correlation_id: Uuid | null; order_id: Uuid | null; message_type: "task" | "result" | "event"; from_agent: AgentName; to_agent: AgentName | null; action: string; status: "ok" | "partial" | "failed" | null; payload: Record<string, unknown>; notes: string | null; latency_ms: number | null; tokens_in: number; tokens_out: number; cost_usd: DecimalString; sent_at: IsoDateTime; summary?: string; message_template?: LocalizedMessage | null }
export interface TimelineEntry { at: IsoDateTime; kind: "state_change" | "agent_message" | "human_action" | "document"; title: string; detail: Record<string, unknown> | null; actor: string | null; stage?: StageKey | null }
export interface AttentionItem extends NoticeTemplates { severity: "high" | "medium"; kind: string; title: string; detail: string | null; link: string; action: string; agent?: AgentName | null }
export interface KpiTile { key: string; label: string; value: number; unit: string | null; trend: number | null }
export interface ChartSeries { name: string; points: [string, number][] }
export interface ChartOut { name: string; series: ChartSeries[] }
export interface AuditEntryOut { id: Uuid; user_id: Uuid | null; agent: string | null; action: string; entity: string; entity_id: string | null; before: Record<string, unknown> | null; after: Record<string, unknown> | null; created_at: IsoDateTime }
export interface QcCheck { name: string; kind: "first_piece" | "sample" | "final"; every_n: number | null; spec: string | null }
export interface QcPlanOut { id: Uuid; order_id: Uuid; checks: QcCheck[] }
export interface QcRecordIn { order_id: Uuid; check_name: string; result: "pass" | "fail"; measured_value?: string | null; note?: string | null }
export interface QcRecordOut { id: Uuid; order_id: Uuid; check_name: string; result: "pass" | "fail"; measured_value: string | null; inspector_id: Uuid | null; note: string | null; created_at: IsoDateTime }
export interface MachineEventOut { id: Uuid; event_type: string; value: string; happened_at: IsoDateTime }
export interface JobRef { order_id: Uuid; order_number: string; start_at: IsoDateTime; end_at: IsoDateTime; quantity: DecimalString }
export interface MachinePerformance {
  speed_ratio: number;
  setup_overrun_minutes: number;
  setup_p80_minutes: number;
  micro_stop_rate: number;
  sample_count: number;
  observed_running_seconds: number;
  last_observed_at: IsoDateTime | null;
  drift_alert: boolean;
  summary: string | null;
}
export interface MachineOverview { machine: MachineOut; telemetry?: MachineTelemetry | null; performance?: MachinePerformance | null; current_job: JobRef | null; next_jobs: JobRef[]; utilisation_today: number; recent_events: MachineEventOut[]; maintenance_history: MaintenanceWindowOut[] }
export interface MachineTelemetry { source: "simulator" | "plc" | "manual"; state: "live" | "stale" | "disconnected" | "none"; last_ok_at: IsoDateTime | null }
export interface PlcAdminConfig {
  host: string; port: number; unit_id: number; mapping_file: string;
  poll_seconds: number; heartbeat_seconds: number; power_refresh_seconds: number;
  mapping_loaded: boolean; mapping_error: string | null;
}
export interface PlcAdminMachine {
  id: Uuid; code: string; name: string; machine_type: string; status: MachineStatus;
  data_source: "plc" | "simulator" | "manual"; channel: number | null;
  latest_power_kw: number | null; power_at: IsoDateTime | null;
  telemetry: {
    source: "simulator" | "plc" | "manual"; state: "live" | "stale" | "disconnected" | "none";
    connected: boolean; last_ok_at: IsoDateTime | null; heartbeat_value: number | null;
    heartbeat_changed_at: IsoDateTime | null; consecutive_failures: number; last_error: string | null;
  };
  open_breakdown: { start_at: IsoDateTime; note: string | null; fault_code: number | null; fault_label: string | null } | null;
}
export interface PlcAdminOut {
  as_of: IsoDateTime;
  config: PlcAdminConfig;
  summary: {
    total_machines: number; plc_machines: number; simulator_machines: number; manual_machines: number;
    live: number; stale: number; disconnected: number; uninitialized: number;
  };
  machines: PlcAdminMachine[];
  adapter: { last_seen: IsoDateTime | null; events_today: number; pending_outbox: number; rejected_outbox: number };
}
export interface PlcProbeChannel {
  channel: number; machine_code: string | null; ok: boolean; protocol_version: number | null;
  status: MachineStatus | null; fault_code: number | null; fault_label: string | null;
  heartbeat: number | null; heartbeat_advanced: boolean; counter: number | null;
  power_kw: number | null; error: string | null;
}
export interface PlcProbeOut {
  ok: boolean; host: string; port: number; unit_id: number;
  checked_at: IsoDateTime; error: string | null; channels: PlcProbeChannel[];
}
export interface FloorMachine { telemetry?: MachineTelemetry | null; id: Uuid; code: string; name: string; machine_type: string; status: MachineStatus; floor_x: number; floor_y: number; rotation?: number; current_order_number: string | null; part_count: number; utilisation_today: number }
export interface FloorOut { machines: FloorMachine[]; orders_in_production: number; pending_approvals: number; layout?: FloorLayout }
export interface FloorCatalogItem { kind: string; label: string; category: "Machines" | "Structure" | "Furniture" | "Markings"; width: number; height: number; solid: boolean; resizable: boolean }
export interface GridPlacement { id: Uuid; x: number; y: number; rotation: 0 | 90 | 180 | 270 }
export interface LayoutMachine extends GridPlacement { code: string; name: string; machine_type: string }
export interface LayoutDecor extends GridPlacement { kind: string; name: string; width: number; height: number }
export interface FloorDocument { origin_x: number; origin_y: number; columns: number; rows: number; machines: LayoutMachine[]; decor: LayoutDecor[] }
export interface FloorLayout extends FloorDocument { revision: number; catalog: FloorCatalogItem[] }
export interface NoticeTemplates { message_template?: LocalizedMessage | null; detail_template?: LocalizedMessage | null }
export interface NotificationOut extends NoticeTemplates { id: Uuid; kind: string; title: string; body: string | null; link: string | null; read_at: IsoDateTime | null; created_at: IsoDateTime; agent?: AgentName | null; severity?: "info" | "warning" | "critical"; actionable?: boolean }

// ---- WebSocket (WS /ws) ----
// Copy of every RabbitMQ envelope plus metrics (from event.agent_message).
export interface AgentMessageEventData {
  message_id: Uuid; correlation_id: Uuid | null; order_id: Uuid | null;
  type: "task" | "result" | "event"; from_agent: AgentName; to_agent: AgentName | null; action: string;
  payload: Record<string, unknown>; status: "ok" | "partial" | "failed" | null; notes: string | null;
  attempt: number; in_reply_to: Uuid | null; reply_by: IsoDateTime | null; sent_at: IsoDateTime;
  latency_ms: number | null; tokens_in: number; tokens_out: number; cost_usd: number; summary?: string; message_template?: LocalizedMessage | null;
}
export interface LiveEventDataMap {
  agent_message: AgentMessageEventData;
  order_state_changed: { order_id: Uuid; from_state: OrderState | null; to_state: OrderState };
  approval_created: { approval_id: Uuid; order_id: Uuid; approval_type: "order" | "replan" };
  machine_status_changed: { machine_id: Uuid; status: MachineStatus };
  factory_action_applied: { kind: "schedule" | "machine_status" | "breakdown" | "stock_count" | "confirm_fields" | "reuse_design" | "approve_plan" | "add_part" | "calibrate_routing" | "replan" | "auto_ripple_shift" };
  chat_thread_changed: { thread_id: Uuid; deleted?: boolean };
  chat_proposal_changed: { proposal_id: Uuid };
  chat_progress: {
    thread_id: Uuid;
    entry_id: Uuid;
    phase: "tool_start" | "tool_done" | "token_delta" | "done";
    tool?: string;
    label?: string;
    delta?: string;
    stop?: string;
  };
  permissions_changed: { role: string };
  notification: NoticeTemplates & { user_ids: Uuid[]; kind: string; title: string; body: string | null; link: string | null; agent?: AgentName | null; actionable?: boolean };
}
export type LiveEventType = keyof LiveEventDataMap;
export interface LiveEvent<T extends LiveEventType = LiveEventType> { type: T; data: LiveEventDataMap[T]; at: IsoDateTime }

// ---- Agent huddles (GET /huddles) ----
export interface HuddleView { facts: Record<Uuid, string[]>; view: string | null; failed: boolean }
export interface HuddleRound {
  round: number;
  picks: Record<Uuid, { option_id: Uuid; reason: string }>;
  summary: string | null;
  conflicts: string[];
  verified: boolean;
  maintenance_notes?: string[];
}
export interface HuddleOut {
  id: Uuid; created_at: IsoDateTime; finished_at: IsoDateTime | null; reason: string;
  status: "new" | "gathering" | "deciding" | "done" | "no_pick";
  orders: { order_id: Uuid; order_number: string }[];
  views: Partial<Record<"planning" | "material" | "quality" | "order", HuddleView>>;
  picks: Record<Uuid, { option_id: Uuid; reason: string }>;
  summary: string | null;
  rounds?: HuddleRound[] | null;
  localizations?: Partial<Record<"zh-Hans" | "ms", {
    summary: string | null;
    reasons: Record<Uuid, string | null>;
    views: Partial<Record<"material" | "quality" | "order", string | null>>;
  }>> | null;
}
export interface AiImpactOut {
  chat_turns_total: number;
  avg_latency_ms: number | null;
  total_cost_usd: number | null;
  avg_cost_per_turn_usd: number | null;
  compacted_threads: number;
  auto_rippled_shifts: number;
  verified_huddles: number;
  huddles_resolved_conflicts: number;
  plc_profiles_learned: number;
  /** [right, total] in the last 90 days */
  track_record?: Record<"finish_dates" | "plans_followed" | "po_fields", [number, number]>;
  plc_drift_alerts: number;
  factory_memories_count: number;
}

/** A customer's email answer to a counter-offer, read by the order agent. Sales confirms it. */
export interface CustomerReplyOut {
  id: Uuid; order_id: Uuid; created_at: IsoDateTime; sender: string; subject: string; body: string;
  verdict: "accepts" | "rejects" | "question" | "not_about_order" | "unread";
  confidence: number | null; quote: string | null;
  status: "open" | "accepted" | "rejected" | "ignored"; handled_at: IsoDateTime | null;
}

// Shared Gmail integration. Google credentials are never part of the renderer contract.
export interface GoogleMailStatus {
  source: "imap" | "gmail";
  configured: boolean;
  account_email: string | null;
  status: "disconnected" | "connected" | "syncing" | "expired" | "revoked" | "error";
  connected: boolean;
  scopes: string[];
  last_sync_at: string | null;
  last_error: string | null;
}
export interface GoogleMailDesktop {
  connect(apiBase: string, sessionToken: string): Promise<void>;
  cancel(): Promise<void>;
}
declare global { interface Window { factoryGoogleMail?: GoogleMailDesktop } }

// ---- Order progress (CONTRACT-FU.md) ----
export type StageKey = "po_review" | "designing" | "materials" | "schedule" | "production";
export interface DesignMaterial {
  material_id: Uuid;
  code: string;
  unit: string;
  grade: string;
  size: string;
  quantity: string;
}

export interface StockChoice {
  material_id: string;
  code: string;
  unit: string;
  grade: string;
  size: string;
}

/** The material a customer printed on the PO or the drawing, compared with the part's saved material. */
export interface StatedMaterial {
  source: "po" | "drawing";
  text: string;
  part_number: string | null;
  status: "match" | "differs" | "unknown";
  saved: StockChoice[];
  suggestion: StockChoice | null;
}

export interface StatedMaterials {
  items: StatedMaterial[];
  needs_drawing: boolean;
  drawing_read: boolean;
}

export interface DesignPlan {
  manufacturing_steps: string;
  tooling: string;
  tolerances: string;
  finishes: string;
  inspection: string;
  missing_information: string;
  proposed_changes: string;
  version?: number;
  missing_resolved: boolean;
  customer_approved: boolean;
  drawings_reviewed: boolean;
  drawing_id?: Uuid | null;
  drawing_revision?: string;
  materials: DesignMaterial[];
  routes: {
    part_id: Uuid;
    part_number: string;
    step_number: number;
    machine_type: string;
    setup_minutes: number;
    cycle_seconds_per_part: string;
  }[];
}
export type StageState = "pending" | "active" | "done" | "waiting" | "blocked" | "failed" | "not_required";
export type StageAgent = "order" | "material" | "planning" | "plc";
export type BlockerCode =
  | "design_review" | "schedule_prerequisite" | "design_reuse_review"
  | "sender_review" | "fields_need_review" | "material_shortage" | "material_on_the_way" | "material_arrival_unknown" | "hold_expired"
  | "reservation_incomplete" | "stock_restored_plan_outdated" | "no_plan_options" | "plan_review_waiting"
  | "replanning" | "customer_answer_waiting" | "customer_reply_needs_review" | "reply_draft_unsent"
  | "background_processing" | "worker_timeout" | "workflow_failed" | "workflow_inconsistent";
export type ActionCode =
  | "release_intake" | "review_fields" | "open_plan_review" | "approve_plan" | "replan" | "counter_offer"
  | "decline" | "ask_question" | "customer_accepted" | "customer_rejected" | "handle_customer_reply"
  | "mark_reply_sent" | "send_reply" | "retry" | "cancel" | "treat_as_po";

export interface StageOut {
  key: StageKey;
  agent: StageAgent;
  state: StageState;
  summary: string;
  visits: number;
  updated_at: IsoDateTime | null;
}

export interface TaskOut {
  agent: string;
  action: string;
  label: string;
  attempt: number;
  max_attempts: number;
  deadline: IsoDateTime | null;
  overdue: boolean;
}

export interface BlockerOut {
  code: BlockerCode;
  stage: StageKey;
  message: string;
  owner: "person" | "system";
  evidence: Record<string, unknown>;
}

export interface ActionOut {
  code: ActionCode;
  stage: StageKey;
  label: string;
  method: "GET" | "POST" | "PATCH";
  path: string;
  link: string | null;
  body: Record<string, unknown> | null;
  needs_reason: boolean;
  approval_id: Uuid | null;
}

export interface DesignMatch {
  source_order_id: Uuid;
  source_order_number: string;
  drawing_id: Uuid;
  revision: string;
  file_name: string;
}

export interface OrderProgress {
  design_matches?: DesignMatch[];
  design_selection?: DesignMatch | null;
  current_stage: StageKey | null;
  outcome: null | "completed" | "cancelled" | "rejected" | "declined" | "failed" | "not_po";
  stages: StageOut[];
  task: TaskOut | null;
  blockers: BlockerOut[];
  actions: ActionOut[];
  history_available: boolean;
  consistent: boolean;
  data_as_of: IsoDateTime;
}

export interface StageSummary {
  current_stage: StageKey | null;
  state: StageState;
  label: string;
  blocker: string | null;
}

export type SitePoint = [x: number, z: number];
export interface SiteBuilding { outline: SitePoint[]; levels: number | null; height: number | null; kind: "industrial" | "house" | "tower" | "other" }
export interface SiteRoad { line: SitePoint[]; kind: "main" | "street" | "path" | "rail" }
export interface SiteGround { outline: SitePoint[]; kind: "green" | "trees" | "water" | "parking" }
/** A rectangle on the ground: its middle, its size in metres and how far it is turned, in degrees clockwise seen from above. */
export interface SiteRect { x: number; z: number; width: number; depth: number; angle: number }
/** What stands around the factory, in metres from the middle of its own building, already turned: x along the hall, z towards its front. */
export interface FloorSite {
  version: string; label: string; latitude: number; longitude: number;
  building: { width: number; depth: number };
  buildings: SiteBuilding[]; roads: SiteRoad[]; grounds: SiteGround[];
}
/** The map to pick a building from, in metres from its middle: x to the east, z to the south. */
export interface SiteArea {
  latitude: number; longitude: number; radius: number;
  buildings: (SiteBuilding & { id: string; rect: SiteRect })[]; roads: SiteRoad[]; grounds: SiteGround[];
}
export interface SitePlace { label: string; latitude: number; longitude: number }
/** `front` is how many quarter turns clockwise the front of the hall is away from the side that faces most to the south. */
export interface SiteChoice { label: string; latitude: number; longitude: number; building_id: string | null; rect: SiteRect; front: 0 | 1 | 2 | 3 }
