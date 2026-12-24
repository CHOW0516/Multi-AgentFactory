"""Response models for the REST API (contract section I).

Owners of each endpoint return these shapes. The desktop mirrors them in desktop/src/api/types.ts.
Add a model here by request to P1 (docs/requests/<id>.md); do not define a different shape locally.
"""

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Any, Literal

from pydantic import (
    AfterValidator,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    StringConstraints,
    model_validator,
)

from app.schemas.floor import LayoutOut
from app.schemas.preferences import ReplyLanguage

Role = Literal["manager", "sales", "planner", "store", "qc", "admin"]  # qc: retired accounts only (0009)
AssignableRole = Literal["manager", "sales", "planner", "store", "admin"]
MachineStatus = Literal["running", "idle", "setup", "down", "maintenance"]


# Names people type: no blanks, no control characters, and the width of the database column.
def text(length: int):
    return Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=length,
                                            pattern=r"^[^\x00-\x1f\x7f]*$")]


EMAIL = StringConstraints(strip_whitespace=True, max_length=200, pattern=r"^[^@\s\x00-\x1f]+@[^@\s\x00-\x1f]+$")
OptionalEmail = Annotated[
    Annotated[str, EMAIL] | None,
    BeforeValidator(lambda value: None if isinstance(value, str) and not value.strip() else value),
]
BusinessDate = Annotated[date, Field(ge=date(2000, 1, 1), le=date(2100, 12, 31))]


class ApiModel(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class Page[ItemT](ApiModel):
    items: list[ItemT]
    total: int
    page: int
    page_size: int


# ---- auth / users (P1) ----
def bcrypt_password(value: str) -> str:
    if len(value.encode("utf-8", "surrogatepass")) > 72 or "\x00" in value:
        raise ValueError("Use at most 72 bytes and no NUL character")
    return value


# The desktop asks for 10 characters too (SettingsPage.tsx).
NewPassword = Annotated[str, Field(min_length=10), AfterValidator(bcrypt_password)]


class LoginRequest(BaseModel):
    email: str = Field(max_length=320)
    password: str = Field(max_length=1024)


class TokenResponse(ApiModel):
    access_token: str
    token_type: str = "bearer"
    user: "UserOut"


class UserOut(ApiModel):
    id: uuid.UUID
    name: str
    email: str
    role: Role
    backup_approver_id: uuid.UUID | None
    is_active: bool


class MeOut(UserOut):
    capabilities: list[str]


class UserCreate(BaseModel):
    name: text(120)
    email: Annotated[str, EMAIL]
    role: AssignableRole
    password: NewPassword
    backup_approver_id: uuid.UUID | None = None


class UserUpdate(BaseModel):
    name: text(120) | None = None
    role: AssignableRole | None = None
    password: NewPassword | None = None
    backup_approver_id: uuid.UUID | None = None
    is_active: bool | None = None


# ---- master data (P1) ----
class CustomerOut(ApiModel):
    id: uuid.UUID
    code: str
    name: str
    email: str | None
    address: str | None


class CustomerIn(BaseModel):
    code: text(30)
    name: text(200)
    email: OptionalEmail = None
    address: str | None = None


class PartOut(ApiModel):
    id: uuid.UUID
    part_number: str
    revision: str
    description: str | None
    customer_id: uuid.UUID | None
    qc_sample_every: int
    qc_notes: str | None


class PartIn(BaseModel):
    part_number: text(60)
    revision: text(10)
    description: str | None = None
    customer_id: uuid.UUID | None = None
    qc_sample_every: int = Field(default=50, ge=1, le=1_000_000)
    qc_notes: str | None = None


class BomLineOut(ApiModel):
    id: uuid.UUID
    material_id: uuid.UUID
    quantity_per_part: Decimal
    scrap_rate: Decimal


class BomLineIn(BaseModel):
    material_id: uuid.UUID
    quantity_per_part: Decimal = Field(gt=0, lt=10**10, decimal_places=4)
    scrap_rate: Decimal = Field(default=Decimal("0"), ge=0, le=1, decimal_places=4)  # 0.05 = 5%


class RoutingStepOut(ApiModel):
    id: uuid.UUID
    step_number: int
    machine_type: str
    setup_minutes: int
    cycle_seconds_per_part: Decimal


class RoutingStepIn(BaseModel):
    step_number: int = Field(ge=1, le=999)
    machine_type: text(40)
    setup_minutes: int = Field(default=0, ge=0, le=100_000)
    cycle_seconds_per_part: Decimal = Field(ge=0, lt=10**8, decimal_places=2)

    @model_validator(mode="after")
    def takes_time(self):
        if not self.setup_minutes and not self.cycle_seconds_per_part:
            raise ValueError("Give the step a setup time or a cycle time")
        return self


class SupplierOut(ApiModel):
    id: uuid.UUID
    name: str
    email: str | None


class SupplierIn(BaseModel):
    name: text(200)
    email: OptionalEmail = None


class MachineOut(ApiModel):
    id: uuid.UUID
    code: str
    name: str
    machine_type: str
    status: MachineStatus
    floor_x: int
    floor_y: int
    running_kw: Decimal | None = None
    idle_kw: Decimal | None = None


class MachineEnergyPatch(BaseModel):
    """Power use in kW; null clears it (no energy tracking for the machine)."""

    running_kw: Decimal | None = Field(default=None, ge=0, le=100000)
    idle_kw: Decimal | None = Field(default=None, ge=0, le=100000)


class MachineIn(BaseModel):
    code: str
    name: str
    machine_type: str
    floor_x: int = 0
    floor_y: int = 0


class MachinePatch(BaseModel):
    name: str | None = None
    machine_type: str | None = None
    floor_x: int | None = None
    floor_y: int | None = None


class ShiftOut(ApiModel):
    id: uuid.UUID
    name: str
    weekday: int
    start_time: str
    end_time: str


class ShiftIn(BaseModel):
    name: text(60)
    weekday: int
    start_time: str  # "HH:MM"
    end_time: str


class HolidayOut(ApiModel):
    id: uuid.UUID
    holiday_date: date
    name: str


class HolidayIn(BaseModel):
    holiday_date: BusinessDate
    name: text(120)


class SettingsOut(ApiModel):
    app_mode: str
    currency: str
    timezone: str
    values: dict[str, float]
    chat_actions_enabled: bool = False


def optional_text(length: int):
    return Annotated[str, StringConstraints(strip_whitespace=True, max_length=length, pattern=r"^[^\x00-\x1f\x7f]*$")]


class CompanyDetails(BaseModel):
    """Printed on the order confirmation PDF. Empty lines are left out."""
    company_name: optional_text(200) = ""
    company_address: optional_text(200) = ""
    company_phone: optional_text(60) = ""
    company_email: optional_text(200) = ""
    payment_terms: optional_text(200) = ""


class SettingsPatch(BaseModel):
    values: dict[str, float]


class HealthOut(ApiModel):
    status: Literal["ok", "degraded"]
    database: bool
    app_mode: str


# ---- orders (P2) ----
class OrderLineOut(ApiModel):
    id: uuid.UUID
    line_number: int
    part_id: uuid.UUID | None
    part_number_text: str | None
    revision_text: str | None
    quantity: Decimal
    unit_price: Decimal | None


class OrderSummary(ApiModel):
    id: uuid.UUID
    order_number: str
    customer_id: uuid.UUID | None
    customer_name: str | None
    customer_hint: str | None = None  # who it is from while no customer is matched; not verified
    po_number: str | None
    status: str
    due_date: date | None
    promised_date: date | None
    late_risk: bool
    created_at: datetime
    stage: "StageSummary"


class OrderDetail(OrderSummary):
    progress: "OrderProgress"
    po_revision: str | None
    delivery_address: str | None
    notes: str | None
    quotation_id: uuid.UUID | None
    source_document_id: uuid.UUID | None
    lines: list[OrderLineOut]


class ExtractedFieldOut(ApiModel):
    id: uuid.UUID
    field_name: str
    value: str | None
    confidence: Decimal
    source_page: int | None
    source_text: str | None
    needs_check: bool
    check_reason: str | None
    corrected_value: str | None
    corrected_by: uuid.UUID | None


class FieldCorrection(BaseModel):
    field_id: uuid.UUID
    corrected_value: str


class ImpactedOrder(BaseModel):
    order_id: uuid.UUID
    order_number: str
    old_finish: date | None
    new_finish: date | None
    still_meets_due_date: bool


class DeliveryConfidence(ApiModel):
    """The plan replayed many times with random breakdowns and slower runs (no AI)."""

    chance_on_time: int | None  # percent of runs that ship by the due date
    likely_date: date  # half the runs ship by this date
    safe_date: date  # 9 in 10 runs ship by this date
    runs: int
    low_history: bool = False  # a machine of this order has too few finished jobs to judge it well


class PlanOptionOut(ApiModel):
    id: uuid.UUID
    option_type: Literal["as_requested", "delay", "split", "overtime", "move_other_order", "cheaper_energy"]
    finish_date: date
    split_quantity_first: Decimal | None
    split_finish_date_first: date | None
    overtime_hours: Decimal
    extra_cost: Decimal
    energy_kwh: Decimal | None = None
    energy_cost: Decimal | None = None
    margin: Decimal | None
    machine_load: dict[str, float] | None
    impacted_orders: list[ImpactedOrder]
    explanation: str | None
    is_recommended: bool
    status: str
    confidence: DeliveryConfidence | None = None


class MaterialNeed(ApiModel):
    material_id: uuid.UUID
    material_code: str
    material_name: str
    unit: str
    needed: Decimal
    available: Decimal
    held: Decimal
    short: Decimal
    on_the_way: Decimal = Decimal(0)  # part of the shortage that purchases sent for this order will cover
    arrives: date | None
    last_counted_at: datetime | None


class MaterialStatusOut(ApiModel):
    material_ready_date: date | None
    hold_expires_at: datetime | None
    needs: list[MaterialNeed]
    data_warnings: list[str]
    predicted_finish_date: date | None = None  # only while material is short and its arrival date is known
    predicted_late: bool = False  # the predicted completion is after the order's due date


class CustomerMessageOut(ApiModel):
    id: uuid.UUID
    order_id: uuid.UUID
    plan_option_id: uuid.UUID | None
    subject: str
    draft_text: str
    status: Literal["draft", "sent_by_sales", "sent_by_gmail"]
    sent_at: datetime | None
    # Filled on GET only: where "Send by Gmail" would write, and whether the shared Gmail can send now.
    send_to: str | None = None
    can_send_by_gmail: bool = False
    requires_gmail: bool = False
    # GET only: the order confirmation PDF. None when this reply does not confirm the order.
    confirmation: Literal["ready", "needs_company"] | None = None


# ---- materials (P2) ----
class MaterialOut(ApiModel):
    id: uuid.UUID
    code: str
    name: str
    unit: str
    min_stock: Decimal
    unit_cost: Decimal | None  # hidden (None) for the store role
    stock: Decimal
    held: Decimal
    available: Decimal
    last_counted_at: datetime | None
    warnings: list[str]


class StockMovementIn(BaseModel):
    material_id: uuid.UUID
    quantity: Decimal
    movement_type: Literal["receive", "issue", "scrap", "return", "adjust"]
    reference: str | None = None
    reason: str | None = None  # required for adjust
    order_id: uuid.UUID | None = None


class StockMovementOut(ApiModel):
    id: uuid.UUID
    material_id: uuid.UUID
    quantity: Decimal
    movement_type: str
    reference: str | None
    reason: str | None
    order_id: uuid.UUID | None
    user_id: uuid.UUID | None
    created_at: datetime


class StockHoldOut(ApiModel):
    id: uuid.UUID
    material_id: uuid.UUID
    order_id: uuid.UUID
    quantity: Decimal
    hold_type: Literal["temporary", "firm"]
    expires_at: datetime | None


class PurchaseReason(BaseModel):
    """Why the material agent drafted a purchase, in the numbers it saw at that moment."""

    kind: Literal["order", "low_stock"]
    needed: Decimal  # what the order needs, or the minimum stock
    stock: Decimal  # on the shelf, reserved or not
    usable: Decimal  # the part of it that this order (or the minimum) can count on
    already_ordered: Decimal = Decimal(0)  # earlier purchases for the same order
    lead_time_days: int | None = None  # of the chosen supplier, the fastest one


class PurchaseRequestOut(ApiModel):
    id: uuid.UUID
    material_id: uuid.UUID
    supplier_id: uuid.UUID | None
    order_id: uuid.UUID | None
    quantity: Decimal
    needed_by: date | None
    status: str
    created_at: datetime | None = None
    sent_at: datetime | None = None
    expected_on: date | None = None
    received_at: datetime | None = None
    received_quantity: Decimal | None = None
    # Filled in by the purchase list so the page needs no extra lookups.
    material_code: str | None = None
    material_unit: str | None = None
    supplier_name: str | None = None
    order_number: str | None = None
    expected_arrival: date | None = None  # expected_on, or a guess from lead time
    arrival_is_estimate: bool = False
    is_late: bool = False
    arrival_if_sent_today: date | None = None  # drafts: today + supplier lead time
    made_by: str | None = None  # a person's name, or "Ping" when the material agent drafted it
    reason: PurchaseReason | None = None  # only for purchases drafted by the material agent


class PurchaseRequestIn(BaseModel):
    material_id: uuid.UUID
    supplier_id: uuid.UUID | None = None
    order_id: uuid.UUID | None = None
    quantity: Decimal
    needed_by: BusinessDate | None = None
    send: bool = False  # True: already ordered from the supplier
    expected_on: BusinessDate | None = None


class PurchaseSendIn(BaseModel):
    supplier_id: uuid.UUID | None = None
    expected_on: BusinessDate | None = None


class PurchaseReceiveIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    material_id: uuid.UUID | None = None  # Optional scanned material for existing desktop clients.
    quantity: Decimal | None = None  # default: the ordered quantity
    reference: str | None = None


class SupplierChoice(BaseModel):
    supplier_id: uuid.UUID
    supplier_name: str
    lead_time_days: int
    unit_price: Decimal | None = None


class OrderNeed(BaseModel):
    order_id: uuid.UUID
    order_number: str
    needed: Decimal  # still needed, after what the order already holds
    due_date: date | None = None


class MaterialSupplyOut(BaseModel):
    """What open orders still need of one material, what is coming, and a suggested order."""
    available: Decimal
    min_stock: Decimal
    needed_by_orders: Decimal
    orders: list[OrderNeed]
    on_order: Decimal  # sent, not received yet
    in_draft: Decimal  # drafted, not sent yet
    next_arrival: date | None
    suggested_quantity: Decimal
    suggested_needed_by: date | None
    suppliers: list[SupplierChoice]


class CycleCountIn(BaseModel):
    material_id: uuid.UUID
    counted_quantity: Decimal
    note: str | None = None


# ---- quotations / planning (P2) ----
class QuotationOut(ApiModel):
    id: uuid.UUID
    quote_number: str
    customer_id: uuid.UUID
    part_id: uuid.UUID
    quantity: Decimal
    unit_price: Decimal
    quoted_due_date: date | None
    status: str


class QuotationIn(BaseModel):
    customer_id: uuid.UUID
    part_id: uuid.UUID
    quantity: Decimal
    unit_price: Decimal
    quoted_due_date: date | None = None


class WhatIfRequest(BaseModel):
    part_id: uuid.UUID
    quantity: Decimal
    due_date: date


class WhatIfResult(ApiModel):
    can_meet_due_date: bool
    earliest_finish_date: date
    material_ready_date: date
    explanation: str | None
    confidence: DeliveryConfidence | None = None


class MachineStopCheck(BaseModel):
    kind: Literal["machine_stop"]
    machine_id: uuid.UUID
    days: int = Field(ge=1, le=14)


class RushOrderCheck(BaseModel):
    kind: Literal["rush_order"]
    part_id: uuid.UUID
    quantity: Decimal = Field(gt=0, lt=Decimal("100000000000"), decimal_places=3)


class OvertimeCheck(BaseModel):
    kind: Literal["overtime"]
    days_sooner: int = Field(ge=1, le=14)


OrderWhatIfRequest = Annotated[
    MachineStopCheck | RushOrderCheck | OvertimeCheck, Field(discriminator="kind")
]


class OrderWhatIfResult(ApiModel):
    plan_finish_date: date
    due_date: date | None
    new_finish_date: date | None  # null: no plan was found under this change
    overtime_hours: Decimal | None
    overtime_cost: Decimal | None  # null: no overtime rate is set in Settings
    out_of_time: bool = False  # the planner stopped at its time limit, so a plan may still exist


class ScheduleSlotOut(ApiModel):
    id: uuid.UUID
    order_id: uuid.UUID
    order_number: str
    machine_id: uuid.UUID
    routing_step: int
    quantity: Decimal
    start_at: datetime
    end_at: datetime
    status: Literal["tentative", "locked", "done"]
    is_overtime: bool


class MaintenanceWindowOut(ApiModel):
    machine_id: uuid.UUID
    start_at: datetime
    end_at: datetime | None
    maintenance_type: Literal["breakdown", "planned"]
    note: str | None = None


class ScheduleOut(ApiModel):
    slots: list[ScheduleSlotOut]
    maintenance: list[MaintenanceWindowOut]


# ---- approvals / chat / agents / dashboard / history (P3) ----
class ApprovalSummary(ApiModel):
    id: uuid.UUID
    order_id: uuid.UUID
    order_number: str
    customer_name: str | None
    approval_type: Literal["order", "replan"]
    status: Literal["waiting", "decided", "cancelled"]
    due_date: date | None
    waiting_since: datetime
    reminded: bool


class QuotationComparison(ApiModel):
    field: str
    po_value: str | None
    quote_value: str | None
    matches: bool


class DuplicateOrder(ApiModel):
    id: uuid.UUID
    order_number: str
    status: str


class ApprovalPack(ApprovalSummary):
    actions: list["ActionOut"] = Field(default_factory=list)
    document_url: str | None
    fields: list[ExtractedFieldOut]
    quotation_comparison: list[QuotationComparison]
    material: MaterialStatusOut
    plan_options: list[PlanOptionOut]
    gantt_slots: list[ScheduleSlotOut]
    customer_message: CustomerMessageOut | None
    what_changed: list[str] | None
    duplicate_orders: list[DuplicateOrder]  # same customer, PO number and PO revision


class ApprovalDecisionIn(BaseModel):
    decision: Literal["approve", "reject", "choose_option", "question"]
    chosen_option_id: uuid.UUID | None = None
    reject_reason: Literal["replan", "counter_offer", "decline"] | None = None
    comment: str | None = None


class ChatPage(BaseModel):
    """The screen the user has open when they send a message to Ping."""
    title: str | None = Field(default=None, max_length=80)  # page name, e.g. "Orders"
    order_id: uuid.UUID | None = None  # set on an order page
    stage: str | None = Field(default=None, max_length=40)  # order page tab, e.g. "materials"


class ChatRequest(BaseModel):
    message: str
    thread_id: uuid.UUID | None = None
    order_id: uuid.UUID | None = None
    page: ChatPage | None = None
    page_note: str | None = Field(default=None, exclude=True)  # server-built, never from the client
    request_id: uuid.UUID = Field(default_factory=uuid.uuid4)
    previous_proposal_id: uuid.UUID | None = None
    reply_language: ReplyLanguage | None = None


class AgentSummary(ApiModel):
    name: str
    parent: str | None = None
    job_scope: str
    uses_llm: bool
    queue_depth: int
    in_progress: int
    success_rate_today: float
    average_latency_ms: float
    tokens_today: int
    cost_today_usd: float
    dead_letter_count: int
    last_seen: datetime | None


class AgentMessageOut(ApiModel):
    message_id: uuid.UUID
    correlation_id: uuid.UUID | None
    order_id: uuid.UUID | None
    message_type: Literal["task", "result", "event"]
    from_agent: str
    to_agent: str | None
    action: str
    status: str | None
    payload: dict[str, Any]
    notes: str | None
    latency_ms: int | None
    tokens_in: int
    tokens_out: int
    cost_usd: Decimal
    sent_at: datetime
    summary: str = ""
    message_template: dict | None = None


class TimelineEntry(ApiModel):
    stage: "StageKey | None" = None
    at: datetime
    kind: Literal["state_change", "agent_message", "human_action", "document"]
    title: str
    detail: dict[str, Any] | None
    actor: str | None


class AttentionItem(ApiModel):
    severity: Literal["high", "medium"]
    kind: str
    title: str
    detail: str | None
    link: str
    action: str
    agent: str | None = None
    message_template: dict | None = None
    detail_template: dict | None = None


class KpiTile(ApiModel):
    key: str
    label: str
    value: float
    unit: str | None
    trend: float | None


class ChartSeries(ApiModel):
    name: str
    points: list[tuple[str, float]]


class ChartOut(ApiModel):
    name: str
    series: list[ChartSeries]


class AuditEntryOut(ApiModel):
    id: uuid.UUID
    user_id: uuid.UUID | None
    agent: str | None
    action: str
    entity: str
    entity_id: str | None
    before: dict[str, Any] | None
    after: dict[str, Any] | None
    created_at: datetime


class QcCheck(ApiModel):
    name: str
    kind: Literal["first_piece", "sample", "final"]
    every_n: int | None
    spec: str | None


class QcPlanOut(ApiModel):
    id: uuid.UUID
    order_id: uuid.UUID
    checks: list[QcCheck]


class QcRecordIn(BaseModel):
    order_id: uuid.UUID
    check_name: str
    result: Literal["pass", "fail"]
    measured_value: str | None = None
    note: str | None = None


class QcRecordOut(ApiModel):
    id: uuid.UUID
    order_id: uuid.UUID
    check_name: str
    result: Literal["pass", "fail"]
    measured_value: str | None
    inspector_id: uuid.UUID | None
    note: str | None
    created_at: datetime


class MachineStatusIn(BaseModel):
    status: MachineStatus


class MachineOutputIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    count: int = Field(strict=True, ge=0, le=10**12)
    rejected_count: int = Field(default=0, strict=True, ge=0, le=10**12)
    order_id: uuid.UUID | None = None


class BreakdownIn(BaseModel):
    note: str | None = Field(default=None, max_length=2000)
    expected_hours: float | None = None


class MachineEventOut(ApiModel):
    id: uuid.UUID
    event_type: str
    value: str
    happened_at: datetime


class JobRef(ApiModel):
    order_id: uuid.UUID
    order_number: str
    start_at: datetime
    end_at: datetime
    quantity: Decimal


class MachineTelemetry(ApiModel):
    """Where a machine's data comes from and whether it is fresh. Separate from machine status:
    a lost connection is "disconnected", never a breakdown."""

    source: Literal["simulator", "plc", "manual"]
    state: Literal["live", "stale", "disconnected", "none"]
    last_ok_at: datetime | None


class MachinePerformanceOut(ApiModel):
    speed_ratio: float = 1.0
    setup_overrun_minutes: float = 0.0
    setup_p80_minutes: float = 0.0
    micro_stop_rate: float = 0.0
    sample_count: int = 0
    observed_running_seconds: int = 0
    last_observed_at: datetime | None = None
    drift_alert: bool = False
    summary: str | None = None


class MachineOverview(ApiModel):
    machine: MachineOut
    telemetry: MachineTelemetry | None = None
    performance: MachinePerformanceOut | None = None
    current_job: JobRef | None
    next_jobs: list[JobRef]
    utilisation_today: float
    recent_events: list[MachineEventOut]
    maintenance_history: list[MaintenanceWindowOut]


class FloorMachine(ApiModel):
    telemetry: MachineTelemetry | None = None
    id: uuid.UUID
    code: str
    name: str
    machine_type: str
    status: MachineStatus
    floor_x: int
    floor_y: int
    rotation: int = 0
    current_order_number: str | None
    part_count: int
    utilisation_today: float


class FloorOut(ApiModel):
    machines: list[FloorMachine]
    orders_in_production: int
    pending_approvals: int
    layout: LayoutOut | None = None


class NotificationOut(ApiModel):
    id: uuid.UUID
    kind: str
    title: str
    body: str | None
    link: str | None
    read_at: datetime | None
    created_at: datetime
    severity: str = "info"
    actionable: bool = False
    agent: str | None = None
    message_template: dict | None = None
    detail_template: dict | None = None


class LiveEvent(BaseModel):
    """What WS /ws sends."""

    type: Literal[
        "agent_message", "order_state_changed", "approval_created", "machine_status_changed", "notification"
    ]
    data: dict[str, Any]
    at: datetime


TokenResponse.model_rebuild()


class HuddleOrder(ApiModel):
    order_id: uuid.UUID
    order_number: str


class HuddleView(ApiModel):
    facts: dict[str, list[str]] = {}  # order id -> fact lines
    view: str | None = None
    failed: bool = False


class HuddlePick(ApiModel):
    option_id: uuid.UUID
    reason: str


class HuddleOut(ApiModel):
    id: uuid.UUID
    created_at: datetime
    finished_at: datetime | None
    reason: str
    status: Literal["new", "gathering", "deciding", "done", "no_pick"]
    orders: list[HuddleOrder]
    views: dict[str, HuddleView]  # planning, material, quality, order
    picks: dict[str, HuddlePick]  # order id -> pick
    summary: str | None
    localizations: dict | None = None
    rounds: list[dict] | None = None


class FactoryMemoryOut(ApiModel):
    id: uuid.UUID
    scope_type: str
    scope_key: str
    summary: str
    source_type: str
    source_id: uuid.UUID | None = None
    confidence: float
    created_at: datetime
    created_by_name: str | None = None  # empty when the system wrote it


class CustomerReplyOut(ApiModel):
    id: uuid.UUID
    order_id: uuid.UUID
    created_at: datetime
    sender: str
    subject: str
    body: str
    verdict: Literal["accepts", "rejects", "question", "not_about_order", "unread"]
    confidence: float | None
    quote: str | None
    status: Literal["open", "accepted", "rejected", "ignored"]
    handled_at: datetime | None


class CustomerReplyHandleIn(BaseModel):
    action: Literal["accept", "reject", "ignore"]

# Order progress is a read projection of the existing workflow and resource records.
StageKey = Literal["po_review", "designing", "materials", "schedule", "production"]
StageState = Literal["pending", "active", "done", "waiting", "blocked", "failed", "not_required"]
BlockerCode = Literal[
    "sender_review", "fields_need_review", "material_shortage", "material_on_the_way", "material_arrival_unknown", "hold_expired",
    "reservation_incomplete", "stock_restored_plan_outdated", "no_plan_options", "plan_review_waiting",
    "replanning", "customer_answer_waiting", "customer_reply_needs_review", "reply_draft_unsent",
    "background_processing", "worker_timeout", "workflow_failed", "workflow_inconsistent",
    "design_review", "schedule_prerequisite",
    "design_reuse_review",
]
ActionCode = Literal[
    "release_intake", "treat_as_po", "review_fields", "open_plan_review", "approve_plan", "replan", "counter_offer",
    "decline", "ask_question", "customer_accepted", "customer_rejected", "handle_customer_reply",
    "mark_reply_sent", "send_reply", "retry", "cancel",
]


class StageOut(ApiModel):
    key: StageKey
    agent: Literal["order", "material", "planning", "plc"]
    state: StageState
    summary: str
    visits: int
    updated_at: datetime | None


class TaskOut(ApiModel):
    agent: str
    action: str
    label: str
    attempt: int
    max_attempts: int
    deadline: datetime | None
    overdue: bool


class BlockerOut(ApiModel):
    code: BlockerCode
    stage: StageKey
    message: str
    owner: Literal["person", "system"]
    evidence: dict[str, Any]


class ActionOut(ApiModel):
    code: ActionCode
    stage: StageKey
    label: str
    method: Literal["GET", "POST", "PATCH"]
    path: str
    link: str | None
    body: dict[str, Any] | None
    needs_reason: bool
    approval_id: uuid.UUID | None


class OrderProgress(ApiModel):
    current_stage: StageKey | None
    outcome: Literal["completed", "cancelled", "rejected", "declined", "failed", "not_po"] | None
    stages: list[StageOut]
    task: TaskOut | None
    blockers: list[BlockerOut]
    actions: list[ActionOut]
    history_available: bool
    consistent: bool
    data_as_of: datetime
    design_matches: list["DesignMatch"] = Field(default_factory=list)
    design_selection: "DesignMatch | None" = None


class DesignMatch(ApiModel):
    source_order_id: uuid.UUID
    source_order_number: str
    drawing_id: uuid.UUID
    revision: str
    file_name: str


class StageSummary(ApiModel):
    current_stage: StageKey | None
    state: StageState
    label: str
    blocker: str | None


OrderSummary.model_rebuild()
OrderDetail.model_rebuild()
TimelineEntry.model_rebuild()
