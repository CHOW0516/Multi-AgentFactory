"""One database-backed Master Sheet row per order, projected from saved stage records."""

from collections import Counter, defaultdict
from datetime import UTC, date, datetime
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy import case, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.orders import customer_hint
from app.core.db import get_session
from app.core.permissions import has, require
from app.models import Approval, Customer, Order, OrderLine, PurchaseRequest, User
from app.orchestrator.design import approved_design
from app.orchestrator.progress import load_facts
from app.schemas.api import MaterialNeed, Page

router = APIRouter(tags=["orders"])

# Sorting by status follows the work from first to last; closed orders come at the end.
STATUS_ORDER = (
    "SENDER_REVIEW", "RECEIVED", "EXTRACTED", "NEEDS_FIELD_CHECK", "WAITING_CUSTOMER", "DESIGNING",
    "VERIFIED", "MATERIALS_WAITING", "MATERIAL_CHECKED", "PLANNED", "SCHEDULE_BLOCKED", "REPLAN_NEEDED",
    "WAITING_APPROVAL", "RECHECKING", "CONFIRMED", "REPLY_DRAFTED", "CUSTOMER_REPLIED", "IN_PRODUCTION",
    "FAILED", "COMPLETED", "DECLINED", "REJECTED", "CANCELLED", "NOT_PO",
)
SORT_VALUES = {
    "order": func.lower(Order.order_number),
    "customer": func.lower(Customer.name),
    "po": func.lower(Order.po_number),
    # The sheet shows the first line's part and the quantity of all lines together.
    "part": select(func.lower(OrderLine.part_number_text)).where(OrderLine.order_id == Order.id)
    .order_by(OrderLine.line_number, OrderLine.id).limit(1).correlate(Order).scalar_subquery(),
    "quantity": select(func.sum(OrderLine.quantity)).where(OrderLine.order_id == Order.id)
    .correlate(Order).scalar_subquery(),
    "due": Order.due_date,
    "status": case({status: position for position, status in enumerate(STATUS_ORDER)},
                   value=Order.status, else_=len(STATUS_ORDER)),
}


class MasterLine(BaseModel):
    line_number: int
    part: str | None
    revision: str | None
    quantity: str


class MasterRecord(BaseModel):
    order_id: UUID
    order_number: str
    po_number: str | None
    po_document_id: UUID | None
    customer: str | None
    customer_hint: str | None = None
    status: str
    due_date: date | None
    lines: list[MasterLine]
    design_method: Literal["new_dfm", "reused_design", "reuse_selected", "new_dfm_pending", "legacy_dfm", "not_recorded"]
    drawing_id: UUID | None
    drawing_revision: str | None
    source_order_id: UUID | None
    design_recorded_at: datetime | None
    materials: list[MaterialNeed]
    purchase_requests: list[str]
    plan_count: int
    approval_status: str | None
    reply_status: str | None
    production_slots: int
    production_slots_done: int
    issues: list[str]


@router.get("/master-sheet", response_model=Page[MasterRecord])
async def master_sheet(
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("orders.view")),
    page: int = Query(1, ge=1),
    page_size: int = Query(25, ge=1, le=100),
    search: str = Query("", max_length=120),
    sort: Literal["order", "customer", "po", "part", "quantity", "due", "status"] | None = None,
    descending: bool = False,
):
    query = select(Order, Customer.name, customer_hint(user).label("hint")).outerjoin(Customer, Customer.id == Order.customer_id)
    if term := search.strip():
        query = query.where(or_(*(column.icontains(term, autoescape=True)
                                  for column in (Order.order_number, Order.po_number, Customer.name, customer_hint(user)))))
    total = await session.scalar(select(func.count()).select_from(query.subquery()))
    if sort:
        value = SORT_VALUES[sort]
        query = query.order_by((value.desc() if descending else value.asc()).nulls_last())  # empty cells always last
    rows = (await session.execute(query.order_by(Order.created_at.desc(), Order.id)
                                  .offset((page - 1) * page_size).limit(page_size))).all()
    ids = [order.id for order, *_ in rows]
    now = datetime.now(UTC)
    facts = await load_facts(session, [order for order, *_ in rows], now)
    lines, requests, decisions = defaultdict(list), defaultdict(list), {}
    for line in await session.scalars(select(OrderLine).where(OrderLine.order_id.in_(ids))
                                     .order_by(OrderLine.line_number, OrderLine.id)):
        lines[line.order_id].append(MasterLine(line_number=line.line_number, part=line.part_number_text,
                                               revision=line.revision_text, quantity=str(line.quantity)))
    for item in await session.scalars(select(PurchaseRequest).where(PurchaseRequest.order_id.in_(ids))
                                     .order_by(PurchaseRequest.created_at, PurchaseRequest.id)):
        requests[item.order_id].append(item.status)
    for approval in await session.scalars(select(Approval).where(Approval.order_id.in_(ids))
                                         .order_by(Approval.created_at.desc(), Approval.id.desc())):
        decisions.setdefault(approval.order_id, approval.status)
    records = []
    for order, customer, hint in rows:
        fact = facts[order.id]
        design = approved_design(fact.run) or {}
        record = fact.meta.get("design_record") or {}
        selection = fact.meta.get("reuse_selection") or {}
        if record:
            method = record["method"]
        elif selection:
            method = "reuse_selected"
        elif design:
            method = "legacy_dfm"
        elif (fact.meta.get("reuse_decision") or {}).get("reuse") is False or fact.meta.get("reuse_unverified"):
            method = "new_dfm_pending"
        else:
            method = "not_recorded"
        issues = []
        if any(count > 1 for count in Counter(line.line_number for line in lines[order.id]).values()):
            issues.append("Duplicate order line numbers.")
        active_holds = Counter((hold.material_id, hold.hold_type) for hold in fact.holds
                               if hold.hold_type == "firm" or hold.expires_at and hold.expires_at > now)
        if any(count > 1 for count in active_holds.values()):
            issues.append("Duplicate active holds for a material.")
        if record and (not design.get("drawing_id") or not design.get("drawing_revision")):
            issues.append("Design record is missing a drawing or revision.")
        records.append(MasterRecord(
            order_id=order.id, order_number=order.order_number, po_number=order.po_number,
            po_document_id=order.source_document_id if has(user, "prices.view") else None,
            customer=customer, customer_hint=hint, status=order.status, due_date=order.due_date, lines=lines[order.id],
            design_method=method, drawing_id=design.get("drawing_id") or selection.get("drawing_id"),
            drawing_revision=design.get("drawing_revision") or selection.get("revision") or None,
            source_order_id=record.get("source_order_id") or selection.get("source_order_id"),
            design_recorded_at=record.get("recorded_at"),
            materials=fact.material.needs, purchase_requests=requests[order.id], plan_count=len(fact.options),
            approval_status=decisions.get(order.id), reply_status=fact.message.status if fact.message else None,
            production_slots=len(fact.slots), production_slots_done=sum(
                # Cancellation closes machine time even when the batch is unfinished.
                (slot.status == "done" and order.status != "CANCELLED")
                or (count is not None and count >= slot.quantity)
                for slot, count in fact.slots
            ),
            issues=issues,
        ))
    return Page(items=records, total=total or 0, page=page, page_size=page_size)
