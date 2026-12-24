"""Inventory reads and store-ledger updates."""

from datetime import UTC, date, datetime, timedelta
from decimal import ROUND_CEILING, Decimal
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.material.service import (
    APPROVED_STATES,
    ZERO,
    active_holds,
    balances,
    hold_arrived,
    load_materials,
    material_statuses,
    stock_warnings,
)
from app.api.master_data import get_or_404
from app.api.settings import effective_settings
from app.core.audit import write_audit
from app.core.config import settings
from app.core.db import get_session
from app.core.permissions import has, require
from app.models import (
    CLOSED_ORDER_STATES,
    AuditLog,
    Material,
    Order,
    PurchaseRequest,
    StockHold,
    StockMovement,
    Supplier,
    SupplierItem,
    User,
)
from app.schemas.api import (
    CycleCountIn,
    MaterialOut,
    MaterialSupplyOut,
    OrderNeed,
    PurchaseReason,
    PurchaseReceiveIn,
    PurchaseRequestIn,
    PurchaseRequestOut,
    PurchaseSendIn,
    StockHoldOut,
    StockMovementIn,
    StockMovementOut,
    SupplierChoice,
)

router = APIRouter(tags=["materials"])
QUANTITY_LIMIT = Decimal("100000000000")


async def material_rows(
    session: AsyncSession,
    materials: list[Material],
    user: User,
) -> list[MaterialOut]:
    now = datetime.now(UTC)
    stock, held = await balances(session, [row.id for row in materials], now)
    config = await effective_settings(session)
    return [
        MaterialOut(
            id=row.id,
            code=row.code,
            name=row.name,
            unit=row.unit,
            min_stock=row.min_stock,
            unit_cost=row.unit_cost if has(user, "prices.view") else None,
            stock=stock.get(row.id, ZERO),
            available=stock.get(row.id, ZERO) - held.get(row.id, ZERO),
            held=held.get(row.id, ZERO),
            last_counted_at=row.last_counted_at,
            warnings=stock_warnings(row, stock.get(row.id, ZERO), now, config["stock_count_warning_days"]),
        )
        for row in materials
    ]


@router.get("/materials", response_model=list[MaterialOut])
async def list_materials(session: AsyncSession = Depends(get_session), user: User = Depends(require("materials.view"))):
    return await material_rows(
        session, list(await session.scalars(select(Material).order_by(Material.code))), user
    )


@router.get("/materials/{material_id}", response_model=MaterialOut)
async def get_material(
    material_id: UUID,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("materials.view")),
):
    material = await get_or_404(session, Material, material_id)
    return (await material_rows(session, [material], user))[0]


@router.get("/stock-movements", response_model=list[StockMovementOut])
async def movements(
    material_id: UUID | None = None,
    order_id: UUID | None = None,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("materials.view")),
):
    query = select(StockMovement).order_by(StockMovement.created_at.desc(), StockMovement.id)
    if material_id is not None:
        query = query.where(StockMovement.material_id == material_id)
    if order_id is not None:
        query = query.where(StockMovement.order_id == order_id)
    return list(await session.scalars(query))


def validate_quantity(quantity: Decimal, *, allow_zero: bool = False) -> None:
    if (
        not quantity.is_finite()
        or abs(quantity) >= QUANTITY_LIMIT
        or quantity != quantity.quantize(Decimal("0.001"))
        or (not quantity and not allow_zero)
    ):
        raise HTTPException(422, "Quantity must fit stock precision and have at most three decimal places")


async def lock_material(session: AsyncSession, material_id: UUID) -> Material:
    rows = await load_materials(session, [material_id], lock=True)
    if not rows:
        raise HTTPException(404, "Material not found")
    return rows[0]


async def save_movement(session: AsyncSession, movement: StockMovement, actor: User | str) -> None:
    session.add(movement)
    await session.flush()
    await write_audit(
        session,
        actor,
        "create",
        "stock_movements",
        movement.id,
        None,
        {
            "material_id": str(movement.material_id),
            "quantity": str(movement.quantity),
            "movement_type": movement.movement_type,
            "reason": movement.reason,
        },
    )

    if movement.quantity > 0:
        from app.orchestrator.progress import notify_restored_stock
        await notify_restored_stock(session, movement.material_id)


async def free_stock(session: AsyncSession, material_id: UUID, order_id: UUID | None) -> Decimal:
    """Stock that is not held for other orders. Lock the material first."""
    now = datetime.now(UTC)
    stock, held = await balances(session, [material_id], now)
    available = stock.get(material_id, ZERO) - held.get(material_id, ZERO)
    if order_id is not None:
        available += await session.scalar(
            select(func.coalesce(func.sum(StockHold.quantity), 0)).where(
                StockHold.order_id == order_id, StockHold.material_id == material_id, active_holds(now)
            )
        )
    return available


async def require_free_stock(session: AsyncSession, material_id: UUID, quantity: Decimal, order_id: UUID | None):
    if quantity > await free_stock(session, material_id, order_id):
        raise HTTPException(409, "Insufficient unreserved stock. Refresh inventory and check other orders' holds.")


async def require_issued(session: AsyncSession, material_id: UUID, quantity: Decimal, order_id: UUID):
    """An order cannot give back more than it took out. Lock the material first."""
    net = await session.scalar(select(func.coalesce(func.sum(StockMovement.quantity), 0)).where(
        StockMovement.order_id == order_id, StockMovement.material_id == material_id,
        StockMovement.movement_type.in_(("issue", "return"))))
    if quantity > -net:
        raise HTTPException(409, "This is more than the order took out of stock. Check the order and the quantity.")


async def consume_holds(session: AsyncSession, order_id: UUID, material_id: UUID, quantity, user: User):
    """Issued material is no longer reserved: reduce the order's holds by the issued quantity.
    Without this the issue lowers stock and the hold stays, so available stock drops twice."""
    remaining = quantity
    holds = await session.scalars(
        select(StockHold)
        .where(StockHold.order_id == order_id, StockHold.material_id == material_id)
        .order_by((StockHold.hold_type == "firm").desc(), StockHold.created_at, StockHold.id)
    )
    for hold in holds:
        if remaining <= 0:
            break
        used = min(hold.quantity, remaining)
        remaining -= used
        before, left = hold.quantity, hold.quantity - used
        if left == 0:
            await session.delete(hold)
        else:
            hold.quantity = left
        await write_audit(
            session,
            user,
            "consume_hold",
            "stock_holds",
            hold.id,
            {"quantity": str(before)},
            {"quantity": str(left), "order_id": str(order_id)},
        )


@router.post("/stock-movements", response_model=StockMovementOut, status_code=201)
async def add_movement(
    body: StockMovementIn,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("materials.manage")),
):
    validate_quantity(body.quantity)
    values = body.model_dump()
    kind = body.movement_type
    if body.reason is not None:
        values["reason"] = body.reason.strip() or None
    if kind == "adjust" and not values.get("reason"):
        raise HTTPException(422, "An adjustment requires a reason")
    if kind in {"receive", "return"} and body.quantity < 0:
        raise HTTPException(422, "Incoming movements must have a positive quantity")
    if kind in {"issue", "scrap"}:
        values["quantity"] = -abs(body.quantity)
    if (values["reason"] and len(values["reason"]) > 300) or (body.reference and len(body.reference) > 200):
        raise HTTPException(422, "Movement reason or reference is too long")
    if body.order_id is not None:
        # Serialize an issue with cancellation before locking the material.
        lock = True if kind == "issue" else {"read": True, "key_share": True}
        order = await session.get(Order, body.order_id, with_for_update=lock)
        if order is None:
            raise HTTPException(404, "Order not found")
        if kind == "issue" and order.status in CLOSED_ORDER_STATES:
            raise HTTPException(409, "Cannot issue material to a closed order")
    await lock_material(session, body.material_id)
    if kind in {"issue", "scrap"}:
        # Read after the material lock so competing clerks see committed withdrawals.
        await require_free_stock(
            session, body.material_id, abs(body.quantity), body.order_id if kind == "issue" else None
        )
    elif kind == "return" and body.order_id is not None:
        await require_issued(session, body.material_id, body.quantity, body.order_id)
    elif kind == "adjust" and body.quantity < 0:
        stock, _ = await balances(session, [body.material_id], datetime.now(UTC))
        if stock.get(body.material_id, ZERO) + body.quantity < 0:
            raise HTTPException(409, "This would take the stock below zero. Refresh the page and check the quantity.")
    row = StockMovement(**values, user_id=user.id)
    await save_movement(session, row, user)
    if kind == "issue" and body.order_id is not None:
        await consume_holds(session, body.order_id, body.material_id, abs(body.quantity), user)
    await session.commit()
    return row


@router.get("/holds", response_model=list[StockHoldOut])
async def list_holds(
    material_id: UUID | None = None,
    order_id: UUID | None = None,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("materials.view")),
):
    query = (
        select(StockHold)
        .where(active_holds(datetime.now(UTC)))
        .order_by(StockHold.created_at.desc(), StockHold.id)
    )
    if material_id is not None:
        query = query.where(StockHold.material_id == material_id)
    if order_id is not None:
        query = query.where(StockHold.order_id == order_id)
    return list(await session.scalars(query))


@router.get("/purchase-requests", response_model=list[PurchaseRequestOut])
async def purchase_requests(
    material_id: UUID | None = None,
    order_id: UUID | None = None,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("materials.view")),
):
    query = select(PurchaseRequest).order_by(PurchaseRequest.created_at.desc(), PurchaseRequest.id)
    if material_id is not None:
        query = query.where(PurchaseRequest.material_id == material_id)
    if order_id is not None:
        query = query.where(PurchaseRequest.order_id == order_id)
    return await purchase_rows(session, list(await session.scalars(query)))


def local_today():
    return datetime.now(ZoneInfo(settings.app_timezone)).date()


async def lead_times(session: AsyncSession, material_ids) -> dict[tuple[UUID, UUID], int]:
    rows = await session.scalars(select(SupplierItem).where(
        SupplierItem.material_id.in_(material_ids), SupplierItem.lead_time_days >= 0))
    return {(row.material_id, row.supplier_id): row.lead_time_days for row in rows}


async def purchase_rows(session: AsyncSession, rows: list[PurchaseRequest]) -> list[PurchaseRequestOut]:
    """Add names, order numbers and the expected arrival so the page needs no extra lookups."""
    if not rows:
        return []
    material_ids = {row.material_id for row in rows}
    materials = {row.id: row for row in await session.scalars(select(Material).where(Material.id.in_(material_ids)))}
    supplier_ids = {row.supplier_id for row in rows if row.supplier_id}
    suppliers = dict((await session.execute(
        select(Supplier.id, Supplier.name).where(Supplier.id.in_(supplier_ids)))).all()) if supplier_ids else {}
    order_ids = {row.order_id for row in rows if row.order_id}
    orders = dict((await session.execute(
        select(Order.id, Order.order_number).where(Order.id.in_(order_ids)))).all()) if order_ids else {}
    leads = await lead_times(session, material_ids)
    today = local_today()
    makers = await purchase_makers(session, [row.id for row in rows])
    result = []
    for row in rows:
        out = PurchaseRequestOut.model_validate(row)
        material = materials.get(row.material_id)
        out.material_code = material.code if material else None
        out.material_unit = material.unit if material else None
        out.supplier_name = suppliers.get(row.supplier_id)
        out.order_number = orders.get(row.order_id)
        out.made_by, reason = makers.get(str(row.id), (None, None))
        out.reason = PurchaseReason.model_validate(reason) if reason else None
        if row.status == "draft" and row.supplier_id:
            lead = leads.get((row.material_id, row.supplier_id))
            out.arrival_if_sent_today = today + timedelta(days=lead) if lead is not None else None
        if row.status == "sent":
            if row.expected_on:
                out.expected_arrival = row.expected_on
            else:
                lead = leads.get((row.material_id, row.supplier_id)) if row.supplier_id else None
                ordered = row.sent_at or row.created_at
                if lead is not None and ordered is not None:
                    out.expected_arrival = ordered.astimezone(ZoneInfo(settings.app_timezone)).date() + timedelta(days=lead)
                    out.arrival_is_estimate = True
            out.is_late = out.expected_arrival is not None and out.expected_arrival < today
        result.append(out)
    return result


async def purchase_makers(session: AsyncSession, request_ids: list[UUID]) -> dict[str, tuple[str, dict | None]]:
    """Who made each purchase request and why, from the audit log: a person's name, or Ping for the material agent."""
    rows = await session.execute(
        select(AuditLog.entity_id, AuditLog.agent, User.name, AuditLog.after)
        .outerjoin(User, User.id == AuditLog.user_id)
        .where(AuditLog.entity == "purchase_requests", AuditLog.action == "create",
               AuditLog.entity_id.in_([str(request_id) for request_id in request_ids]))
    )
    return {entity_id: (name or ("Ping" if agent == "material" else agent or "System"), (after or {}).get("reason"))
            for entity_id, agent, name, after in rows}


async def supplier_choices(session: AsyncSession, material_id: UUID, user: User) -> list[SupplierChoice]:
    rows = await session.execute(
        select(SupplierItem, Supplier.name)
        .join(Supplier, Supplier.id == SupplierItem.supplier_id)
        .where(SupplierItem.material_id == material_id, SupplierItem.lead_time_days >= 0)
        .order_by(SupplierItem.lead_time_days, Supplier.name)
    )
    return [SupplierChoice(supplier_id=item.supplier_id, supplier_name=name, lead_time_days=item.lead_time_days,
                           unit_price=item.unit_price if has(user, "prices.view") else None) for item, name in rows]


@router.get("/materials/{material_id}/supply", response_model=MaterialSupplyOut)
async def material_supply(
    material_id: UUID,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("materials.view")),
):
    material = await get_or_404(session, Material, material_id)
    stock, held = await balances(session, [material_id], datetime.now(UTC))
    available = stock.get(material_id, ZERO) - held.get(material_id, ZERO)

    # Orders that have not started production still need their material.
    open_orders = list(await session.execute(select(Order.id, Order.order_number, Order.due_date).where(
        Order.status.not_in((*CLOSED_ORDER_STATES, "FAILED", "IN_PRODUCTION")))))
    statuses = await material_statuses(session, [row.id for row in open_orders])
    needs = []
    for row in open_orders:
        for need in statuses[row.id].needs:
            if need.material_id == material_id and need.needed > need.held:
                needs.append(OrderNeed(order_id=row.id, order_number=row.order_number,
                                       needed=need.needed - need.held, due_date=row.due_date))
    needs.sort(key=lambda need: (need.due_date or date.max, need.order_number))
    needed = sum((need.needed for need in needs), ZERO)

    open_requests = list(await session.scalars(select(PurchaseRequest).where(
        PurchaseRequest.material_id == material_id, PurchaseRequest.status.in_(("draft", "sent")))))
    on_order = sum((row.quantity for row in open_requests if row.status == "sent"), ZERO)
    in_draft = sum((row.quantity for row in open_requests if row.status == "draft"), ZERO)
    arrivals = [row.expected_arrival for row in await purchase_rows(session, open_requests) if row.expected_arrival]

    shortfall = needed + material.min_stock - available - on_order - in_draft
    suggested = shortfall.to_integral_value(rounding=ROUND_CEILING) if shortfall > 0 else ZERO
    return MaterialSupplyOut(
        available=available, min_stock=material.min_stock, needed_by_orders=needed, orders=needs,
        on_order=on_order, in_draft=in_draft, next_arrival=min(arrivals, default=None),
        suggested_quantity=suggested,
        suggested_needed_by=next((need.due_date for need in needs if need.due_date), None),
        suppliers=await supplier_choices(session, material_id, user),
    )


async def expected_date(session: AsyncSession, row: PurchaseRequest, chosen: date | None) -> date | None:
    if chosen is not None:
        if chosen < local_today():
            raise HTTPException(422, "The expected arrival date has passed. Choose today or a later date.")
        return chosen
    if row.supplier_id is None:
        return None
    lead = (await lead_times(session, [row.material_id])).get((row.material_id, row.supplier_id))
    return local_today() + timedelta(days=lead) if lead is not None else None


async def lock_request(session: AsyncSession, request_id: UUID) -> PurchaseRequest:
    row = await session.get(PurchaseRequest, request_id, with_for_update=True)
    if row is None:
        raise HTTPException(404, "Purchase request not found")
    return row


async def audit_request(session, user, action, row: PurchaseRequest, before: dict | None):
    await write_audit(session, user, action, "purchase_requests", row.id, before, {
        "status": row.status, "quantity": str(row.quantity),
        "supplier_id": str(row.supplier_id) if row.supplier_id else None,
        "expected_on": row.expected_on.isoformat() if row.expected_on else None,
    })


@router.post("/purchase-requests", response_model=PurchaseRequestOut, status_code=201)
async def create_purchase_request(
    body: PurchaseRequestIn,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("materials.manage")),
):
    validate_quantity(body.quantity)
    if body.quantity <= 0:
        raise HTTPException(422, "Quantity must be more than zero")
    await get_or_404(session, Material, body.material_id)
    if body.supplier_id is not None:
        await get_or_404(session, Supplier, body.supplier_id)
    if body.order_id is not None:
        order = await session.get(Order, body.order_id, with_for_update=True)
        if order is None:
            raise HTTPException(404, "Order not found")
        if order.status in CLOSED_ORDER_STATES:
            raise HTTPException(409, "Cannot create a purchase for a closed order")
    if body.send and body.supplier_id is None:
        raise HTTPException(422, "Choose a supplier before marking the order as sent")
    row = PurchaseRequest(material_id=body.material_id, supplier_id=body.supplier_id, order_id=body.order_id,
                          quantity=body.quantity, needed_by=body.needed_by, status="draft")
    session.add(row)
    if body.send:
        row.status = "sent"
        row.sent_at = datetime.now(UTC)
        row.expected_on = await expected_date(session, row, body.expected_on)
    await session.flush()
    await audit_request(session, user, "create", row, None)
    await session.commit()
    return (await purchase_rows(session, [row]))[0]


@router.post("/purchase-requests/{request_id}/send", response_model=PurchaseRequestOut)
async def send_purchase_request(
    request_id: UUID,
    body: PurchaseSendIn,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("materials.manage")),
):
    row = await lock_request(session, request_id)
    if row.status not in ("draft", "sent"):
        raise HTTPException(409, f"This purchase is already {row.status}")
    before = {"status": row.status, "supplier_id": str(row.supplier_id) if row.supplier_id else None}
    if body.supplier_id is not None and body.supplier_id != row.supplier_id:
        if row.status != "draft" or row.supplier_id is not None:
            raise HTTPException(409, "The purchase supplier changed. Refresh the purchase before continuing.")
        choices = await supplier_choices(session, row.material_id, user)
        if not any(choice.supplier_id == body.supplier_id for choice in choices):
            raise HTTPException(422, "Choose a supplier listed for this material.")
        row.supplier_id = body.supplier_id
    if row.supplier_id is None:
        raise HTTPException(422, "This purchase has no supplier yet. Add the material to a supplier first.")
    if row.status == "draft":
        row.status = "sent"
        row.sent_at = datetime.now(UTC)
        row.expected_on = await expected_date(session, row, body.expected_on)
    elif body.expected_on is not None:  # the supplier gave a new date
        row.expected_on = await expected_date(session, row, body.expected_on)
    await audit_request(session, user, "send", row, before)
    await session.commit()
    return (await purchase_rows(session, [row]))[0]


@router.post("/purchase-requests/{request_id}/receive", response_model=PurchaseRequestOut)
async def receive_purchase_request(
    request_id: UUID,
    body: PurchaseReceiveIn,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("materials.manage")),
):
    # Order before purchase, like the rest of the workflow.
    order_id = await session.scalar(select(PurchaseRequest.order_id).where(PurchaseRequest.id == request_id))
    order = await session.get(Order, order_id, with_for_update=True) if order_id else None
    row = await lock_request(session, request_id)
    if row.status not in ("draft", "sent"):
        raise HTTPException(409, f"This purchase is already {row.status}")
    if row.status == "draft":
        raise HTTPException(409, "Approve the purchase and mark it sent before recording a delivery")
    if body.material_id is not None and body.material_id != row.material_id:
        raise HTTPException(409, "Delivered material does not match the purchase request")
    quantity = body.quantity if body.quantity is not None else row.quantity
    validate_quantity(quantity)
    if quantity <= 0:
        raise HTTPException(422, "Received quantity must be more than zero")
    if quantity > row.quantity:
        raise HTTPException(422, "Quantity exceeds the purchase request. Review the excess before receiving it.")
    reference = (body.reference or "").strip()
    if len(reference) > 200:
        raise HTTPException(422, "Reference is too long")
    if not reference:
        supplier = await session.get(Supplier, row.supplier_id) if row.supplier_id else None
        reference = f"Supplier delivery{f' from {supplier.name}' if supplier else ''}"[:200]
    before = {"status": row.status}
    await lock_material(session, row.material_id)
    await save_movement(session, StockMovement(material_id=row.material_id, quantity=quantity, movement_type="receive",
                                               reference=reference, order_id=row.order_id, user_id=user.id), user)
    row.status = "received"
    row.received_at = datetime.now(UTC)
    row.received_quantity = quantity
    row.sent_at = row.sent_at or row.received_at
    await session.flush()
    if order is not None and order.status in ("MATERIALS_WAITING", "WAITING_APPROVAL", "WAITING_CUSTOMER", *APPROVED_STATES):
        await hold_arrived(session, order.id)
    await audit_request(session, user, "receive", row, before)
    await session.commit()
    return (await purchase_rows(session, [row]))[0]


@router.post("/purchase-requests/{request_id}/cancel", response_model=PurchaseRequestOut)
async def cancel_purchase_request(
    request_id: UUID,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("materials.manage")),
):
    row = await lock_request(session, request_id)
    if row.status not in ("draft", "sent"):
        raise HTTPException(409, f"This purchase is already {row.status}")
    before = {"status": row.status}
    row.status = "cancelled"
    await audit_request(session, user, "cancel", row, before)
    await session.commit()
    return (await purchase_rows(session, [row]))[0]


@router.post("/cycle-counts", response_model=StockMovementOut, status_code=201)
async def cycle_count(
    body: CycleCountIn,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("materials.count")),
):
    movement = await record_cycle_count(session, user, body)
    await session.commit()
    return movement


async def record_cycle_count(session, user, body: CycleCountIn):
    validate_quantity(body.counted_quantity, allow_zero=True)
    if body.counted_quantity < 0 or (body.note and len(body.note) > 300):
        raise HTTPException(422, "Count must be non-negative and notes must fit 300 characters")
    material = await lock_material(session, body.material_id)
    now = datetime.now(UTC)
    stock, _ = await balances(session, [material.id], now)
    prior = stock.get(material.id, ZERO)
    difference = body.counted_quantity - prior
    validate_quantity(difference, allow_zero=True)
    movement = StockMovement(
        material_id=material.id,
        quantity=difference,
        movement_type="adjust",
        reason=body.note or "Cycle count",
        user_id=user.id,
    )
    await save_movement(session, movement, user)
    before = material.last_counted_at
    material.last_counted_at = now
    await write_audit(
        session,
        user,
        "cycle_count",
        "materials",
        material.id,
        {"stock": str(prior), "last_counted_at": before.isoformat() if before else None},
        {"stock": str(body.counted_quantity), "last_counted_at": now.isoformat()},
    )
    return movement
