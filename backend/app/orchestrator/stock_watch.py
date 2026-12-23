"""A confirmed order loses material it already had, e.g. after a stock count or damage.

Three agents handle it, one step after the other through the order's workflow:
  material -> drafts the purchase, with the numbers behind it (create_purchase_requests)
  planning -> checks whether the booked plan survives the new arrival date (estimate_finish)
  orchestrator -> tells the people who decide what happened, what was done and what it means for the date

The order keeps its state and its machine time. A person still approves the purchase and any new date.
"""

from datetime import date

from sqlalchemy import func, select

from app.agents.material.service import material_status, material_statuses
from app.core.audit import write_audit
from app.core.db import session_scope
from app.core.permissions import alert_users
from app.models import Order, PurchaseRequest, WorkflowRun

from .outbox import notify

# Confirmed orders that have not started. While an order runs, its material leaves the shelf anyway.
WATCHED_STATES = ("CONFIRMED", "REPLY_DRAFTED", "CUSTOMER_REPLIED")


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


async def advance() -> None:
    from .workflow import find_run, lock_order, order_task, update

    async with session_scope() as session:
        order_ids = list(await session.scalars(
            select(Order.id).join(WorkflowRun, WorkflowRun.order_id == Order.id)
            .where(Order.status.in_(WATCHED_STATES), WorkflowRun.state.in_(WATCHED_STATES))))
        statuses = await material_statuses(session, order_ids)
    for order_id in order_ids:
        if not any(need.short > 0 for need in statuses[order_id].needs):
            continue
        async with session_scope() as session:
            order = await lock_order(session, order_id)
            run = await find_run(session, order_id)
            if order.status not in WATCHED_STATES or run.state not in WATCHED_STATES or (run.attempts or {}).get("task"):
                continue
            lost = await uncovered(session, order_id, (await material_status(session, order_id)).needs)
            if not lost:
                continue
            materials = ", ".join(
                f"{need.material_code} (needs {amount(need.needed)} {need.unit}, has {amount(need.needed - need.short)})"
                for need in lost)
            update(run, lost_material=materials)
            order_task(run, "material", "create_purchase_requests")


async def purchases_made(session, order, run) -> None:
    from .workflow import order_task

    ready = (await material_status(session, order.id)).material_ready_date
    if ready is None:
        await announce(session, order, run, None)
    else:
        order_task(run, "planning", "estimate_finish", material_ready_date=ready)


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
