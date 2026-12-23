"""What finished orders took out of stock, and corrections when the real amount was different."""

from collections import defaultdict
from datetime import datetime
from decimal import Decimal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.material.service import load_materials, planned_material
from app.api.materials import lock_material, require_free_stock, save_movement, validate_quantity
from app.api.orders import locked_run
from app.core.db import get_session
from app.core.permissions import require
from app.models import Customer, Order, StockMovement, User

router = APIRouter(tags=["material use"])
ZERO = Decimal(0)
LISTED_ORDERS = 50


class MaterialUsedLineIn(BaseModel):
    material_id: UUID
    quantity: Decimal = Field(ge=0)


class MaterialUsedIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    lines: list[MaterialUsedLineIn] = Field(min_length=1)


class MaterialUsedOut(BaseModel):
    material_id: UUID
    material_code: str
    material_name: str
    unit: str
    planned: Decimal
    used: Decimal


class OrderMaterialUse(BaseModel):
    order_id: UUID
    order_number: str
    customer_name: str | None
    recorded_at: datetime
    materials: list[MaterialUsedOut]


async def material_used(session: AsyncSession, order_ids) -> dict[UUID, dict[UUID, Decimal]]:
    used = defaultdict(dict)
    rows = await session.execute(
        select(StockMovement.order_id, StockMovement.material_id, func.sum(StockMovement.quantity))
        .where(StockMovement.order_id.in_(order_ids), StockMovement.movement_type.in_(("issue", "return")))
        .group_by(StockMovement.order_id, StockMovement.material_id)
    )
    for order_id, material_id, balance in rows:
        used[order_id][material_id] = -balance
    return used


@router.get("/material-use", response_model=list[OrderMaterialUse])
async def list_material_use(
    session: AsyncSession = Depends(get_session), user: User = Depends(require("materials.view"))
):
    """The latest finished orders with the planned and the used amount of each material."""
    orders = list(await session.execute(
        select(Order, Customer.name)
        .outerjoin(Customer, Customer.id == Order.customer_id)
        .where(Order.status == "COMPLETED", Order.material_recorded_at.is_not(None))
        .order_by(Order.material_recorded_at.desc(), Order.id)
        .limit(LISTED_ORDERS)
    ))
    order_ids = [order.id for order, _ in orders]
    planned = await planned_material(session, order_ids)
    used = await material_used(session, order_ids)
    material_ids = {key for amounts in (*planned.values(), *used.values()) for key in amounts}
    materials = sorted(await load_materials(session, material_ids), key=lambda material: material.code)
    result = []
    for order, customer_name in orders:
        wanted, taken = planned.get(order.id, {}), used.get(order.id, {})
        lines = [
            MaterialUsedOut(
                material_id=material.id, material_code=material.code, material_name=material.name,
                unit=material.unit, planned=wanted.get(material.id, ZERO), used=taken.get(material.id, ZERO),
            )
            for material in materials if material.id in wanted or material.id in taken
        ]
        if lines:
            result.append(OrderMaterialUse(
                order_id=order.id, order_number=order.order_number, customer_name=customer_name,
                recorded_at=order.material_recorded_at, materials=lines,
            ))
    return result


@router.post("/orders/{order_id}/material-use", status_code=204)
async def correct_material_use(
    order_id: UUID,
    body: MaterialUsedIn,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("materials.manage")),
):
    """Set the amount a finished order really used. Stock moves by the difference only."""
    order, _ = await locked_run(session, order_id)
    if order.status != "COMPLETED" or order.material_recorded_at is None:
        raise HTTPException(409, "The material can be corrected once the order is completed")
    if len({line.material_id for line in body.lines}) != len(body.lines):
        raise HTTPException(422, "Each material can appear only once")
    used = (await material_used(session, [order.id]))[order.id]
    allowed = used.keys() | (await planned_material(session, [order.id])).get(order.id, {}).keys()
    # A fixed order, so two people correcting at once cannot block each other.
    for line in sorted(body.lines, key=lambda line: line.material_id):
        if line.material_id not in allowed:
            raise HTTPException(422, "That material does not belong to this order")
        validate_quantity(line.quantity, allow_zero=True)
        extra = line.quantity - used.get(line.material_id, ZERO)
        if not extra:
            continue
        await lock_material(session, line.material_id)
        if extra > 0:
            await require_free_stock(session, line.material_id, extra, None)
        await save_movement(session, StockMovement(
            material_id=line.material_id, quantity=-extra, movement_type="issue" if extra > 0 else "return",
            order_id=order.id, reference=order.order_number, reason="Corrected the amount used", user_id=user.id,
        ), user)
    await session.commit()
