"""Database projections shared by the approval pack and read-only chat tools."""

from datetime import UTC, datetime
from decimal import Decimal

from sqlalchemy import func, or_, select

from app.models import (
    AgentMessage,
    BomLine,
    Material,
    Order,
    OrderLine,
    ScheduleSlot,
    StockHold,
    StockMovement,
)
from app.schemas.api import MaterialNeed, MaterialStatusOut, ScheduleSlotOut


async def material_status(session, order_id):
    result = await session.scalar(
        select(AgentMessage)
        .where(
            AgentMessage.order_id == order_id,
            AgentMessage.action == "check_and_hold",
            AgentMessage.message_type == "result",
            AgentMessage.status.in_(("ok", "partial")),
        )
        .order_by(AgentMessage.sent_at.desc())
        .limit(1)
    )
    data = result.payload if result else {}
    shortages = {str(item["material_id"]): item for item in data.get("shortages", [])}
    needs = func.sum(OrderLine.quantity * BomLine.quantity_per_part * (1 + BomLine.scrap_rate))
    materials = (
        await session.execute(
            select(Material, needs)
            .join(BomLine, BomLine.material_id == Material.id)
            .join(OrderLine, OrderLine.part_id == BomLine.part_id)
            .where(OrderLine.order_id == order_id)
            .group_by(Material.id)
            .order_by(Material.code)
        )
    ).all()
    now = datetime.now(UTC)
    rows = []
    for material, needed in materials:
        stock = await session.scalar(
            select(func.coalesce(func.sum(StockMovement.quantity), 0)).where(
                StockMovement.material_id == material.id
            )
        )
        holds = await session.scalars(
            select(StockHold).where(
                StockHold.material_id == material.id,
                or_(StockHold.hold_type == "firm", StockHold.expires_at > now),
            )
        )
        own = other = Decimal(0)
        for hold in holds:
            if hold.order_id == order_id:
                own += hold.quantity
            else:
                other += hold.quantity
        available = max(stock - other, Decimal(0))
        rows.append(
            MaterialNeed(
                material_id=material.id,
                material_code=material.code,
                material_name=material.name,
                unit=material.unit,
                needed=needed,
                available=available,
                held=own,
                short=max(needed - available, Decimal(0)),
                arrives=shortages.get(str(material.id), {}).get("arrives"),
                last_counted_at=material.last_counted_at,
            )
        )
    return MaterialStatusOut(
        material_ready_date=data.get("material_ready_date"),
        hold_expires_at=data.get("hold_expires_at"),
        needs=rows,
        data_warnings=data.get("data_warnings", []),
    )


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
    """Fresh page-sized inventory projection: a fixed number of queries, including competing holds."""
    from collections import defaultdict
    from datetime import timedelta
    from decimal import ROUND_CEILING
    from zoneinfo import ZoneInfo

    from app.agents.material.service import active_holds, stock_warnings
    from app.api.settings import effective_settings
    from app.core.config import settings
    from app.models import SupplierItem

    now = now or datetime.now(UTC)
    if not order_ids:
        return {}
    today = now.astimezone(ZoneInfo(settings.app_timezone)).date()
    required = defaultdict(dict)
    rows = await session.execute(
        select(OrderLine.order_id, BomLine.material_id,
               func.sum(OrderLine.quantity * BomLine.quantity_per_part * (1 + BomLine.scrap_rate)))
        .join(BomLine, BomLine.part_id == OrderLine.part_id)
        .where(OrderLine.order_id.in_(order_ids)).group_by(OrderLine.order_id, BomLine.material_id)
    )
    for order_id, material_id, quantity in rows:
        if quantity > 0:
            required[order_id][material_id] = quantity.quantize(Decimal('0.001'), rounding=ROUND_CEILING)
    ids = {key for needs in required.values() for key in needs}
    materials = list(await session.scalars(select(Material).where(Material.id.in_(ids)).order_by(Material.code)))
    stock = dict((await session.execute(select(StockMovement.material_id, func.sum(StockMovement.quantity))
                 .where(StockMovement.material_id.in_(ids)).group_by(StockMovement.material_id))).all())
    holds = list(await session.scalars(select(StockHold).where(StockHold.material_id.in_(ids), active_holds(now))))
    suppliers = {}
    for supplier in await session.scalars(select(SupplierItem).where(SupplierItem.material_id.in_(ids),
            SupplierItem.lead_time_days >= 0).order_by(SupplierItem.lead_time_days, SupplierItem.supplier_id)):
        suppliers.setdefault(supplier.material_id, supplier)
    config = await effective_settings(session)
    total, own, expires = defaultdict(Decimal), defaultdict(Decimal), defaultdict(list)
    for hold in holds:
        total[hold.material_id] += hold.quantity
        own[hold.order_id, hold.material_id] += hold.quantity
        if hold.hold_type != 'firm' and hold.expires_at:
            expires[hold.order_id].append(hold.expires_at)
    result = {}
    for order_id in order_ids:
        needs, warnings = [], []
        for material in materials:
            needed = required[order_id].get(material.id)
            if needed is None:
                continue
            available = max(stock.get(material.id, Decimal(0)) - total[material.id]
                            + own[order_id, material.id], Decimal(0))
            short = max(needed - available, Decimal(0))
            supplier = suppliers.get(material.id)
            warnings.extend(stock_warnings(material, stock.get(material.id, Decimal(0)), now,
                                           config['stock_count_warning_days']))
            if short and supplier is None:
                warnings.append(f'{material.code}: there is no supplier lead time for this shortage.')
            needs.append(MaterialNeed(material_id=material.id, material_code=material.code,
                material_name=material.name, unit=material.unit, needed=needed, available=available,
                held=own[order_id, material.id], short=short,
                arrives=today + timedelta(days=supplier.lead_time_days) if short and supplier else None,
                last_counted_at=material.last_counted_at))
        arrivals = [need.arrives for need in needs if need.short > 0]
        ready = None if any(day is None for day in arrivals) else max(arrivals, default=today)
        result[order_id] = MaterialStatusOut(material_ready_date=ready,
            hold_expires_at=min(expires[order_id], default=None), needs=needs, data_warnings=warnings)
    return result
