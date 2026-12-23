"""Ping's guide: for an order that waits on someone, say what is wrong, the exact fix, and where to click.

Built from the order progress blockers and the Confirm fields dry run. Fixed sentences only, no AI calls.
Each step names a page and a spot on it (a data-guide value in the desktop app) for the guide to point at."""

from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime, timedelta
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.order.extraction import BLOCKING_HINTS, LINE_FIELD, field_title
from app.agents.plc import telemetry
from app.agents.plc.modbus import PlcSettings
from app.core.db import get_session
from app.core.permissions import has
from app.core.security import current_user
from app.models import CLOSED_ORDER_STATES, Machine, MaintenanceEvent, Order, User
from app.models.factory import MachineTelemetryHealth
from app.orchestrator.no_plan import no_plan_cause

router = APIRouter(tags=["guide"])

# An order counts as stuck once it has waited this long without changing (agents get time to work first).
STUCK_AFTER = timedelta(minutes=3)
MAX_ORDERS = 200


@dataclass
class Step:
    path: str
    text: str
    target: str | None = None  # data-guide value on that page
    ping_prompt: str | None = None  # Ping can do this step: the question to ask it


@dataclass
class Guide:
    order_id: str
    order_number: str
    code: str
    title: str
    fix: str
    capability: str
    owner: str = "person"  # "system" when the app itself needs attention, not a business decision
    steps: list[Step] = field(default_factory=list)
    glow: list[str] = field(default_factory=list)  # spots that show the problem on the order page
    custom_link: str | None = None

    @property
    def link(self) -> str:
        return self.custom_link or f"/orders/{self.order_id}?guide=1"

    def out(self) -> dict:
        data = asdict(self)
        data.pop("custom_link", None)
        return data | {"link": self.link}


# Blocker code -> (title, fix, who can fix it, stage, spot to point at)
FIXES = {
    "sender_review": (
        "PO from a new sender",
        "Check who sent this PO. If it is a real customer, press “Sender checked, read this PO”. If not, cancel the order.",
        "orders.review", "po_review", "action:release_intake",
    ),
    "design_reuse_review": (
        "Review a matching design",
        "Reply “reuse drawing” in this PO chat to review the drawing and DFM. Tap Apply to continue to Materials, or open Previous DFM to start a new design.",
        "orders.review", "designing", "dfm-choice",
    ),
    "design_review": (
        "DFM is waiting for you",
        "{message} Then press Continue to Materials.",
        "orders.review", "designing", "design-complete",
    ),
    "plan_review_waiting": (
        "A plan is waiting for your decision",
        "Open the plan and approve the recommended option, or ask Ping to approve it for you.",
        "approvals.decide", "schedule", "action:open_plan_review",
    ),
    "no_plan_options": (
        "No plan could be made",
        "{message}",  # the exact cause and fix, from orchestrator/no_plan.py
        "approvals.decide", "schedule", "action:replan",
    ),
    "schedule_prerequisite": (
        "Schedule is blocked",
        "{message} Fix that, then press Re-plan.",
        "approvals.decide", "schedule", "action:replan",
    ),
    "stock_restored_plan_outdated": (
        "Plan is out of date",
        "Stock came back after this plan was made. Press Re-plan to use it.",
        "approvals.decide", "schedule", "action:replan",
    ),
    "material_shortage": (
        "Material is short",
        "{message} A draft purchase request was made. Order it from your supplier, then record the arrival under Materials.",
        "materials.view", None, None,
    ),
    "customer_reply_needs_review": (
        "Customer replied",
        "Read the customer's reply and press Review customer reply.",
        "orders.review", "schedule", "action:handle_customer_reply",
    ),
    "reply_draft_unsent": (
        "Reply to customer not sent",
        "Review the recipient and customer reply. Approve and send by Gmail after checking the promised date.",
        "orders.review", "schedule", "action:send_reply",
    ),
    "workflow_failed": (
        "A step failed",
        "{message} Press Retry the failed step. If it fails again, ask Ping why.",
        "orders.manage", None, "action:retry",
    ),
    "worker_timeout": (
        "An agent is not answering",
        "{message} The agents or Docker have probably stopped. Start them again (docker compose up -d) or ask your admin.",
        "settings.manage", None, None,
    ),
    "workflow_inconsistent": (
        "Order records are out of step",
        "The order and its background workflow disagree. Ask Ping “why is this order stuck” or ask your admin.",
        "settings.manage", None, None,
    ),
}
SYSTEM_CODES = {"worker_timeout", "workflow_inconsistent"}
# Checked first: the earliest step in the order's journey is what blocks it.
CODE_ORDER = [
    "sender_review", "fields_need_review", "design_reuse_review", "design_review", "material_shortage",
    "no_plan_options", "schedule_prerequisite", "stock_restored_plan_outdated", "plan_review_waiting",
    "customer_reply_needs_review", "reply_draft_unsent", "workflow_failed", "worker_timeout", "workflow_inconsistent",
]


def order_page(order: Order, stage: str | None) -> str:
    return f"/orders/{order.id}" + (f"?stage={stage}" if stage else "")


async def field_check_guide(session: AsyncSession, order: Order) -> Guide:
    from app.api.order_diagnosis import OPTIONAL_FIELDS, confirm_blocking_entries
    from app.api.orders import field_rows

    rows = await field_rows(session, order.id)
    values = {row.field_name: row.corrected_value if row.corrected_value is not None else row.value for row in rows}
    path = order_page(order, "po_review")
    steps, glow = [], []
    for entry in await confirm_blocking_entries(order.id):
        name, _, reason = entry.partition(": ")
        glow.append(f"field:{name}")
        match = LINE_FIELD.fullmatch(name)
        if match and match[2] == "part_number" and (
            reason == "Part could not be uniquely matched" or "exists under another customer" in reason
        ):
            part = values.get(name) or "on this line"
            steps.append(Step(
                path, f"Check the customer and revision for {part}. If this customer needs a new part, "
                      "press “Ask Ping to do it”. Check the customer code and any copied steps before pressing Apply.",
                f"field:{name}", f"Add the missing part for {order.order_number}",
            ))
        elif name == "customer_name" and reason == "Customer could not be matched":
            steps.append(Step(
                path, f"Customer “{values.get(name) or ''}” is not in the system. If it is a new customer, press "
                      "“Add as new customer”. If not, type the customer's code or exact name.", f"field:{name}",
            ))
        else:
            hint = BLOCKING_HINTS.get(reason)
            steps.append(Step(path, f"{field_title(name)}: {reason}" + (f". Fix: {hint}." if hint else "."), f"field:{name}"))
    blocked = bool(steps)
    if blocked:
        title = "PO can't be confirmed yet"
        fix = " ".join(step.text for step in steps[:2]) + " Then press Confirm fields."
    else:
        title = "PO fields need a check"
        flagged = [row.field_name for row in rows if row.needs_check and row.field_name not in OPTIONAL_FIELDS]
        glow = [f"field:{name}" for name in flagged]
        fix = "Compare the highlighted fields with the PO, correct any that are wrong, then press Confirm fields."
        if flagged:
            steps.append(Step(path, "Compare the highlighted fields with the PO and correct any that are wrong.",
                              f"field:{flagged[0]}"))
    if blocked:  # something must be fixed first: asking Ping to confirm now would fail
        steps.append(Step(path, "When the steps above are done, press Confirm fields.", "field-check-confirm"))
    else:
        steps.append(Step(path, "Press Confirm fields.", "field-check-confirm", f"Confirm the fields of {order.order_number}"))
    glow.append("field-check-confirm")
    return Guide(str(order.id), order.order_number, "fields_need_review", title, fix, "orders.review",
                 steps=steps, glow=glow)


async def order_guide(session: AsyncSession, order: Order, progress) -> Guide | None:
    """The one thing blocking this order, or None when it waits on nobody (or only on the customer)."""
    if order.status in CLOSED_ORDER_STATES:
        return None
    blockers = {blocker.code: blocker for blocker in reversed(progress.blockers)}
    code = next((code for code in CODE_ORDER if code in blockers), None)
    if code is None:
        return None
    if code == "fields_need_review":
        return await field_check_guide(session, order)
    title, fix, capability, stage, target = FIXES[code]
    blocker = blockers[code]
    if code == "reply_draft_unsent" and any(action.code == "mark_reply_sent" for action in progress.actions):
        fix = "Review the customer reply. Send it yourself, then mark it sent."
        target = "action:mark_reply_sent"
    if code == "workflow_failed" and not blocker.evidence.get("can_retry"):
        # No failed step was recorded, so there is nothing to run again and no Retry button.
        fix = ("{message} This step cannot be run again. Press Cancel order, then ask the customer "
               "to send the PO again (or ask your admin to look at it).")
        target = "action:cancel"
    if code == "design_review" and blocker.evidence.get("revision_mismatch"):
        target = "design-revision"
    if code == "material_shortage":
        message = " ".join(item.message for item in progress.blockers if item.code == "material_shortage")
    else:
        message = blocker.message
    cause = await no_plan_cause(session, order) if code == "no_plan_options" else None
    if cause:
        message = f"{cause.reason} {cause.fix}"
    fix = fix.format(message=message.rstrip(".") + ".")
    stage = stage or blocker.stage
    path = "/materials" if code == "material_shortage" else order_page(order, stage)
    ping = f"Approve the recommended plan for {order.order_number}" if code == "plan_review_waiting" else None
    if code == "workflow_inconsistent":
        ping = f"Why is {order.order_number} stuck?"
    steps = [Step(path, fix, target, ping)]
    if cause:
        if not cause.replan_helps:  # something must be fixed first: Re-plan would only fail again
            target = cause.target
        steps = [Step(cause.path or path, fix, target, cause.ping_prompt)]
    return Guide(
        str(order.id), order.order_number, code, title, fix, capability,
        owner="system" if code in SYSTEM_CODES else "person", steps=steps, glow=[target] if target else [],
    )


async def guides_for(session: AsyncSession, orders: list[Order]) -> list[Guide]:
    from app.orchestrator.progress import order_progress

    if not orders:
        return []
    progress = await order_progress(session, orders)
    guides = []
    for order in orders:
        guide = await order_guide(session, order, progress[order.id])
        if guide:
            guides.append(guide)
    return guides


async def open_orders(session: AsyncSession, *, waited_since=None) -> list[Order]:
    query = select(Order).where(Order.status.not_in(CLOSED_ORDER_STATES))
    if waited_since is not None:
        query = query.where(Order.updated_at <= waited_since)
    return list(await session.scalars(query.order_by(Order.updated_at).limit(MAX_ORDERS)))


def can_fix(user: User, guide: Guide) -> bool:
    return has(user, "orders.view") and has(user, guide.capability)


def _machine_plc_guide(machine: Machine, state: str, last_error: str | None, *, is_admin: bool) -> Guide | None:
    if state not in ("disconnected", "stale"):
        return None
    if state == "disconnected":
        title = "PLC connection lost"
        fix = (
            f"{machine.code} lost its PLC connection (the displayed status is the last known value, "
            "not a machine breakdown)."
        )
        if last_error:
            fix += f" Last error: {last_error}."
    else:
        title = "PLC telemetry is stale"
        fix = (
            f"{machine.code} PLC heartbeat stopped advancing; the displayed status may be out of date "
            "(not a machine breakdown)."
        )
    steps = [
        Step(
            f"/?machine={machine.code}",
            fix,
            f"machine:{machine.code}",
            f"Check PLC status for {machine.code}",
        )
    ]
    if is_admin:
        steps.append(
            Step(
                "/settings?tab=plc",
                "Open Settings -> PLC and press Test connection (Probe) to check OpenPLC.",
                "plc-probe",
            )
        )
    return Guide(
        str(machine.id),
        machine.code,
        f"plc_{state}",
        title,
        fix,
        "floor.view",
        owner="system",
        steps=steps,
        glow=[f"machine:{machine.code}"],
        custom_link=f"/?machine={machine.code}&guide=1",
    )


async def plc_guides(session: AsyncSession, user: User, now: datetime | None = None) -> list[Guide]:
    if not has(user, "floor.view"):
        return []
    now = now or datetime.now(UTC)
    machines = list(await session.scalars(select(Machine).where(Machine.data_source == "plc").order_by(Machine.code)))
    if not machines:
        return []
    health_map = {
        row.machine_id: row
        for row in await session.scalars(
            select(MachineTelemetryHealth).where(MachineTelemetryHealth.machine_id.in_([m.id for m in machines]))
        )
    }
    stale_seconds = PlcSettings().heartbeat_seconds
    is_admin = has(user, "settings.manage")
    guides: list[Guide] = []
    for machine in machines:
        health = health_map.get(machine.id)
        state = telemetry(health, machine.data_source, now, stale_seconds)["state"]
        guide = _machine_plc_guide(machine, state, health.last_error if health else None, is_admin=is_admin)
        if guide:
            guides.append(guide)
    return guides


@router.get("/guide/problems")
async def problems(session: AsyncSession = Depends(get_session), user: User = Depends(current_user)):
    """Orders and PLC feeds needing attention, for Ping's badge and its "Needs you" list."""
    out: list[dict] = []
    if has(user, "orders.view"):
        waited_since = datetime.now(UTC) - STUCK_AFTER
        guides = await guides_for(session, await open_orders(session, waited_since=waited_since))
        out.extend(guide.out() for guide in guides if can_fix(user, guide))
    if has(user, "floor.view"):
        out.extend(guide.out() for guide in await plc_guides(session, user))
    return out


@router.get("/machines/{machine_ref}/guide")
async def guide_for_machine(
    machine_ref: str, session: AsyncSession = Depends(get_session), user: User = Depends(current_user)
):
    """Guide for a machine with a stale/disconnected PLC feed or active breakdown. Null when healthy."""
    if not has(user, "floor.view"):
        raise HTTPException(403, "Your department cannot view the factory floor")
    machine = None
    try:
        machine = await session.get(Machine, UUID(machine_ref))
    except ValueError:
        machine = await session.scalar(select(Machine).where(func.upper(Machine.code) == machine_ref.strip().upper()))
    if machine is None:
        raise HTTPException(404, "Machine not found")
    now = datetime.now(UTC)
    if machine.data_source == "plc":
        health = await session.get(MachineTelemetryHealth, machine.id)
        state = telemetry(health, machine.data_source, now, PlcSettings().heartbeat_seconds)["state"]
        guide = _machine_plc_guide(
            machine, state, health.last_error if health else None, is_admin=has(user, "settings.manage")
        )
        if guide:
            return guide.out()
    if machine.status in ("down", "maintenance"):
        breakdown = await session.scalar(
            select(MaintenanceEvent)
            .where(
                MaintenanceEvent.machine_id == machine.id,
                MaintenanceEvent.maintenance_type == "breakdown",
                MaintenanceEvent.end_at.is_(None),
            )
            .order_by(MaintenanceEvent.start_at.desc())
            .limit(1)
        )
        reason = breakdown.note if breakdown and breakdown.note else f"{machine.code} is {machine.status}"
        fix = f"{reason}. Inspect the machine drawer and check replan approvals if jobs are impacted."
        return Guide(
            str(machine.id),
            machine.code,
            "machine_down",
            f"{machine.code} is {machine.status}",
            fix,
            "floor.view",
            owner="person",
            steps=[
                Step(
                    f"/?machine={machine.code}",
                    fix,
                    f"machine:{machine.code}",
                    f"Check PLC status for {machine.code}",
                )
            ],
            glow=[f"machine:{machine.code}"],
            custom_link=f"/?machine={machine.code}&guide=1",
        ).out()
    return None


@router.get("/orders/{order_id}/guide")
async def guide_for_order(order_id: UUID, session: AsyncSession = Depends(get_session), user: User = Depends(current_user)):
    """What blocks this order right now, the fix, and the spots to point at. Null when nothing does."""
    if not has(user, "orders.view"):
        raise HTTPException(403, "Your department cannot see orders")
    order = await session.get(Order, order_id)
    if order is None:
        raise HTTPException(404, "Order not found")
    guides = await guides_for(session, [order])
    return guides[0].out() if guides else None
