"""Database projections shared by the approval pack and read-only chat tools."""


from sqlalchemy import select

from app.models import (
    Order,
    ScheduleSlot,
)
from app.schemas.api import ScheduleSlotOut


async def material_status(session, order_id):
    from app.agents.material.service import material_statuses
    return (await material_statuses(session, [order_id]))[order_id]


async def schedule_rows(session, *filters, limit=500):
    records = await session.execute(
        select(ScheduleSlot, Order.order_number)
        .join(Order)
        .where(*filters)
        .order_by(ScheduleSlot.start_at, ScheduleSlot.id)
        .limit(limit)
    )
    return [
        ScheduleSlotOut(
            id=slot.id,
            order_id=slot.order_id,
            order_number=number,
            machine_id=slot.machine_id,
            routing_step=slot.routing_step,
            quantity=slot.quantity,
            start_at=slot.start_at,
            end_at=slot.end_at,
            status=slot.status,
            is_overtime=slot.is_overtime,
        )
        for slot, number in records
    ]

async def material_statuses(session, order_ids, now=None):
    from app.agents.material.service import material_statuses as project_materials
    return await project_materials(session, order_ids, now)
