from datetime import date, datetime
from decimal import Decimal
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

from app.schemas.api import MachineStatus

ActionKind = Literal[
    "schedule",
    "machine_status",
    "breakdown",
    "stock_count",
    "send_email",
    "confirm_fields",
    "reuse_design",
    "approve_plan",
    "add_part",
    "calibrate_routing",
    "send_reply",
    "replan",
]


class ActionInput(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, allow_inf_nan=False)
    revise: bool = False


class ScheduleInput(ActionInput):
    order_number: str | None = Field(default=None, min_length=1, max_length=80)
    not_before: date | None = None
    finish_by: date | None = None
    avoid_machine: str | None = Field(default=None, min_length=1, max_length=80)
    use_machine: str | None = Field(default=None, min_length=1, max_length=80)
    regular_only: bool = False
    prefer_earliest: bool = False


class MachineInput(ActionInput):
    machine_code: str = Field(min_length=1, max_length=80)


class MachineChange(MachineInput):
    status: MachineStatus


class BreakdownInput(MachineInput):
    expected_hours: float | None = Field(default=None, gt=0, lt=100000)
    note: str | None = Field(default=None, max_length=300)


class StockCountInput(ActionInput):
    material_code: str = Field(min_length=1, max_length=80)
    quantity: Decimal = Field(ge=0, lt=100000000000, decimal_places=3)
    note: str | None = Field(default=None, max_length=300)


class SendEmailInput(ActionInput):
    outbound_id: UUID


class ConfirmFieldsInput(ActionInput):
    order_number: str | None = Field(default=None, min_length=1, max_length=80)


class ReuseDesignInput(ConfirmFieldsInput):
    source_order_number: str | None = Field(default=None, min_length=1, max_length=80)


class ApprovePlanInput(ActionInput):
    order_number: str | None = Field(default=None, min_length=1, max_length=80)
    # Leave empty for the recommended option.
    option_type: Literal["as_requested", "delay", "split", "overtime", "move_other_order", "cheaper_energy"] | None = None


class AddPartInput(ActionInput):
    order_number: str | None = Field(default=None, min_length=1, max_length=80)
    # PO line number (1 = first line). Leave empty for the first line whose part is missing.
    line: int | None = Field(default=None, ge=1, le=500)
    # Existing part to copy routing and materials from. Leave empty to use the most similar part.
    copy_from: str | None = Field(default=None, min_length=1, max_length=60)
    copy_from_revision: str | None = Field(default=None, min_length=1, max_length=10)


class CalibrateRoutingInput(ActionInput):
    part_number: str = Field(min_length=1, max_length=80)
    machine_code: str = Field(min_length=1, max_length=80)
    cycle_seconds_per_part: Decimal | None = Field(default=None, gt=0, lt=100000)
    setup_minutes: int | None = Field(default=None, ge=0, le=10000)
    note: str | None = Field(default=None, max_length=300)


class SendReplyInput(ActionInput):
    order_number: str | None = Field(default=None, min_length=1, max_length=80)


class ReplanInput(ActionInput):
    order_number: str | None = Field(default=None, min_length=1, max_length=80)


ACTION_INPUTS = {
    "send_email": SendEmailInput,
    "schedule": ScheduleInput,
    "machine_status": MachineChange,
    "breakdown": BreakdownInput,
    "stock_count": StockCountInput,
    "confirm_fields": ConfirmFieldsInput,
    "reuse_design": ReuseDesignInput,
    "approve_plan": ApprovePlanInput,
    "add_part": AddPartInput,
    "calibrate_routing": CalibrateRoutingInput,
    "send_reply": SendReplyInput,
    "replan": ReplanInput,
}


class ScheduleConflict(BaseModel):
    proposal_id: UUID
    order: str
    machine: str
    start: datetime
    end: datetime


class ProposalOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    requester_id: UUID
    decided_by: UUID | None
    decided_at: datetime | None
    created_at: datetime
    kind: ActionKind
    status: Literal["pending", "applied", "rejected", "stale", "superseded"]
    target_label: str
    change: dict
    result: dict | None
    bundle_id: UUID | None = None
    source: Literal["chat", "proactive", "order_page"] = "chat"
    conflicts: list[ScheduleConflict] = Field(default_factory=list)


class ProposalDecision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    decision: Literal["approve", "reject"]


class BundleDecision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    decision: Literal["approve", "reject"]
    proposal_ids: list[UUID] | None = None
