"""Watch the material of orders that have a plan but have not started.

Before approval, a plan made for material on its way is made again when the arrival date changes.
After approval, late material leads to a new plan for a manager to approve; the old booking stays until then.

A confirmed order loses material it already had, e.g. after a stock count or damage.

Three agents handle it, one step after the other through the order's workflow:
  material -> drafts the purchase, with the numbers behind it (create_purchase_requests)
  planning -> checks whether the booked plan survives the new arrival date (estimate_finish)
  orchestrator -> tells the people who decide what happened, what was done and what it means for the date

That order keeps its state and its machine time. A person still approves the purchase and any new date.
"""

from datetime import UTC, date, datetime, time
from zoneinfo import ZoneInfo

from sqlalchemy import func, select

from app.agents.material.service import (
    APPROVED_STATES,
    hold_arrived,
    material_status,
    material_statuses,
    not_ordered,
    start_after,
)
from app.core.audit import write_audit
from app.core.config import settings
from app.core.db import session_scope
from app.core.permissions import alert_users
from app.models import Order, PurchaseRequest, ScheduleSlot, WorkflowRun

from .outbox import notify, notify_once

# While an order runs, its material leaves the shelf anyway.
WATCHED_STATES = (*APPROVED_STATES, "WAITING_APPROVAL")


def amount(quantity) -> str:
    return f"{quantity.normalize():f}"


async def uncovered(session, order_id, needs) -> list:
    """Short materials nobody has dealt with. A cancelled purchase counts: a person decided against it."""
    dealt_with = dict((await session.execute(
        select(PurchaseRequest.material_id, func.sum(PurchaseRequest.quantity))
        .where(PurchaseRequest.order_id == order_id, PurchaseRequest.status.in_(("draft", "sent", "cancelled")))
        .group_by(PurchaseRequest.material_id)
    )).all())
    return [need for need in needs if need.short > dealt_with.get(need.material_id, 0)]


def needs_care(needs) -> bool:
    return any(need.short > 0 or need.held < need.needed for need in needs)


async def new_plan(session, order, run, reason: str) -> None:
    """Plan again for a manager to approve. Machine time that is already booked stays until then."""
    from .workflow import release, update

    update(run, changes=[reason], auto_replans=0)
    await release(session, order, run, "replan")


async def follow_arrival_date(session, order, run, status) -> None:
    planned = (run.attempts or {}).get("material_incoming")
    ready = status.material_ready_date
    short = any(need.short > 0 for need in status.needs)
    if ready is None:
        return
    if planned is None:
        if short:  # the stock went away after the plan was made: order it and plan for its arrival
            await new_plan(session, order, run, "Material for this order is short now, so the plan must wait for it.")
        return
    # Until the purchase is sent the date is only a guess that moves every day, and Approve is closed anyway.
    if not_ordered(status.needs) or ready.isoformat() == planned:
        return
    await new_plan(session, order, run, (
        f"The material is now expected on {ready:%d %b %Y}. The last plan used {date.fromisoformat(planned):%d %b %Y}."
        if short else "The material has arrived, so this plan can start earlier."))


async def check_delivery(session, order, run, status) -> None:
    """A booked order waits for a delivery: is it late for the booked start, or was it cancelled?"""
    missing = not_ordered(status.needs)
    if missing:
        cancelled = await session.scalar(select(func.count()).select_from(PurchaseRequest).where(
            PurchaseRequest.order_id == order.id, PurchaseRequest.status == "cancelled",
            PurchaseRequest.material_id.in_([need.material_id for need in missing])))
        if cancelled:
            materials = ", ".join(f"{need.material_code} ({amount(need.short)} {need.unit})" for need in missing)
            await notify_once(
                session, [*await alert_users(session, "materials.manage"), *await alert_users(session, "approvals.decide")],
                "material_lost", f"{order.order_number} has no purchase for its material",
                f"The purchase was cancelled, but this order still needs {materials}. Order it again or change the plan.",
                f"/orders/{order.id}?stage=materials", severity="warning", actionable=True,
                dedupe_key=f"purchase_cancelled:{order.id}:{cancelled}",
            )
        return
    if status.material_ready_date is None:
        return
    zone = ZoneInfo(settings.app_timezone)
    start = await session.scalar(select(func.min(ScheduleSlot.start_at)).where(
        ScheduleSlot.order_id == order.id, ScheduleSlot.status == "locked"))
    can_start = datetime.combine(start_after(status.material_ready_date, status.needs), time.min, zone).astimezone(UTC)
    if start is not None and start < can_start:
        await new_plan(session, order, run, (
            f"The material is now expected on {status.material_ready_date:%d %b %Y}, "
            f"after the booked start on {start.astimezone(zone):%d %b %Y}."))


async def advance() -> None:
    from .workflow import find_run, lock_order, order_task, update

    async with session_scope() as session:
        order_ids = list(await session.scalars(
            select(Order.id).join(WorkflowRun, WorkflowRun.order_id == Order.id)
            .where(Order.status.in_(WATCHED_STATES), WorkflowRun.state.in_(WATCHED_STATES))))
        statuses = await material_statuses(session, order_ids)
        planned_for_arrival = set(await session.scalars(select(WorkflowRun.order_id).where(
            WorkflowRun.order_id.in_(order_ids), WorkflowRun.state == "WAITING_APPROVAL",
            WorkflowRun.attempts["material_incoming"].as_string().is_not(None))))
    for order_id in order_ids:
        if not needs_care(statuses[order_id].needs) and order_id not in planned_for_arrival:
            continue
        async with session_scope() as session:
            order = await lock_order(session, order_id)
            run = await find_run(session, order_id)
            if order.status not in WATCHED_STATES or run.state not in WATCHED_STATES or (run.attempts or {}).get("task"):
                continue
            status = await material_status(session, order_id)
            if run.state == "WAITING_APPROVAL":
                await follow_arrival_date(session, order, run, status)
                continue
            if any(need.held < need.needed - need.short for need in status.needs):
                await hold_arrived(session, order_id)
                status = await material_status(session, order_id)
            if not any(need.short > 0 for need in status.needs):
                update(run, material_incoming=None)
                continue
            lost = await uncovered(session, order_id, status.needs)
            if not lost:
                await check_delivery(session, order, run, status)
                continue
            materials = ", ".join(
                f"{need.material_code} (needs {amount(need.needed)} {need.unit}, has {amount(need.needed - need.short)})"
                for need in lost)
            update(run, lost_material=materials)
            order_task(run, "material", "create_purchase_requests")


async def purchases_made(session, order, run) -> None:
    from .workflow import order_task

    status = await material_status(session, order.id)
    if status.material_ready_date is None:
        await announce(session, order, run, None)
    else:
        order_task(run, "planning", "estimate_finish",
                   material_ready_date=start_after(status.material_ready_date, status.needs))


async def announce(session, order, run, finish: date | None) -> None:
    from .workflow import update

    materials = run.attempts["lost_material"]
    update(run, lost_material=None)
    target = order.promised_date or order.due_date
    if finish is None:
        verdict = "The new finish date is not known yet."
    elif target and finish > target:
        verdict = f"Planning expects it to finish on {finish:%d %b %Y}, later than the agreed {target:%d %b %Y}."
    else:
        verdict = f"Planning expects it to finish on {finish:%d %b %Y}, still on time."
    late = bool(finish is None or target and finish > target)
    await write_audit(session, "orchestrator", "material_lost", "order", order.id, after={
        "materials": materials, "expected_finish": finish.isoformat() if finish else None, "late": late})
    users = [*await alert_users(session, "materials.manage"), *await alert_users(session, "approvals.decide")]
    notify(
        session, users, "material_lost", f"{order.order_number} lost material it needs",
        f"Short: {materials}. Ping drafted the purchase for approval. {verdict}",
        f"/orders/{order.id}?stage=materials", severity="warning" if late else "info",
    )
