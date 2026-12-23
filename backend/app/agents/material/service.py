"""Compute inventory from the ledger and serialize reservations per material."""

from collections import defaultdict
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from decimal import ROUND_CEILING, Decimal
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.settings import effective_settings
from app.core.audit import write_audit
from app.core.config import settings
from app.core.permissions import alert_users
from app.models import (
    CLOSED_ORDER_STATES,
    AuditLog,
    BomLine,
    Material,
    Order,
    OrderLine,
    PurchaseRequest,
    StockHold,
    StockMovement,
    SupplierItem,
    WorkflowRun,
)
from app.orchestrator.design import approved_design, design_for_order, design_requirements
from app.orchestrator.outbox import notify_once
from app.schemas.api import MaterialNeed, MaterialStatusOut, PurchaseReason
from app.schemas.contracts import CheckAndHoldResult, CreatePurchaseRequestsResult, RecheckResult, Shortage

ZERO = Decimal(0)
UNKNOWN_READY_DATE = date.max
# Plan approved and not started. Material that arrives now belongs to this order.
APPROVED_STATES = ("CONFIRMED", "REPLY_DRAFTED", "CUSTOMER_REPLIED")
CANCELLED_REORDER_PAUSE = timedelta(days=7)


def active_holds(now: datetime):
    return or_(StockHold.hold_type == "firm", StockHold.expires_at > now)


def place_in_line(order: Order) -> tuple:
    """Who gets stock first when there is not enough for every reservation."""
    return (order.status != "IN_PRODUCTION", order.priority, order.due_date or date.max, str(order.id))


async def holds_behind(session: AsyncSession, holds: list[StockHold], stock: dict[UUID, Decimal]):
    """(order, material) -> reserved quantity that must wait behind that order.

    Only when stock fell below the reservations, e.g. after a count. Then the orders first in line keep
    their material, so one loss is not reported as short on every order that reserved it."""
    reserved: dict[UUID, list[StockHold]] = defaultdict(list)
    for hold in holds:
        reserved[hold.material_id].append(hold)
    oversold = {
        material_id: rows for material_id, rows in reserved.items()
        if stock.get(material_id, ZERO) < sum(row.quantity for row in rows)
    }
    if not oversold:
        return {}
    order_ids = {row.order_id for rows in oversold.values() for row in rows}
    line = {order.id: place_in_line(order)
            for order in await session.scalars(select(Order).where(Order.id.in_(order_ids)))}
    behind: dict[tuple[UUID, UUID], Decimal] = {}
    for material_id, rows in oversold.items():
        for own in {row.order_id for row in rows if row.hold_type == "firm"}:
            behind[own, material_id] = sum(
                (row.quantity for row in rows
                 if row.order_id != own and (row.hold_type != "firm" or line[row.order_id] > line[own])), ZERO)
    return behind


async def load_materials(session: AsyncSession, ids, *, lock: bool = False) -> list[Material]:
    query = select(Material).where(Material.id.in_(ids)).order_by(Material.id)
    if lock:
        query = query.with_for_update()
    return list(await session.scalars(query))


async def balances(session: AsyncSession, ids, now: datetime, order_id: UUID | None = None):
    stock = dict(
        (
            await session.execute(
                select(StockMovement.material_id, func.sum(StockMovement.quantity))
                .where(StockMovement.material_id.in_(ids))
                .group_by(StockMovement.material_id)
            )
        ).all()
    )
    held_query = select(StockHold.material_id, func.sum(StockHold.quantity)).where(
        StockHold.material_id.in_(ids), active_holds(now)
    )
    if order_id is not None:
        held_query = held_query.where(or_(StockHold.order_id != order_id, StockHold.hold_type == "firm"))
    held = dict((await session.execute(held_query.group_by(StockHold.material_id))).all())
    return stock, held


def stock_warnings(material: Material, stock: Decimal, now: datetime, warning_days: float) -> list[str]:
    messages = []
    if stock < 0:
        messages.append(f"{material.code}: stock is negative ({stock}).")
    if material.last_counted_at is None:
        messages.append(f"{material.code}: no stock count is recorded.")
    elif material.last_counted_at < now - timedelta(days=warning_days):
        messages.append(f"{material.code}: last stock count is older than {warning_days:g} days.")
    return messages


async def requirements(session: AsyncSession, items: list[tuple[UUID, Decimal]]) -> dict[UUID, Decimal]:
    quantities: dict[UUID, Decimal] = defaultdict(Decimal)
    for part_id, quantity in items:
        quantities[part_id] += quantity
    rows = await session.scalars(select(BomLine).where(BomLine.part_id.in_(quantities)))
    needed: dict[UUID, Decimal] = defaultdict(Decimal)
    for row in rows:
        needed[row.material_id] += quantities[row.part_id] * row.quantity_per_part * (1 + row.scrap_rate)
    return {
        material_id: quantity.quantize(Decimal("0.001"), rounding=ROUND_CEILING)
        for material_id, quantity in needed.items()
        if quantity > 0
    }


async def order_requirements(session: AsyncSession, order_id: UUID) -> dict[UUID, Decimal]:
    if design := await design_for_order(session, order_id):
        return design_requirements(design)
    rows = await session.scalars(select(OrderLine).where(OrderLine.order_id == order_id))
    items = []
    for row in rows:
        if row.part_id is None or row.quantity <= 0:
            raise ValueError(f"Order line {row.line_number} needs a verified part and quantity")
        items.append((row.part_id, row.quantity))
    if not items:
        raise ValueError("Order has no lines to reserve")
    return await requirements(session, items)


async def order_holds(session: AsyncSession, order_id: UUID) -> list[StockHold]:
    return list(
        await session.scalars(
            select(StockHold)
            .where(StockHold.order_id == order_id)
            .order_by(StockHold.material_id, StockHold.id)
            .execution_options(populate_existing=True)
        )
    )


async def lock_order(session: AsyncSession, order_id: UUID, *, open_only: bool = False) -> Order:
    order = await session.get(Order, order_id, with_for_update=True, populate_existing=True)
    if order is None:
        raise ValueError("Order not found")
    if open_only and order.status in CLOSED_ORDER_STATES:
        # A late task must not reserve stock for an order that was cancelled or closed meanwhile.
        raise ValueError(f"Order is {order.status}; no stock is reserved for it")
    return order


def not_ordered(needs: list[MaterialNeed]) -> list[MaterialNeed]:
    """Short materials that no sent purchase of this order covers yet."""
    return [need for need in needs if need.short > need.on_the_way]


def start_after(ready: date, needs: list[MaterialNeed]) -> date:
    """First day work can start. A delivery can come late in the day, so work starts the day after it."""
    if ready == UNKNOWN_READY_DATE or not any(need.short > 0 for need in needs):
        return ready
    return ready + timedelta(days=1)


@dataclass
class Forecast:
    needs: list[MaterialNeed]
    warnings: list[str]
    suppliers: dict[UUID, SupplierItem]
    today: date

    @property
    def ready_date(self) -> date:
        arrivals = [need.arrives for need in self.needs if need.short > 0]
        if any(arrival is None for arrival in arrivals):
            return UNKNOWN_READY_DATE
        return max((arrival for arrival in arrivals if arrival is not None), default=self.today)

    @property
    def start_date(self) -> date:
        return start_after(self.ready_date, self.needs)

    @property
    def shortages(self) -> list[Shortage]:
        return [
            Shortage(material_id=need.material_id, short_qty=need.short, arrives=need.arrives)
            for need in self.needs
            if need.short > 0
        ]


async def subtract_issued(session: AsyncSession, required: dict[UUID, dict[UUID, Decimal]]) -> None:
    """Reduce warehouse demand by net issues for the same order and material only."""
    rows = await session.execute(
        select(StockMovement.order_id, StockMovement.material_id, func.sum(StockMovement.quantity))
        .where(
            StockMovement.order_id.in_(required),
            StockMovement.movement_type.in_(("issue", "return")),
        )
        .group_by(StockMovement.order_id, StockMovement.material_id)
    )
    for order_id, material_id, balance in rows:
        needs = required[order_id]
        if material_id in needs and balance < ZERO:
            needs[material_id] = max(ZERO, needs[material_id] + balance)
    # Once the material was taken out of stock, nothing is left to reserve, even if it was under the BOM.
    for order_id in await session.scalars(
        select(Order.id).where(Order.id.in_(required), Order.material_recorded_at.is_not(None))
    ):
        required[order_id].clear()


@dataclass
class Incoming:
    """A purchase that was sent to the supplier and has not arrived yet."""

    order_id: UUID | None  # None: ordered for stock, any order can use it
    quantity: Decimal
    arrives: date


async def incoming_purchases(session: AsyncSession, material_ids, today: date) -> dict[UUID, list[Incoming]]:
    """Sent purchases per material: on the date the supplier gave, else the sent date plus the lead time."""
    rows = await session.execute(
        select(PurchaseRequest, SupplierItem.lead_time_days)
        .outerjoin(SupplierItem, (SupplierItem.supplier_id == PurchaseRequest.supplier_id)
                   & (SupplierItem.material_id == PurchaseRequest.material_id) & (SupplierItem.lead_time_days >= 0))
        .where(PurchaseRequest.material_id.in_(material_ids), PurchaseRequest.status == "sent")
    )
    incoming: dict[UUID, list[Incoming]] = defaultdict(list)
    for row, lead_time in rows:
        arrives = row.expected_on
        if arrives is None and lead_time is not None:
            sent_on = (row.sent_at or row.created_at).astimezone(ZoneInfo(settings.app_timezone)).date()
            arrives = sent_on + timedelta(days=lead_time)
        if arrives is not None:
            # An overdue delivery is not here yet, so tomorrow is the earliest it can be used.
            incoming[row.material_id].append(
                Incoming(row.order_id, row.quantity, arrives if arrives >= today else today + timedelta(days=1)))
    return incoming


def arrival_date(short: Decimal, incoming: list[Incoming], order_id: UUID | None, today: date,
                 supplier: SupplierItem | None) -> date | None:
    """When the whole shortage is covered: by purchases on the way first, then by a new order placed today."""
    usable = [item for item in incoming if item.order_id is None or item.order_id == order_id]
    latest = None
    for item in sorted(usable, key=lambda item: (item.order_id is None, item.arrives)):
        latest = max(latest or item.arrives, item.arrives)
        short -= item.quantity
        if short <= 0:
            return latest
    if supplier is None:
        return None
    new_order = today + timedelta(days=supplier.lead_time_days)
    return max(latest or new_order, new_order)


async def forecast(
    session: AsyncSession,
    needed: dict[UUID, Decimal],
    *,
    order_id: UUID | None = None,
    now: datetime | None = None,
) -> Forecast:
    now = now or datetime.now(UTC)
    today = now.astimezone(ZoneInfo(settings.app_timezone)).date()
    config = await effective_settings(session)
    materials = await load_materials(session, needed)
    stock, held = await balances(session, needed, now, order_id)
    if order_id:
        needed = needed.copy()  # Keep gross BOM quantities for costing.
        await subtract_issued(session, {order_id: needed})
    own_holds = await order_holds(session, order_id) if order_id else []
    own: dict[UUID, Decimal] = defaultdict(Decimal)
    firm: dict[UUID, Decimal] = defaultdict(Decimal)
    for hold in own_holds:
        if hold.hold_type == "firm":
            firm[hold.material_id] += hold.quantity
            own[hold.material_id] += hold.quantity
        elif hold.expires_at is not None and hold.expires_at > now:
            own[hold.material_id] += hold.quantity

    rows = await session.scalars(
        select(SupplierItem)
        .where(SupplierItem.material_id.in_(needed), SupplierItem.lead_time_days >= 0)
        .order_by(SupplierItem.lead_time_days, SupplierItem.supplier_id)
    )
    suppliers: dict[UUID, SupplierItem] = {}
    for row in rows:
        suppliers.setdefault(row.material_id, row)
    incoming = await incoming_purchases(session, needed, today)
    behind = {}
    if any(firm.values()):
        active = await session.scalars(select(StockHold).where(StockHold.material_id.in_(needed), active_holds(now)))
        behind = await holds_behind(session, list(active), stock)

    needs, warnings = [], []
    for material in sorted(materials, key=lambda row: row.code):
        available = max(stock.get(material.id, ZERO) - held.get(material.id, ZERO) + firm[material.id]
                        + behind.get((order_id, material.id), ZERO), ZERO)
        need, messages = material_need(material, needed[material.id], stock.get(material.id, ZERO), available,
                                       own[material.id], suppliers.get(material.id), now, config['stock_count_warning_days'],
                                       incoming=incoming[material.id], order_id=order_id)
        needs.append(need)
        warnings.extend(messages)
    return Forecast(needs, warnings, suppliers, today)


async def check_and_hold(
    session: AsyncSession, order_id: UUID, task_id: UUID | None = None
) -> CheckAndHoldResult:
    await lock_order(session, order_id, open_only=True)
    if task_id is not None:
        previous = await session.scalar(
            select(AuditLog)
            .where(
                AuditLog.agent == "material",
                AuditLog.action == "check_and_hold",
                AuditLog.entity_id == str(order_id),
                AuditLog.after["task_id"].as_string() == str(task_id),
            )
            .limit(1)
        )
        if previous is not None:
            return CheckAndHoldResult.model_validate(previous.after["result"])

    needed = await order_requirements(session, order_id)
    existing = await order_holds(session, order_id)
    await load_materials(session, set(needed) | {hold.material_id for hold in existing}, lock=True)
    existing = await order_holds(session, order_id)
    now = datetime.now(UTC)
    current = await forecast(session, needed, order_id=order_id, now=now)
    config = await effective_settings(session)
    expiration = now + timedelta(hours=config["hold_expiry_hours"])
    firm: dict[UUID, Decimal] = defaultdict(Decimal)
    temporary: dict[UUID, StockHold] = {}
    for hold in existing:
        if hold.hold_type == "firm":
            firm[hold.material_id] += hold.quantity
        else:
            if hold.material_id in temporary:
                await session.delete(hold)
            else:
                temporary[hold.material_id] = hold

    holds = [hold for hold in existing if hold.hold_type == "firm"]
    for need in current.needs:
        reserved = max(need.needed - need.short - firm.get(need.material_id, ZERO), ZERO)
        hold = temporary.pop(need.material_id, None)
        if reserved:
            if hold is None:
                hold = StockHold(material_id=need.material_id, order_id=order_id, hold_type="temporary")
                session.add(hold)
            hold.quantity, hold.expires_at = reserved, expiration
            holds.append(hold)
        elif hold is not None:
            await session.delete(hold)
    for hold in temporary.values():
        await session.delete(hold)

    await session.flush()
    result = CheckAndHoldResult(
        material_ready_date=current.ready_date if current.ready_date != UNKNOWN_READY_DATE else None,
        shortages=current.shortages,
        hold_ids=[hold.id for hold in holds],
        hold_expires_at=expiration if any(hold.hold_type == "temporary" for hold in holds) else None,
        data_warnings=current.warnings,
    )
    await write_audit(
        session,
        "material",
        "check_and_hold",
        "orders",
        order_id,
        None,
        {
            "task_id": str(task_id) if task_id else None,
            "result": result.model_dump(mode="json"),
        },
    )
    return result


async def latest_check(session: AsyncSession, order_id: UUID) -> CheckAndHoldResult | None:
    entry = await session.scalar(
        select(AuditLog)
        .where(
            AuditLog.agent == "material",
            AuditLog.action == "check_and_hold",
            AuditLog.entity_id == str(order_id),
        )
        .order_by(AuditLog.created_at.desc(), AuditLog.id.desc())
        .limit(1)
    )
    return CheckAndHoldResult.model_validate(entry.after["result"]) if entry else None


async def recheck_holds(session: AsyncSession, order_id: UUID) -> RecheckResult:
    now = datetime.now(UTC)
    previous = await latest_check(session, order_id)
    current = await forecast(session, await order_requirements(session, order_id), order_id=order_id, now=now)
    holds = await order_holds(session, order_id)
    active = {
        hold.id for hold in holds if hold.hold_type == "firm" or hold.expires_at and hold.expires_at > now
    }
    changes = []
    if previous is None:
        changes.append("No previous material check is recorded.")
    else:
        if set(previous.hold_ids) - active and any(n.held < n.needed for n in current.needs):
            changes.append("One or more material holds expired or were released.")
        original = {item.material_id: item for item in previous.shortages}
        for shortage in current.shortages:
            was = original.get(shortage.material_id)
            if (
                was is None
                or shortage.short_qty > was.short_qty
                or (was.arrives is not None and (shortage.arrives is None or shortage.arrives > was.arrives))
            ):
                changes.append(f"Material {shortage.material_id} has less stock or a later arrival.")
    result = RecheckResult(valid=not changes, changes=changes)
    await write_audit(
        session, "material", "recheck_holds", "orders", order_id, None, result.model_dump(mode="json")
    )
    return result


async def confirm_holds(session: AsyncSession, order_id: UUID) -> None:
    await lock_order(session, order_id, open_only=True)
    holds = await order_holds(session, order_id)
    needed = await order_requirements(session, order_id)
    await load_materials(session, set(needed) | {hold.material_id for hold in holds}, lock=True)
    holds = await order_holds(session, order_id)
    check = await recheck_holds(session, order_id)
    if not check.valid:
        raise ValueError("; ".join(check.changes))
    # Recheck preserves expiry/shortage validation; reserve restored stock under the same material locks.
    refreshed = await check_and_hold(session, order_id)
    if refreshed.shortages:
        run = await session.scalar(select(WorkflowRun).where(WorkflowRun.order_id == order_id))
        meta = (run.attempts or {}) if run else {}
        if run and (approved_design(run) or meta.get("dfm_needed") is False):
            # The plan may wait for material, but machine time is booked only once that material is ordered.
            booking = run.state in ("RECHECKING", "WAITING_APPROVAL")
            if not meta.get("material_incoming") or (
                booking and not_ordered((await material_status(session, order_id)).needs)
            ):
                raise ValueError("Required materials are no longer fully available.")
    await make_holds_firm(session, order_id)


async def hold_arrived(session: AsyncSession, order_id: UUID) -> None:
    """Material came in for an order that waits for it: keep it for this order before another order takes it."""
    await check_and_hold(session, order_id)
    await make_holds_firm(session, order_id)


async def make_holds_firm(session: AsyncSession, order_id: UUID) -> None:
    for hold in await order_holds(session, order_id):
        if hold.hold_type == "temporary":
            hold.hold_type, hold.expires_at = "firm", None
            await write_audit(
                session,
                "material",
                "confirm_hold",
                "stock_holds",
                hold.id,
                {"hold_type": "temporary"},
                {"hold_type": "firm"},
            )


async def release_holds(session: AsyncSession, order_id: UUID) -> None:
    await lock_order(session, order_id)
    existing = await order_holds(session, order_id)
    await load_materials(session, {hold.material_id for hold in existing}, lock=True)
    for hold in await order_holds(session, order_id):
        await session.delete(hold)
        await write_audit(
            session,
            "material",
            "release_hold",
            "stock_holds",
            hold.id,
            {"order_id": str(order_id), "quantity": str(hold.quantity)},
            None,
        )


async def expire_holds(session: AsyncSession) -> int:
    now = datetime.now(UTC)
    expired = (StockHold.hold_type == "temporary", StockHold.expires_at <= now)
    material_ids = list(await session.scalars(select(StockHold.material_id).where(*expired).distinct()))
    await load_materials(session, material_ids, lock=True)
    holds = list(
        await session.scalars(select(StockHold).where(*expired, StockHold.material_id.in_(material_ids)))
    )
    for hold in holds:
        await session.delete(hold)
        await write_audit(
            session,
            "material",
            "expire_hold",
            "stock_holds",
            hold.id,
            {"order_id": str(hold.order_id), "quantity": str(hold.quantity)},
            None,
        )
    return len(holds)


async def create_purchase_requests(session: AsyncSession, order_id: UUID) -> CreatePurchaseRequestsResult:
    order = await lock_order(session, order_id, open_only=True)
    report = await forecast(session, await order_requirements(session, order_id), order_id=order_id)
    requests = list(
        await session.scalars(
            select(PurchaseRequest)
            .where(PurchaseRequest.order_id == order_id, PurchaseRequest.status.in_(("draft", "sent")))
            .order_by(PurchaseRequest.created_at, PurchaseRequest.id)
        )
    )
    short = [need for need in report.needs if need.short > 0]
    stock, _ = await balances(session, [need.material_id for need in short], datetime.now(UTC))
    for need in short:
        ordered = sum((row.quantity for row in requests if row.material_id == need.material_id), ZERO)
        if ordered >= need.short:
            continue
        supplier = report.suppliers.get(need.material_id)
        requests.append(await draft_purchase(
            session, need.material_id, need.short - ordered, supplier, order=order,
            reason=PurchaseReason(
                kind="order", needed=need.needed, stock=stock.get(need.material_id, ZERO),
                usable=need.needed - need.short, already_ordered=ordered,
                lead_time_days=supplier.lead_time_days if supplier else None,
            ),
        ))
    return CreatePurchaseRequestsResult(purchase_request_ids=[row.id for row in requests])


async def draft_purchase(session: AsyncSession, material_id: UUID, quantity: Decimal, supplier: SupplierItem | None, *,
                         reason: PurchaseReason, order: Order | None = None) -> PurchaseRequest:
    """A purchase for a person to approve. The numbers behind it are kept with it, as they were at this moment."""
    row = PurchaseRequest(
        order_id=order.id if order else None,
        material_id=material_id,
        supplier_id=supplier.supplier_id if supplier else None,
        quantity=quantity,
        needed_by=order.due_date if order else None,
        status="draft",
    )
    session.add(row)
    await session.flush()
    await write_audit(
        session,
        "material",
        "create",
        "purchase_requests",
        row.id,
        None,
        {"order_id": str(order.id) if order else None, "quantity": str(quantity),
         "reason": reason.model_dump(mode="json")},
    )
    return row


async def reorder_low_stock(session: AsyncSession) -> list[PurchaseRequest]:
    """Draft a purchase for each material whose free stock is below its minimum. A person still approves it.

    One open stock purchase per material at a time, and none for a week after a person cancelled one."""
    now = datetime.now(UTC)
    waiting = select(PurchaseRequest.material_id).where(
        PurchaseRequest.order_id.is_(None),
        or_(PurchaseRequest.status.in_(("draft", "sent")),
            (PurchaseRequest.status == "cancelled") & (PurchaseRequest.updated_at > now - CANCELLED_REORDER_PAUSE)),
    )
    watched = list(await session.scalars(
        select(Material).where(Material.min_stock > 0, Material.id.not_in(waiting)).order_by(Material.code)))
    stock, held = await balances(session, [material.id for material in watched], now)
    materials = [material for material in watched
                 if stock.get(material.id, ZERO) - held.get(material.id, ZERO) < material.min_stock]
    if not materials:
        return []
    suppliers: dict[UUID, SupplierItem] = {}
    for item in await session.scalars(
        select(SupplierItem)
        .where(SupplierItem.material_id.in_([material.id for material in materials]), SupplierItem.lead_time_days >= 0)
        .order_by(SupplierItem.lead_time_days, SupplierItem.supplier_id)
    ):
        suppliers.setdefault(item.material_id, item)
    drafts = []
    for material in materials:
        on_hand = stock.get(material.id, ZERO)
        # Reservations above the stock are the orders' own shortage; they get their own purchase.
        free = max(on_hand - held.get(material.id, ZERO), ZERO)
        supplier = suppliers.get(material.id)
        drafts.append(await draft_purchase(
            session, material.id, material.min_stock - free, supplier,
            reason=PurchaseReason(kind="low_stock", needed=material.min_stock, stock=on_hand, usable=free,
                                  lead_time_days=supplier.lead_time_days if supplier else None),
        ))
    await notify_once(
        session,
        await alert_users(session, "materials.view"),
        "purchase_drafted",
        "Purchase drafted for low stock",
        "Below minimum: " + "; ".join(
            f"{material.code} has {max(stock.get(material.id, ZERO) - held.get(material.id, ZERO), ZERO).normalize():f} "
            f"free, minimum {material.min_stock.normalize():f} {material.unit}" for material in materials) + ".",
        "/materials?tab=shortages",
        dedupe_key=f"low_stock:{drafts[0].id}",
        actionable=True,
    )
    return drafts


async def material_status(session: AsyncSession, order_id: UUID) -> MaterialStatusOut:
    now = datetime.now(UTC)
    holds = await order_holds(session, order_id)
    expires = [
        hold.expires_at
        for hold in holds
        if hold.hold_type == "temporary" and hold.expires_at is not None and hold.expires_at > now
    ]
    report = await forecast(session, await order_requirements(session, order_id), order_id=order_id, now=now)
    return MaterialStatusOut(
        material_ready_date=report.ready_date if report.ready_date != UNKNOWN_READY_DATE else None,
        hold_expires_at=min(expires, default=None),
        needs=report.needs,
        data_warnings=report.warnings,
    )


async def huddle_facts(session: AsyncSession, order_ids: list[UUID]) -> dict[str, list[str]]:
    """Per order: what is short and when it arrives, or that everything is held. Rules only."""
    facts = {}
    for order_id in order_ids:
        try:
            status = await material_status(session, order_id)
        except ValueError as error:  # e.g. an order with no lines yet
            facts[str(order_id)] = [str(error)]
            continue
        lines = []
        for need in status.needs:
            if need.short > 0:
                arrives = f"arrives {need.arrives:%d %b}" if need.arrives else "no arrival date"
                lines.append(f"{need.material_code} short {need.short.normalize():f} {need.unit}, {arrives}")
        if status.needs and not lines:
            lines.append("all material is in stock or held")
        if not status.needs:
            lines.append("no material needs recorded")
        if status.material_ready_date:
            lines.append(f"material ready {status.material_ready_date:%d %b}")
        facts[str(order_id)] = lines
    return facts


def material_need(material, needed, stock, available, held, supplier, now, warning_days, *, incoming, order_id):
    today = now.astimezone(ZoneInfo(settings.app_timezone)).date()
    short = max(needed - available, ZERO)
    warnings = stock_warnings(material, stock, now, warning_days)
    arrives = arrival_date(short, incoming, order_id, today, supplier) if short else None
    if short and arrives is None:
        warnings.append(f'{material.code}: there is no supplier lead time for this shortage.')
    own_purchases = sum((item.quantity for item in incoming if item.order_id == order_id), ZERO) if order_id else ZERO
    return MaterialNeed(material_id=material.id, material_code=material.code, material_name=material.name,
        unit=material.unit, needed=needed, available=available, held=held, short=short,
        on_the_way=min(short, own_purchases),
        arrives=arrives,
        last_counted_at=material.last_counted_at), warnings


async def planned_material(session, order_ids) -> dict[UUID, dict[UUID, Decimal]]:
    """What each order needs by its design or bill of materials, before anything was issued."""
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
    for run in await session.scalars(select(WorkflowRun).where(WorkflowRun.order_id.in_(order_ids))):
        if design := approved_design(run):
            required[run.order_id] = design_requirements(design)
    return required


async def material_statuses(session, order_ids, now=None):
    """Fresh page-sized inventory projection: a fixed number of queries, including competing holds."""
    now = now or datetime.now(UTC)
    if not order_ids:
        return {}
    today = now.astimezone(ZoneInfo(settings.app_timezone)).date()
    required = await planned_material(session, order_ids)
    await subtract_issued(session, required)
    ids = {key for needs in required.values() for key in needs}
    materials = list(await session.scalars(select(Material).where(Material.id.in_(ids)).order_by(Material.code)))
    stock = dict((await session.execute(select(StockMovement.material_id, func.sum(StockMovement.quantity))
                 .where(StockMovement.material_id.in_(ids)).group_by(StockMovement.material_id))).all())
    holds = list(await session.scalars(select(StockHold).where(StockHold.material_id.in_(ids), active_holds(now))))
    suppliers = {}
    for supplier in await session.scalars(select(SupplierItem).where(SupplierItem.material_id.in_(ids),
            SupplierItem.lead_time_days >= 0).order_by(SupplierItem.lead_time_days, SupplierItem.supplier_id)):
        suppliers.setdefault(supplier.material_id, supplier)
    incoming = await incoming_purchases(session, ids, today)
    config = await effective_settings(session)
    total, own, expires = defaultdict(Decimal), defaultdict(Decimal), defaultdict(list)
    for hold in holds:
        total[hold.material_id] += hold.quantity
        own[hold.order_id, hold.material_id] += hold.quantity
        if hold.hold_type != 'firm' and hold.expires_at:
            expires[hold.order_id].append(hold.expires_at)
    behind = await holds_behind(session, holds, stock)
    result = {}
    for order_id in order_ids:
        needs, warnings = [], []
        for material in materials:
            needed = required[order_id].get(material.id)
            if needed is None:
                continue
            available = max(stock.get(material.id, Decimal(0)) - total[material.id]
                            + own[order_id, material.id] + behind.get((order_id, material.id), ZERO), Decimal(0))
            need, messages = material_need(material, needed, stock.get(material.id, ZERO), available,
                own[order_id, material.id], suppliers.get(material.id), now, config['stock_count_warning_days'],
                incoming=incoming[material.id], order_id=order_id)
            needs.append(need)
            warnings.extend(messages)
        arrivals = [need.arrives for need in needs if need.short > 0]
        ready = None if any(day is None for day in arrivals) else max(arrivals, default=today)
        result[order_id] = MaterialStatusOut(material_ready_date=ready,
            hold_expires_at=min(expires[order_id], default=None), needs=needs, data_warnings=warnings)
    return result
