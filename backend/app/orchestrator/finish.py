"""The machines made the ordered quantity: take the planned material out of stock and complete the order."""

from datetime import UTC, datetime
from decimal import Decimal

from app.core.permissions import alert_users
from app.models import StockMovement

from .outbox import notify


async def take_planned_material(session, order) -> list[str]:
    """Issue what the plan still needs, as far as stock reaches. Returns the materials stock could not cover."""
    from app.agents.material.service import load_materials, material_statuses
    from app.api.materials import free_stock, save_movement

    if order.material_recorded_at is not None:
        return []
    needs = (await material_statuses(session, [order.id]))[order.id].needs
    not_covered = []
    # A fixed order, so two orders finishing at once cannot block each other.
    for need in sorted(needs, key=lambda need: need.material_id):
        if need.needed <= 0:
            continue
        await load_materials(session, [need.material_id], lock=True)
        quantity = min(need.needed, max(Decimal(0), await free_stock(session, need.material_id, order.id)))
        if quantity < need.needed:
            not_covered.append(need.material_code)
        if quantity:
            await save_movement(session, StockMovement(
                material_id=need.material_id, quantity=-quantity, movement_type="issue", order_id=order.id,
                reference=order.order_number, reason="Planned amount, taken when the machines finished",
            ), "material")
    order.material_recorded_at = datetime.now(UTC)
    return not_covered


async def finish_order(session, order, run):
    from .workflow import transition

    not_covered = await take_planned_material(session, order)
    order.completed_at = datetime.now(UTC)
    await transition(session, order, run, "COMPLETED")  # also frees the machine time and what is still held
    if not_covered:
        notify(session, await alert_users(session, "materials.manage"), "material_use",
               f"Check material used for {order.order_number}",
               f"Stock was lower than the plan for {', '.join(not_covered)}. Enter what was really used.",
               link="/materials?tab=used")
