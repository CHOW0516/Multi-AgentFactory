"""From the last machine count to a completed order: final check, material used, delivery.

An order completes when every line is checked and delivered and the store has recorded the material.
"""

from dataclasses import dataclass
from datetime import UTC, datetime
from decimal import Decimal

from sqlalchemy import func, select

from app.core.permissions import alert_users
from app.models import Delivery, DeliveryLine, FinalCheck, OrderLine

from .cleanup import release_machine_time
from .outbox import notify

ZERO = Decimal(0)


@dataclass
class LineTotals:
    line: OrderLine
    good: Decimal = ZERO
    rejected: Decimal = ZERO
    delivered: Decimal = ZERO


async def line_totals(session, order_id) -> dict:
    lines = await session.scalars(
        select(OrderLine).where(OrderLine.order_id == order_id).order_by(OrderLine.line_number)
    )
    totals = {line.id: LineTotals(line) for line in lines}
    checked = await session.execute(
        select(FinalCheck.order_line_id, func.sum(FinalCheck.good_quantity), func.sum(FinalCheck.rejected_quantity))
        .where(FinalCheck.order_id == order_id)
        .group_by(FinalCheck.order_line_id)
    )
    for line_id, good, rejected in checked:
        totals[line_id].good, totals[line_id].rejected = good, rejected
    delivered = await session.execute(
        select(DeliveryLine.order_line_id, func.sum(DeliveryLine.quantity))
        .join(Delivery, Delivery.id == DeliveryLine.delivery_id)
        .where(Delivery.order_id == order_id, Delivery.cancelled_at.is_(None))
        .group_by(DeliveryLine.order_line_id)
    )
    for line_id, quantity in delivered:
        totals[line_id].delivered = quantity
    return totals


async def material_unrecorded(session, order_id) -> bool:
    from app.agents.material.service import material_statuses

    needs = (await material_statuses(session, [order_id]))[order_id].needs
    return any(need.needed > 0 for need in needs)


async def complete(session, order, run, *, details=None):
    from .workflow import transition

    order.completed_at = datetime.now(UTC)
    await transition(session, order, run, "COMPLETED", details=details)


async def advance(session, order, run):
    """Move the order to the step its records support. Call after any check, delivery or material change."""
    from .workflow import transition, update

    await session.flush()
    totals = (await line_totals(session, order.id)).values()
    checked = all(row.good >= row.line.quantity for row in totals)
    delivered = all(row.delivered >= row.line.quantity for row in totals)
    update(run, fully_delivered=delivered)
    if run.state == "READY_TO_DELIVER" and not checked:
        await transition(session, order, run, "FINAL_CHECK")
    elif run.state == "FINAL_CHECK" and checked:
        await transition(session, order, run, "READY_TO_DELIVER")
        if not delivered:
            notify(session, await alert_users(session, "orders.deliver"), "ready_to_deliver",
                   f"{order.order_number} is ready to deliver", link=f"/orders/{order.id}")
    if run.state == "READY_TO_DELIVER" and delivered and not await material_unrecorded(session, order.id):
        await complete(session, order, run)


async def finish_production(session, order, run, now):
    """The machines reached the ordered quantity: free them and ask people for the last steps."""
    from .workflow import transition

    await release_machine_time(session, order.id, now)
    await transition(session, order, run, "FINAL_CHECK")
    await advance(session, order, run)
    if run.state == "FINAL_CHECK":
        notify(session, await alert_users(session, "orders.check"), "final_check",
               f"Final check needed for {order.order_number}", link=f"/orders/{order.id}")
    if await material_unrecorded(session, order.id):
        notify(session, await alert_users(session, "materials.manage"), "material_use",
               f"Record material used for {order.order_number}", link="/materials?tab=used")
