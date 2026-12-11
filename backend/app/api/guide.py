"""Ping's guide: for an order that waits on someone, say what is wrong, the exact fix, and where to click.

Built from the order progress blockers and the Confirm fields dry run. Fixed sentences only, no AI calls.
Each step names a page and a spot on it (a data-guide value in the desktop app) for the guide to point at."""

from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime, timedelta
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.order.extraction import BLOCKING_HINTS, LINE_FIELD, field_title
from app.core.db import get_session
from app.core.permissions import has
from app.core.security import current_user
from app.models import CLOSED_ORDER_STATES, Order, User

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

    @property
    def link(self) -> str:
        return f"/orders/{self.order_id}?guide=1"

    def out(self) -> dict:
        return asdict(self) | {"link": self.link}


# Blocker code -> (title, fix, who can fix it, stage, spot to point at)
FIXES = {
    "sender_review": (
        "PO from a new sender",
        "Check who sent this PO. If it is a real customer, press “Sender checked, read this PO”. If not, cancel the order.",
        "orders.review", "po_review", "action:release_intake",
    ),
    "dfm_choice_required": (
        "Choose if DFM is needed",
        "Pick Yes only when a part is new and has no machine steps yet. Otherwise pick No and the order goes to planning.",
        "orders.review", "po_review", "dfm-choice",
    ),
    "design_review": (
        "DFM is waiting for you",
        "{message} Then press Complete DFM.",
        "orders.review", "designing", "design-complete",
    ),
    "plan_review_waiting": (
        "A plan is waiting for your decision",
        "Open the plan and approve the recommended option, or ask Ping to approve it for you.",
        "approvals.decide", "schedule", "action:open_plan_review",
    ),
    "no_plan_options": (
        "No plan could be made",
        "The planner could not build a schedule. Often a part has no machine steps. Ask Ping why, then press Re-plan.",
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
        "Press Send reply by Gmail to email it to the customer. If you already sent it another way, "
        "press I sent it myself (Mark reply sent).",
        "orders.review", "schedule", "action:send_reply",
    ),
    "workflow_failed": (
        "A step failed",
        "{message} Press Retry. If it fails again, ask Ping why.",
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
    "sender_review", "fields_need_review", "dfm_choice_required", "design_review", "material_shortage",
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
        if match and match[2] == "part_number" and reason == "Part could not be uniquely matched":
            part = values.get(name) or "on this line"
            steps.append(Step(
                path, f"Part {part} is not in the system yet. Press “Ask Ping to do it”: Ping prepares a card that "
                      "adds the part, copying the machine steps from a similar part. Check it and tap Apply.",
                f"field:{name}", f"Add the missing part for {order.order_number}",
            ))
        elif name == "customer_name" and reason == "Customer could not be matched":
            steps.append(Step(
                path, f"Customer “{values.get(name) or ''}” is not in the system. Type the customer's code or exact "
                      "name as it is in Master data.", f"field:{name}",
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
    if code == "material_shortage":
        message = " ".join(item.message for item in progress.blockers if item.code == "material_shortage")
    else:
        message = blocker.message
    fix = fix.format(message=message.rstrip("."))
    stage = stage or blocker.stage
    path = "/materials" if code == "material_shortage" else order_page(order, stage)
    ping = f"Approve the recommended plan for {order.order_number}" if code == "plan_review_waiting" else None
    if code in ("no_plan_options", "workflow_inconsistent"):
        ping = f"Why is {order.order_number} stuck?"
    steps = [Step(path, fix, target, ping)]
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


@router.get("/guide/problems")
async def problems(session: AsyncSession = Depends(get_session), user: User = Depends(current_user)):
    """Orders stuck on something this user can fix, for Ping's badge and its "Needs you" list."""
    if not has(user, "orders.view"):
        return []
    waited_since = datetime.now(UTC) - STUCK_AFTER
    guides = await guides_for(session, await open_orders(session, waited_since=waited_since))
    return [guide.out() for guide in guides if can_fix(user, guide)]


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
