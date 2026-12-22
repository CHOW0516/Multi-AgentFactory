"""Final check, material used and deliveries for one order."""

from datetime import UTC, date, datetime
from decimal import Decimal
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.material.service import material_statuses, order_holds
from app.api.materials import consume_holds, lock_material, require_free_stock, save_movement, validate_quantity
from app.api.orders import locked_run
from app.core.audit import write_audit
from app.core.config import settings
from app.core.db import get_session
from app.core.permissions import require
from app.models import (
    FINISHING_STATES,
    Customer,
    Delivery,
    DeliveryLine,
    FinalCheck,
    Order,
    StockMovement,
    User,
)
from app.models.orders import RELEASED_FOR_PRODUCTION
from app.orchestrator.fulfilment import advance, complete, line_totals, material_unrecorded

router = APIRouter(tags=["fulfilment"])
CHECK_STATES = ("IN_PRODUCTION", *FINISHING_STATES)
MATERIAL_USE_STATES = (*RELEASED_FOR_PRODUCTION, *FINISHING_STATES)


class CheckLineIn(BaseModel):
    order_line_id: UUID
    good_quantity: Decimal = Field(ge=0)
    rejected_quantity: Decimal = Field(default=Decimal(0), ge=0)


class CheckIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    lines: list[CheckLineIn] = Field(min_length=1)
    note: str | None = Field(None, max_length=500)


class DeliveryLineIn(BaseModel):
    order_line_id: UUID
    quantity: Decimal = Field(gt=0)


class DeliveryIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    delivered_on: date
    lines: list[DeliveryLineIn] = Field(min_length=1)
    note: str | None = Field(None, max_length=500)


class CloseShortIn(BaseModel):
    reason: str = Field(min_length=1, max_length=500)


class MaterialUsedLineIn(BaseModel):
    material_id: UUID
    quantity: Decimal = Field(ge=0)


class MaterialUsedIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    lines: list[MaterialUsedLineIn] = Field(min_length=1)


class FulfilmentLineOut(BaseModel):
    order_line_id: UUID
    line_number: int
    part_number: str | None
    revision: str | None
    ordered: Decimal
    good: Decimal
    rejected: Decimal
    delivered: Decimal


class CheckOut(BaseModel):
    id: UUID
    order_line_id: UUID
    good_quantity: Decimal
    rejected_quantity: Decimal
    note: str | None
    checked_by: str | None
    created_at: datetime


class DeliveryLineOut(BaseModel):
    order_line_id: UUID
    quantity: Decimal


class DeliveryOut(BaseModel):
    id: UUID
    delivery_number: str
    delivered_on: date
    note: str | None
    created_by: str | None
    cancelled_at: datetime | None
    lines: list[DeliveryLineOut]


class FulfilmentOut(BaseModel):
    status: str
    material_recorded: bool
    lines: list[FulfilmentLineOut]
    checks: list[CheckOut]
    deliveries: list[DeliveryOut]


class MaterialToRecord(BaseModel):
    material_id: UUID
    material_code: str
    material_name: str
    unit: str
    needed: Decimal


class OrderMaterialUse(BaseModel):
    order_id: UUID
    order_number: str
    customer_name: str | None
    status: str
    materials: list[MaterialToRecord]


def clean(text: str | None) -> str | None:
    return (text or "").strip() or None


def require_state(order: Order, states: tuple[str, ...]) -> None:
    if order.status not in states:
        raise HTTPException(409, f"This cannot be recorded while the order is {order.status}")


def require_unique(identifiers: list[UUID]) -> None:
    if len(set(identifiers)) != len(identifiers):
        raise HTTPException(422, "Each line can appear only once")


def find_line(totals: dict, line_id: UUID):
    if line_id not in totals:
        raise HTTPException(422, "That line does not belong to this order")
    return totals[line_id]


async def overview(session: AsyncSession, order: Order) -> FulfilmentOut:
    checks = await session.execute(
        select(FinalCheck, User.name)
        .outerjoin(User, User.id == FinalCheck.checked_by)
        .where(FinalCheck.order_id == order.id)
        .order_by(FinalCheck.created_at, FinalCheck.id)
    )
    deliveries = list(await session.execute(
        select(Delivery, User.name)
        .outerjoin(User, User.id == Delivery.created_by)
        .where(Delivery.order_id == order.id)
        .order_by(Delivery.created_at, Delivery.id)
    ))
    delivery_lines: dict[UUID, list[DeliveryLineOut]] = {delivery.id: [] for delivery, _ in deliveries}
    for row in await session.scalars(select(DeliveryLine).where(DeliveryLine.delivery_id.in_(delivery_lines))):
        delivery_lines[row.delivery_id].append(
            DeliveryLineOut(order_line_id=row.order_line_id, quantity=row.quantity)
        )
    return FulfilmentOut(
        status=order.status,
        material_recorded=not await material_unrecorded(session, order.id),
        lines=[
            FulfilmentLineOut(
                order_line_id=row.line.id, line_number=row.line.line_number, part_number=row.line.part_number_text,
                revision=row.line.revision_text, ordered=row.line.quantity, good=row.good, rejected=row.rejected,
                delivered=row.delivered,
            )
            for row in (await line_totals(session, order.id)).values()
        ],
        checks=[
            CheckOut(
                id=check.id, order_line_id=check.order_line_id, good_quantity=check.good_quantity,
                rejected_quantity=check.rejected_quantity, note=check.note, checked_by=name,
                created_at=check.created_at,
            )
            for check, name in checks
        ],
        deliveries=[
            DeliveryOut(
                id=delivery.id, delivery_number=delivery.delivery_number, delivered_on=delivery.delivered_on,
                note=delivery.note, created_by=name, cancelled_at=delivery.cancelled_at,
                lines=delivery_lines[delivery.id],
            )
            for delivery, name in deliveries
        ],
    )


@router.get("/orders/{order_id}/fulfilment", response_model=FulfilmentOut)
async def get_fulfilment(
    order_id: UUID, session: AsyncSession = Depends(get_session), user: User = Depends(require("orders.view"))
):
    order = await session.get(Order, order_id)
    if order is None:
        raise HTTPException(404, "Order not found")
    return await overview(session, order)


@router.post("/orders/{order_id}/checks", response_model=FulfilmentOut, status_code=201)
async def add_check(
    order_id: UUID,
    body: CheckIn,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("orders.check")),
):
    """Record counted parts. Bad parts are remade and checked again until the good total covers the order."""
    order, run = await locked_run(session, order_id)
    require_state(order, CHECK_STATES)
    require_unique([line.order_line_id for line in body.lines])
    totals = await line_totals(session, order.id)
    counted = [line for line in body.lines if line.good_quantity or line.rejected_quantity]
    if not counted:
        raise HTTPException(422, "Enter the good or rejected quantity")
    for line in counted:
        validate_quantity(line.good_quantity, allow_zero=True)
        validate_quantity(line.rejected_quantity, allow_zero=True)
        row = find_line(totals, line.order_line_id)
        if row.good + line.good_quantity > row.line.quantity:
            raise HTTPException(
                422, f"Line {row.line.line_number}: only {row.line.quantity - row.good:f} more good parts are needed"
            )
        check = FinalCheck(
            order_id=order.id, order_line_id=line.order_line_id, good_quantity=line.good_quantity,
            rejected_quantity=line.rejected_quantity, note=clean(body.note), checked_by=user.id,
        )
        session.add(check)
        await session.flush()
        await write_audit(session, user, "final_check", "orders", order.id, None, {
            "check_id": str(check.id), "line": row.line.line_number,
            "good": str(line.good_quantity), "rejected": str(line.rejected_quantity),
        })
    await advance(session, order, run)
    await session.commit()
    return await overview(session, order)


@router.delete("/orders/{order_id}/checks/{check_id}", response_model=FulfilmentOut)
async def remove_check(
    order_id: UUID,
    check_id: UUID,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("orders.check")),
):
    """Take back a check entered by mistake."""
    order, run = await locked_run(session, order_id)
    require_state(order, CHECK_STATES)
    check = await session.get(FinalCheck, check_id)
    if check is None or check.order_id != order.id:
        raise HTTPException(404, "Check not found")
    row = (await line_totals(session, order.id))[check.order_line_id]
    if row.good - check.good_quantity < row.delivered:
        raise HTTPException(409, "Those parts are already delivered. Cancel the delivery first.")
    await write_audit(session, user, "remove_final_check", "orders", order.id, {
        "check_id": str(check.id), "line": row.line.line_number,
        "good": str(check.good_quantity), "rejected": str(check.rejected_quantity),
    }, None)
    await session.delete(check)
    await advance(session, order, run)
    await session.commit()
    return await overview(session, order)


@router.post("/orders/{order_id}/deliveries", response_model=FulfilmentOut, status_code=201)
async def add_delivery(
    order_id: UUID,
    body: DeliveryIn,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("orders.deliver")),
):
    """Record one delivery, full or part. Only checked good parts can leave."""
    order, run = await locked_run(session, order_id)
    require_state(order, CHECK_STATES)
    if body.delivered_on > datetime.now(ZoneInfo(settings.app_timezone)).date():
        raise HTTPException(422, "The delivery date cannot be in the future")
    require_unique([line.order_line_id for line in body.lines])
    totals = await line_totals(session, order.id)
    for line in body.lines:
        validate_quantity(line.quantity)
        row = find_line(totals, line.order_line_id)
        if line.quantity > row.good - row.delivered:
            raise HTTPException(
                409, f"Line {row.line.line_number}: only {row.good - row.delivered:f} checked good parts are left"
            )
    count = await session.scalar(select(func.count()).select_from(Delivery).where(Delivery.order_id == order.id))
    delivery = Delivery(
        order_id=order.id, delivery_number=f"{order.order_number}-D{count + 1}", delivered_on=body.delivered_on,
        note=clean(body.note), created_by=user.id,
    )
    session.add(delivery)
    await session.flush()
    session.add_all(
        DeliveryLine(delivery_id=delivery.id, order_line_id=line.order_line_id, quantity=line.quantity)
        for line in body.lines
    )
    await write_audit(session, user, "record_delivery", "orders", order.id, None, {
        "delivery_number": delivery.delivery_number, "delivered_on": body.delivered_on.isoformat(),
        "lines": [{"line": totals[line.order_line_id].line.line_number, "quantity": str(line.quantity)}
                  for line in body.lines],
    })
    await advance(session, order, run)
    await session.commit()
    return await overview(session, order)


@router.post("/orders/{order_id}/deliveries/{delivery_id}/cancel", response_model=FulfilmentOut)
async def cancel_delivery(
    order_id: UUID,
    delivery_id: UUID,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("orders.deliver")),
):
    """Take back a delivery entered by mistake, while the order is still open."""
    order, run = await locked_run(session, order_id)
    require_state(order, CHECK_STATES)
    delivery = await session.get(Delivery, delivery_id)
    if delivery is None or delivery.order_id != order.id:
        raise HTTPException(404, "Delivery not found")
    if delivery.cancelled_at is not None:
        raise HTTPException(409, "This delivery is already cancelled")
    delivery.cancelled_at = datetime.now(UTC)
    await write_audit(session, user, "cancel_delivery", "orders", order.id, None,
                      {"delivery_number": delivery.delivery_number})
    await advance(session, order, run)
    await session.commit()
    return await overview(session, order)


@router.post("/orders/{order_id}/close-short", response_model=FulfilmentOut)
async def close_short(
    order_id: UUID,
    body: CloseShortIn,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("orders.manage")),
):
    """Complete an order the customer accepts with fewer parts than ordered."""
    order, run = await locked_run(session, order_id)
    require_state(order, FINISHING_STATES)
    reason = clean(body.reason)
    if reason is None:
        raise HTTPException(422, "Give a reason")
    totals = (await line_totals(session, order.id)).values()
    if not any(row.delivered for row in totals):
        raise HTTPException(409, "Nothing was delivered. Cancel the order instead.")
    if await material_unrecorded(session, order.id):
        raise HTTPException(409, "The store must record the material used first")
    await complete(session, order, run, details={"closed_short_reason": reason})
    await write_audit(session, user, "close_short", "orders", order.id, None, {
        "reason": reason,
        "lines": [{"line": row.line.line_number, "ordered": str(row.line.quantity), "delivered": str(row.delivered)}
                  for row in totals],
    })
    await session.commit()
    return await overview(session, order)


@router.get("/material-use", response_model=list[OrderMaterialUse])
async def list_material_use(
    session: AsyncSession = Depends(get_session), user: User = Depends(require("materials.view"))
):
    """Orders being made whose material is not taken out of stock yet."""
    orders = list(await session.execute(
        select(Order, Customer.name)
        .outerjoin(Customer, Customer.id == Order.customer_id)
        .where(Order.status.in_(MATERIAL_USE_STATES), Order.material_recorded_at.is_(None))
        .order_by(Order.order_number)
    ))
    statuses = await material_statuses(session, [order.id for order, _ in orders])
    result = []
    for order, customer_name in orders:
        materials = [
            MaterialToRecord(
                material_id=need.material_id, material_code=need.material_code, material_name=need.material_name,
                unit=need.unit, needed=need.needed,
            )
            for need in statuses[order.id].needs if need.needed > 0
        ]
        if materials:
            result.append(OrderMaterialUse(
                order_id=order.id, order_number=order.order_number, customer_name=customer_name,
                status=order.status, materials=materials,
            ))
    return result


@router.post("/orders/{order_id}/material-use", status_code=204)
async def record_material_use(
    order_id: UUID,
    body: MaterialUsedIn,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("materials.manage")),
):
    """Take what was really used out of stock, then free whatever is still held for the order."""
    order, run = await locked_run(session, order_id)
    require_state(order, MATERIAL_USE_STATES)
    if order.material_recorded_at is not None:
        raise HTTPException(409, "The material for this order is already recorded")
    require_unique([line.material_id for line in body.lines])
    needs = (await material_statuses(session, [order.id]))[order.id].needs
    if {line.material_id for line in body.lines} != {need.material_id for need in needs if need.needed > 0}:
        raise HTTPException(409, "The material list changed. Refresh and enter every material.")
    # A fixed order, so two people recording at once cannot block each other.
    for line in sorted(body.lines, key=lambda line: line.material_id):
        validate_quantity(line.quantity, allow_zero=True)
        await lock_material(session, line.material_id)
        if not line.quantity:
            continue
        await require_free_stock(session, line.material_id, line.quantity, order.id)
        await save_movement(session, StockMovement(
            material_id=line.material_id, quantity=-line.quantity, movement_type="issue", order_id=order.id,
            reference=order.order_number, reason="Used for this order", user_id=user.id,
        ), user)
        await consume_holds(session, order.id, line.material_id, line.quantity, user)
    for hold in await order_holds(session, order.id):
        await session.delete(hold)
    order.material_recorded_at = datetime.now(UTC)
    await write_audit(session, user, "record_material_use", "orders", order.id, None, {
        "materials": [{"material_id": str(line.material_id), "quantity": str(line.quantity)} for line in body.lines],
    })
    await advance(session, order, run)
    await session.commit()
