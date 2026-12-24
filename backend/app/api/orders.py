"""Order intake, field review, and approval-pack reads."""

import asyncio
import json
from datetime import UTC, date, datetime
from hashlib import sha256
from pathlib import Path
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query, Response, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import String, and_, case, func, literal, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.material.service import material_status, start_after
from app.agents.order.confirmation import confirmation_pdf, confirmation_state, file_name
from app.agents.order.documents import ensure_document
from app.agents.order.events import flush_events, stage_event
from app.agents.order.extraction import (
    add_customer,
    add_customer_for_review,
    explain_blocking,
    link_previous,
    lock_new_customers,
    match_customer,
    new_customer_email,
    reconcile,
)
from app.agents.order.intake import (
    DOCUMENT_TYPES,
    MAX_DOCUMENT_BYTES,
    Attachment,
    document_path,
    store_documents,
    write_attachment,
)
from app.api.master_data import get_or_404
from app.core.audit import write_audit
from app.core.config import settings
from app.core.db import get_session
from app.core.permissions import has, require, require_all
from app.llm import ContextTooLarge, DailyCostLimitReached, LlmRefused, LlmUnavailable
from app.llm.client import LlmTruncated
from app.mail.content import signature_ok
from app.mail.reply_status import record_reply_sent
from app.models import (
    CLOSED_ORDER_STATES,
    AuditLog,
    Customer,
    CustomerMessage,
    ExtractedField,
    Order,
    OrderLine,
    PlanOption,
    SourceDocument,
    User,
    WorkflowRun,
)
from app.orchestrator import workflow
from app.orchestrator.delete_order import delete_completed_order
from app.orchestrator.design import (
    DesignPlan,
    SaveDesign,
    drawing_documents,
    find_reusable_designs,
    order_lines,
    read_design,
    record_design_handoff,
    reusable_plan,
    save_design,
    verify_drawing,
)
from app.orchestrator.progress import LABELS, OUTCOMES, STATE_STAGE, order_progress, summarize
from app.orchestrator.stated_material import StatedMaterials, read_drawing, save_reading, stated_materials
from app.schemas.api import (
    CustomerMessageOut,
    CustomerOut,
    DesignMatch,
    ExtractedFieldOut,
    FieldCorrection,
    MaterialStatusOut,
    OrderDetail,
    OrderLineOut,
    OrderSummary,
    Page,
    PlanOptionOut,
    StageSummary,
)

router = APIRouter(tags=["orders"])
CLOSED = ("COMPLETED", "REJECTED", "DECLINED", "FAILED", "CANCELLED")


def risk_expression():
    today = datetime.now(ZoneInfo(settings.app_timezone)).date()
    return func.coalesce(
        and_(
            Order.due_date.is_not(None),
            Order.status.not_in(CLOSED),
            or_(Order.promised_date > Order.due_date, Order.due_date < today),
        ),
        False,
    )


def customer_hint(user: User):
    """Who an order is from while no customer is matched: the name read from the PO, else the email's sender.
    Text from outside that nobody has verified: for people to read, never for the AI or for matching."""
    if not has(user, "orders.view"):
        return literal(None, String)
    printed = (
        select(func.coalesce(ExtractedField.corrected_value, ExtractedField.value))
        .where(ExtractedField.order_id == Order.id, ExtractedField.field_name == "customer_name")
        .limit(1).correlate(Order).scalar_subquery()
    )
    sender = (
        select(SourceDocument.email_from).where(SourceDocument.id == Order.source_document_id)
        .correlate(Order).scalar_subquery()
    )
    return case((Order.customer_id.is_(None), func.coalesce(func.nullif(func.trim(printed), ""), sender)), else_=None)


def summary(row: Order, customer_name: str | None, late: bool, stage=None, hint: str | None = None) -> OrderSummary:
    return OrderSummary(
        stage=stage or StageSummary(current_stage=None if row.status in OUTCOMES else STATE_STAGE.get(row.status),
                                   state="failed" if row.status == "FAILED" else "done" if row.status in OUTCOMES else "active",
                                   label=LABELS.get(STATE_STAGE.get(row.status), row.status), blocker=None),
        id=row.id,
        order_number=row.order_number,
        customer_id=row.customer_id,
        customer_name=customer_name,
        customer_hint=hint,
        po_number=row.po_number,
        status=row.status,
        due_date=row.due_date,
        promised_date=row.promised_date,
        late_risk=late,
        created_at=row.created_at,
    )


@router.get("/orders", response_model=Page[OrderSummary])
async def list_orders(
    status: str | None = None,
    customer_id: UUID | None = None,
    due_from: date | None = None,
    due_to: date | None = None,
    late_risk: bool | None = None,
    search: str = Query("", max_length=300),
    through_id: UUID | None = None,
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200),
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("orders.view", "materials.view")),
):
    if due_from is not None and due_to is not None and due_from > due_to:
        raise HTTPException(422, "Due date range is reversed")
    risk = risk_expression()
    filters = []
    if status is not None:
        filters.append(Order.status == status)
    if customer_id is not None:
        filters.append(Order.customer_id == customer_id)
    if due_from is not None:
        filters.append(Order.due_date >= due_from)
    if due_to is not None:
        filters.append(Order.due_date <= due_to)
    if late_risk is not None:
        filters.append(risk == late_risk)
    if search.strip():
        term = search.strip()
        filters.append(or_(Order.order_number.icontains(term, autoescape=True),
                           Order.po_number.icontains(term, autoescape=True),
                           customer_hint(user).icontains(term, autoescape=True),
                           Order.customer_id.in_(select(Customer.id).where(Customer.name.icontains(term, autoescape=True)))))
    if through_id is not None:
        # Later pages must not shift if intake has since inserted newer orders.
        anchor = await session.get(Order, through_id)
        if anchor is None:
            raise HTTPException(409, "The order list changed. Refresh it before continuing.")
        filters.append(or_(Order.created_at < anchor.created_at,
                           and_(Order.created_at == anchor.created_at, Order.id >= anchor.id)))
    total = await session.scalar(select(func.count()).select_from(Order).where(*filters))
    rows = await session.execute(
        select(Order, Customer.name, risk, customer_hint(user))
        .outerjoin(Customer, Customer.id == Order.customer_id)
        .where(*filters)
        .order_by(Order.created_at.desc(), Order.id)
        .offset((page - 1) * page_size)
        .limit(page_size)
    )
    rows = rows.all()
    # Summary cards never consume the per-user action list. Resolve actions on detail reads only.
    progress = await order_progress(session, [order for order, *_ in rows])
    return Page[OrderSummary](
        items=[summary(order, name, late, summarize(progress[order.id]), hint) for order, name, late, hint in rows],
        total=total,
        page=page,
        page_size=page_size,
    )


@router.post("/orders/upload", response_model=OrderSummary, status_code=201)
async def upload_order(file: UploadFile, user: User = Depends(require("orders.review"))):
    try:
        name = Path((file.filename or "").replace("\\", "/")).name[-300:]
        attachment = Attachment(name, await file.read(MAX_DOCUMENT_BYTES + 1))
        if attachment.suffix not in DOCUMENT_TYPES:
            raise ValueError(f"Unsupported PO file type: {attachment.suffix[:20]}")
        # The same check as email attachments: a small .docx or .xlsx can unpack to gigabytes.
        if not await asyncio.to_thread(signature_ok, attachment):
            raise ValueError("The file is empty, larger than 20 MB, damaged, or not the type its name says")
        (order,) = await store_documents([attachment], user=user)
    except ValueError as error:
        raise HTTPException(422, str(error)) from error
    finally:
        await file.close()
    return summary(order, None, False)


@router.get("/orders/{order_id}", response_model=OrderDetail)
async def order_detail(
    order_id: UUID,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("orders.view", "materials.view")),
):
    row = (
        await session.execute(
            select(Order, Customer.name, risk_expression(), customer_hint(user))
            .outerjoin(Customer, Customer.id == Order.customer_id)
            .where(Order.id == order_id)
        )
    ).first()
    if row is None:
        raise HTTPException(404, "Order not found")
    order, name, late, hint = row
    lines = list(
        await session.scalars(
            select(OrderLine)
            .where(OrderLine.order_id == order.id)
            .order_by(OrderLine.line_number, OrderLine.id)
        )
    )
    can_see_prices = has(user, "prices.view")
    progress = (await order_progress(session, [order], user))[order.id]
    return OrderDetail(
        progress=progress,
        **summary(order, name, late, summarize(progress), hint).model_dump(),
        po_revision=order.po_revision,
        delivery_address=order.delivery_address,
        notes=order.notes if can_see_prices else None,
        quotation_id=order.quotation_id if can_see_prices else None,
        source_document_id=order.source_document_id if can_see_prices else None,
        lines=[
            OrderLineOut.model_validate(line).model_copy(update={"unit_price": None})
            if not can_see_prices
            else OrderLineOut.model_validate(line)
            for line in lines
        ],
    )


@router.get("/orders/{order_id}/document")
async def download_document(
    order_id: UUID,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require_all("orders.view", "prices.view")),
):
    order = await get_or_404(session, Order, order_id)
    document = (
        await session.get(SourceDocument, order.source_document_id) if order.source_document_id else None
    )
    return await document_response(document)


async def document_response(document):
    if document is None:
        raise HTTPException(404, "Order document not found")
    try:
        path = await ensure_document(document)
    except FileNotFoundError as error:
        raise HTTPException(404, "Original file unavailable. Check the connected Gmail account or upload the original PO.") from error
    except ValueError as error:
        raise HTTPException(404, "Order document not found") from error
    return FileResponse(
        path, media_type=document.mime_type, filename=document.file_name, content_disposition_type="inline"
    )


class OrderAttachment(BaseModel):
    id: UUID
    name: str
    mime_type: str


async def related_documents(session, order_id, *, include_email, document_id=None):
    order = await get_or_404(session, Order, order_id)
    run = await workflow.find_run(session, order_id)
    return await drawing_documents(session, order, run, include_email=include_email, document_id=document_id)


@router.get("/orders/{order_id}/design/drawings", response_model=list[OrderAttachment])
async def order_attachments(
    order_id: UUID,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("orders.view")),
):
    return [
        OrderAttachment(id=row.id, name=row.file_name, mime_type=row.mime_type)
        for row in await related_documents(session, order_id, include_email=has(user, "prices.view"))
    ]


@router.get("/orders/{order_id}/design/drawings/{document_id}")
async def download_order_attachment(
    order_id: UUID,
    document_id: UUID,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("orders.view")),
):
    documents = await related_documents(
        session, order_id, include_email=has(user, "prices.view"), document_id=document_id,
    )
    return await document_response(documents[0] if documents else None)


@router.post("/orders/{order_id}/design/drawings", response_model=OrderAttachment, status_code=201)
async def upload_drawing(
    order_id: UUID,
    file: UploadFile,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("master_data.manage", "approvals.decide")),
):
    try:
        name = Path((file.filename or "").replace("\\", "/")).name[-300:]
        attachment = Attachment(name, await file.read(MAX_DOCUMENT_BYTES + 1))
    finally:
        await file.close()
    if (
        attachment.suffix not in {".pdf", ".png", ".jpg", ".jpeg"}
        or not 0 < len(attachment.content) <= MAX_DOCUMENT_BYTES
        or not await asyncio.to_thread(signature_ok, attachment)
    ):
        raise HTTPException(422, "Upload a valid PDF, PNG, or JPEG drawing up to 20 MB.")
    order, run = await locked_run(session, order_id)
    if order.status != "DESIGNING" or run.state != "DESIGNING":
        raise HTTPException(409, "Drawings can be uploaded while the order is in Designing (DFM).")
    if (run.attempts or {}).get("reuse_candidates") or (run.attempts or {}).get("reuse_selection"):
        raise HTTPException(409, "Choose to start a new DFM before uploading drawings.")
    digest = await asyncio.to_thread(lambda: sha256(attachment.content).hexdigest())
    meta = run.attempts or {}
    existing = dict(meta.get("design_upload_hashes", {}))
    previous_id = existing.get(digest)
    if previous_id:
        previous = await session.get(SourceDocument, UUID(previous_id))
        if await verify_drawing(previous, digest):
            return OrderAttachment(id=previous.id, name=previous.file_name, mime_type=previous.mime_type)
    identifier = uuid4()
    stored = f"{identifier.hex}{attachment.suffix}"
    path = document_path(stored)
    await asyncio.to_thread(write_attachment, path, attachment.content)
    try:
        session.add(SourceDocument(
            id=identifier, file_path=stored, file_name=name, mime_type=DOCUMENT_TYPES[attachment.suffix],
            file_content=attachment.content,
            uploaded_by=user.id,
        ))
        existing[digest] = str(identifier)
        files = [identifier for identifier in meta.get("design_documents", []) if identifier != previous_id]
        workflow.update(run, design_documents=[*files, identifier], design_upload_hashes=existing)
        if meta.get("missing_design_file") and not meta.get("reuse_decision"):
            await session.flush()
            if await workflow.refresh_design_matches(session, order, run):
                workflow.emit(session, "event.order.state_changed",
                              dict(order_id=order.id, from_state=run.state, to_state=run.state))
        await write_audit(session, user, "upload_drawing", "orders", order.id,
                          after={"document_id": str(identifier), "file_name": name})
        await session.commit()
    except Exception:
        await asyncio.to_thread(path.unlink, missing_ok=True)
        raise
    return OrderAttachment(id=identifier, name=name, mime_type=DOCUMENT_TYPES[attachment.suffix])


async def field_rows(session: AsyncSession, order_id: UUID) -> list[ExtractedField]:
    return list(
        await session.scalars(
            select(ExtractedField)
            .where(ExtractedField.order_id == order_id)
            .order_by(ExtractedField.created_at, ExtractedField.field_name)
        )
    )


@router.get("/orders/{order_id}/fields", response_model=list[ExtractedFieldOut])
async def get_fields(
    order_id: UUID,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require_all("orders.view", "prices.view")),
):
    await get_or_404(session, Order, order_id)
    return await field_rows(session, order_id)


async def review_order(session: AsyncSession, order_id: UUID) -> Order:
    order = await session.get(Order, order_id, with_for_update={"key_share": True})
    if order is None:
        raise HTTPException(404, "Order not found")
    if order.status != "NEEDS_FIELD_CHECK":
        raise HTTPException(409, "This order is not open for field review")
    return order


async def review_audit(session: AsyncSession, order_id: UUID) -> AuditLog | None:
    return await session.scalar(
        select(AuditLog)
        .where(
            AuditLog.action == "confirm_fields",
            AuditLog.entity == "orders",
            AuditLog.entity_id == str(order_id),
        )
        .order_by(AuditLog.created_at.desc())
        .limit(1)
    )


@router.patch("/orders/{order_id}/fields", response_model=list[ExtractedFieldOut])
async def patch_fields(
    order_id: UUID,
    corrections: list[FieldCorrection],
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("orders.review")),
):
    await review_order(session, order_id)
    if await review_audit(session, order_id):
        raise HTTPException(409, "The field review has already been confirmed")
    rows = await field_rows(session, order_id)
    await apply_corrections(session, rows, corrections, user)
    await session.commit()
    return rows


class FieldReview(BaseModel):
    reviewed: dict[str, tuple[str | None, str | None, bool]]
    corrections: list[FieldCorrection]


def field_snapshot(rows):
    return {str(row.id): [row.value, row.corrected_value, row.needs_check] for row in rows}


async def field_revision(session, order_id):
    # Proposal previews need a change detector, not a second copy of sensitive PO values.
    snapshot = field_snapshot(await field_rows(session, order_id))
    return sha256(json.dumps(snapshot, sort_keys=True).encode()).hexdigest()


async def apply_corrections(session, rows, corrections, user):
    by_id = {row.id: row for row in rows}
    if len({patch.field_id for patch in corrections}) != len(corrections):
        raise HTTPException(422, "Each field may be corrected only once per request")
    for patch in corrections:
        row = by_id.get(patch.field_id)
        if row is None or not row.needs_check:
            raise HTTPException(422, "Only flagged fields on this order can be corrected")
        before = {"corrected_value": row.corrected_value}
        row.corrected_value, row.corrected_by = patch.corrected_value.strip(), user.id
        await write_audit(
            session,
            user,
            "correct",
            "extracted_fields",
            row.id,
            before,
            {"corrected_value": row.corrected_value, "field_name": row.field_name},
        )


async def confirm_field_review(
    session: AsyncSession, order_id: UUID, user: User, *, review: FieldReview | None = None, legacy: bool = False
) -> Order:
    """Confirm the field check without committing (used by the button and by Ping's confirm card)."""
    order = await session.get(Order, order_id, with_for_update={"key_share": True})
    if order is None:
        raise HTTPException(404, "Order not found")
    prior = await review_audit(session, order_id)
    if prior and review is not None:
        raise HTTPException(409, "Another reviewer already confirmed these fields. Refresh the order.")
    if not prior:
        await review_order(session, order_id)
        await add_customer_for_review(order_id)
        rows = await field_rows(session, order_id)
        if review is not None:
            if field_snapshot(rows) != review.model_dump(mode="json")["reviewed"]:
                raise HTTPException(409, "Fields changed since you reviewed them. Check the refreshed values.")
            await apply_corrections(session, rows, review.corrections, user)
        elif legacy and any(row.corrected_by is not None for row in rows):
            raise HTTPException(409, "Update the desktop app to confirm corrected fields in one review.")
        reconciled = await reconcile(session, order, rows, review=True)
        if reconciled.blocking:
            raise HTTPException(422, "Cannot confirm yet. " + "; ".join(explain_blocking(reconciled.blocking)))
        lines = {
            row.line_number: row
            for row in await session.scalars(select(OrderLine).where(OrderLine.order_id == order_id))
        }
        for new in reconciled.lines:
            old = lines.get(new.line_number)
            if old is None:
                session.add(new)
            else:
                for field in ("part_id", "part_number_text", "revision_text", "quantity", "unit_price"):
                    setattr(old, field, getattr(new, field))
        for row in rows:
            row.needs_check = False
        await link_previous(session, order)
        await stage_event(session, order.id, "event.order.fields_corrected", from_agent="api")
        await write_audit(
            session,
            user,
            "confirm_fields",
            "orders",
            order.id,
            None,
            {"field_ids": [str(row.id) for row in rows]},
        )
    return order


@router.post("/orders/{order_id}/fields/review", response_model=OrderSummary)
async def review_fields(
    order_id: UUID,
    review: FieldReview,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("orders.review")),
):
    order = await confirm_field_review(session, order_id, user, review=review)
    return await finish_field_review(session, order)


class NewCustomer(BaseModel):
    name: str = Field(min_length=1, max_length=200)


@router.post("/orders/{order_id}/new-customer", response_model=CustomerOut, status_code=201)
async def add_new_customer(
    order_id: UUID,
    body: NewCustomer,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("orders.review")),
):
    """Add the customer a PO names, when it is not in the system yet. Confirm fields then finds it by name."""
    order = await review_order(session, order_id)
    name = body.name.strip()
    if not name:
        raise HTTPException(422, "The customer name is empty")
    # Two people pressing the button at once must not add the customer twice.
    await lock_new_customers(session)
    same_name = await session.scalar(select(Customer.id).where(func.lower(func.trim(Customer.name)) == name.lower()).limit(1))
    if same_name or await match_customer(session, name):
        raise HTTPException(409, f"{name} is already a customer. Type its customer code instead.")
    # With the sender's address on file, the next PO from this customer is known.
    document = await session.get(SourceDocument, order.source_document_id) if order.source_document_id else None
    email = await new_customer_email(session, document.email_from) if document else None
    customer = await add_customer(session, name, source="po_review", actor=user, email=email)
    await session.commit()
    return customer


@router.post("/orders/{order_id}/fields/confirm", response_model=OrderSummary)
async def confirm_fields(
    order_id: UUID,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("orders.review")),
):
    order = await confirm_field_review(session, order_id, user, legacy=True)
    return await finish_field_review(session, order)


async def finish_field_review(session, order):
    order_id = order.id
    customer = await session.get(Customer, order.customer_id) if order.customer_id else None
    await session.commit()
    await flush_events(order_id, retry=True)
    late = bool(
        order.due_date
        and order.due_date < datetime.now(ZoneInfo(settings.app_timezone)).date()
        and order.status not in CLOSED
    )
    return summary(order, customer.name if customer else None, late)


class DesignReuseDecision(BaseModel):
    reuse: bool
    drawing_id: UUID | None = None
    source_order_id: UUID | None = None


async def offered_design(session, order, meta, drawing_id, source_order_id):
    if not drawing_id or not source_order_id:
        return None
    candidates = meta.get("reuse_candidates") or []
    if not any(item["drawing_id"] == str(drawing_id) and item["source_order_id"] == str(source_order_id)
               for item in candidates):
        candidates = await find_reusable_designs(session, order)
    return next((item for item in candidates
                 if item["drawing_id"] == str(drawing_id) and item["source_order_id"] == str(source_order_id)), None)


@router.get("/orders/{order_id}/design/reuse/matches", response_model=list[DesignMatch])
async def previous_design_matches(
    order_id: UUID,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("orders.review", "approvals.decide", "master_data.manage")),
):
    order = await get_or_404(session, Order, order_id)
    run = await workflow.find_run(session, order_id)
    if not run or order.status != "DESIGNING" or run.state != "DESIGNING":
        return []
    return await find_reusable_designs(session, order)


@router.get("/orders/{order_id}/design/reuse/drawing")
async def preview_design_reuse(
    order_id: UUID,
    drawing_id: UUID,
    source_order_id: UUID,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("orders.view")),
):
    order = await get_or_404(session, Order, order_id)
    run = await workflow.find_run(session, order_id)
    if not run or order.status != "DESIGNING" or run.state != "DESIGNING":
        return await document_response(None)
    candidate = await offered_design(session, order, run.attempts or {}, drawing_id, source_order_id)
    resolved = await reusable_plan(session, order, candidate) if candidate else None
    return await document_response(resolved[1] if resolved else None)


@router.post("/orders/{order_id}/design/reuse", response_model=OrderSummary)
async def decide_design_reuse(
    order_id: UUID,
    body: DesignReuseDecision,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("orders.review", "approvals.decide", "master_data.manage")),
):
    order, run = await locked_run(session, order_id)
    meta = run.attempts or {}
    decision = body.model_dump(mode="json")
    selection = meta.get("reuse_selection")
    completed_reuse = (meta.get("design_record") or {}).get("method") == "reused_design"
    if meta.get("reuse_decision") == decision and (not body.reuse or selection or completed_reuse):
        return summary(order, None, False)
    if order.status != "DESIGNING" or run.state != order.status or not (body.reuse or meta.get("reuse_candidates") or selection):
        raise HTTPException(409, "This order is no longer waiting for a design reuse decision.")
    candidate = await offered_design(session, order, meta, body.drawing_id, body.source_order_id)
    if body.reuse and not candidate:
        raise HTTPException(409, "Select the exact drawing and source order from the available matches.")
    resolved = await reusable_plan(session, order, candidate) if body.reuse else None
    run.next_timeout_at = None
    previous_draft = None if selection else meta.get("design_draft")
    workflow.update(run, reuse_decision=decision, reuse_candidates=[], reuse_selection=candidate if resolved else None,
                    design_draft=resolved[0] if resolved else previous_draft, reuse_unverified=body.reuse and not resolved)
    if resolved:
        await write_audit(session, user, "select_design_reuse", "orders", order.id, after=candidate)
    else:
        previous = candidate or selection or {}
        await write_audit(session, user, "decline_design_reuse", "orders", order.id,
                          after={"drawing_id": previous.get("drawing_id"), "revision": previous.get("revision"),
                                 "reason": "unverified" if body.reuse else "declined"})
    workflow.emit(session, "event.order.state_changed", dict(order_id=order.id, from_state=run.state, to_state=run.state))
    await session.commit()
    return summary(order, None, False)


@router.post("/orders/{order_id}/design/reuse/complete", response_model=OrderSummary)
async def complete_design_reuse(
    order_id: UUID,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("orders.review", "approvals.decide", "master_data.manage")),
):
    order, run = await locked_run(session, order_id)
    meta = run.attempts or {}
    if (meta.get("design_record") or {}).get("method") == "reused_design":
        return summary(order, None, False)
    candidate = meta.get("reuse_selection")
    if not candidate or order.status != "DESIGNING" or run.state != order.status:
        raise HTTPException(409, "There is no selected design to finish reviewing.")
    resolved = await reusable_plan(session, order, candidate)
    if resolved:
        await record_design_handoff(session, order, run, user, resolved[0], method="reused_design",
                                    digest=resolved[2], source_order_id=candidate["source_order_id"])
    else:
        workflow.update(run, reuse_selection=None, design_draft=None, reuse_unverified=True)
        await write_audit(session, user, "decline_design_reuse", "orders", order.id,
                          after=candidate | {"reason": "unverified"})
        workflow.emit(session, "event.order.state_changed", dict(order_id=order.id, from_state=run.state, to_state=run.state))
    await session.commit()
    return summary(order, None, False)


@router.get("/orders/{order_id}/design", response_model=DesignPlan | None)
async def get_design(
    order_id: UUID,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("orders.view")),
):
    order = await session.get(Order, order_id)
    if order is None:
        raise HTTPException(404, "Order not found")
    return await read_design(session, order, await workflow.find_run(session, order_id))


async def reviewed_drawing(session, order_id: UUID, user: User, drawing_id: UUID) -> tuple[SourceDocument, str]:
    documents = await related_documents(
        session, order_id, include_email=has(user, "prices.view"), document_id=drawing_id,
    )
    digest = await verify_drawing(documents[0] if documents else None)
    if not digest:
        raise HTTPException(404, "The selected drawing is unavailable. Upload it again.")
    return documents[0], digest


@router.get("/orders/{order_id}/design/stated-materials", response_model=StatedMaterials)
async def get_stated_materials(
    order_id: UUID,
    drawing_id: UUID | None = None,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("orders.view")),
):
    """The material the PO states, or else the selected drawing when it was read before. No AI call."""
    await get_or_404(session, Order, order_id)
    digest = (await reviewed_drawing(session, order_id, user, drawing_id))[1] if drawing_id else None
    return await stated_materials(session, order_id, await order_lines(session, order_id), digest)


@router.post("/orders/{order_id}/design/drawings/{document_id}/read-material", response_model=StatedMaterials)
async def read_drawing_material(
    order_id: UUID,
    document_id: UUID,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("master_data.manage", "approvals.decide")),
):
    """Read the material from the drawing with AI, only when the PO leaves it out and the file was not read before."""
    order = await get_or_404(session, Order, order_id)
    if order.status != "DESIGNING":
        raise HTTPException(409, "This order is no longer in Designing (DFM).")
    document, digest = await reviewed_drawing(session, order_id, user, document_id)
    lines = await order_lines(session, order_id)
    stated = await stated_materials(session, order_id, lines, digest)
    if not stated.needs_drawing or stated.drawing_read:
        return stated
    await session.commit()  # no transaction stays open while the AI reads
    try:
        reading = await read_drawing(document, order_id)
    except DailyCostLimitReached as error:
        raise HTTPException(503, "The daily AI limit is reached. Enter the material by hand.") from error
    except (ContextTooLarge, LlmRefused, LlmTruncated, LlmUnavailable, OSError, ValueError) as error:
        raise HTTPException(503, "The drawing could not be read. Try again, or enter the material by hand.") from error
    await save_reading(session, user, order_id, document_id, digest, reading)
    await session.commit()
    return await stated_materials(session, order_id, await order_lines(session, order_id), digest)


@router.patch("/orders/{order_id}/design", response_model=DesignPlan)
async def update_design(
    order_id: UUID,
    body: SaveDesign,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("master_data.manage", "approvals.decide")),
):
    order, run = await locked_run(session, order_id)
    result = await save_design(session, order, run, body, user)
    await session.commit()
    return result


@router.post("/orders/{order_id}/schedule-replan", response_model=OrderSummary)
async def retry_schedule(
    order_id: UUID,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("approvals.decide")),
):
    order = await replan_blocked(session, order_id, user)
    await session.commit()
    return summary(order, None, False)


async def replan_blocked(session: AsyncSession, order_id: UUID, user: User) -> Order:
    """Plan a blocked order again, without committing (used by the order page and by Ping's Re-plan card)."""
    order, run = await locked_run(session, order_id)
    if order.status != "SCHEDULE_BLOCKED" or run.state != "SCHEDULE_BLOCKED":
        raise HTTPException(409, "This order does not have a blocked schedule.")
    workflow.update(run, changes=(run.attempts or {}).get("schedule_blockers"), schedule_blockers=[])
    await workflow.release(session, order, run, "replan")
    await write_audit(session, user, "replan", "orders", order.id)
    return order


@router.get("/orders/{order_id}/plan-options", response_model=list[PlanOptionOut])
async def plan_options(
    order_id: UUID,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require_all("orders.view", "prices.view")),
):
    await get_or_404(session, Order, order_id)
    return list(
        await session.scalars(
            select(PlanOption)
            .where(
                PlanOption.order_id == order_id,
                PlanOption.status != "discarded",
            )
            .order_by(PlanOption.is_recommended.desc(), PlanOption.created_at, PlanOption.option_type)
        )
    )


@router.get("/orders/{order_id}/material-status", response_model=MaterialStatusOut)
async def get_material_status(
    order_id: UUID,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("orders.view")),
):
    await get_or_404(session, Order, order_id)
    try:
        status = await material_status(session, order_id)
    except ValueError:
        return MaterialStatusOut(material_ready_date=None, hold_expires_at=None, needs=[], data_warnings=[])
    if status.material_ready_date and any(need.short > 0 for need in status.needs):
        from app.agents.planning.service import predicted_finish

        status.predicted_finish_date = await predicted_finish(
            session, order_id, start_after(status.material_ready_date, status.needs))
        order = await session.get(Order, order_id)
        status.predicted_late = bool(status.predicted_finish_date and order.due_date
                                     and status.predicted_finish_date > order.due_date)
    return status


class DelayEmailIn(BaseModel):
    request_id: UUID


@router.post("/orders/{order_id}/delay-email")
async def draft_delay_email(
    order_id: UUID,
    body: DelayEmailIn,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require_all("email.draft", "email.send", "email.view")),
):
    """Draft the fixed-wording material delay notice and put it up for one-click approval. Nothing is sent here."""
    from app.agents.planning.service import predicted_finish
    from app.api.action_proposals import describe_proposal, draft
    from app.mail.outbound import delay_body, delay_facts, draft_email, po_email

    order = await get_or_404(session, Order, order_id)
    facts = await delay_facts(session, order)
    finish = await predicted_finish(session, order_id, facts[0]) if facts else None
    if not facts or not finish or finish <= facts[1]:
        raise HTTPException(409, "This order is not predicted to be late because of material.")
    try:
        inbound = await po_email(session, order)  # reply on the customer's PO thread when there is one
        email = await draft_email(session, user, order_id, body.request_id, inbound_id=inbound.id if inbound else None,
                                  body=delay_body(order, facts[0], finish))
        proposal = await draft(session, user, "send_email", {"outbound_id": str(email.id)}, order_id,
                               body.request_id, source="order_page")
    except ValueError as problem:
        raise HTTPException(409, str(problem)) from None
    await session.commit()
    return await describe_proposal(session, proposal)


async def latest_message(session: AsyncSession, order_id: UUID) -> CustomerMessage:
    row = await session.scalar(
        select(CustomerMessage)
        .where(CustomerMessage.order_id == order_id)
        .order_by(CustomerMessage.created_at.desc(), CustomerMessage.id)
        .limit(1)
    )
    if row is None:
        raise HTTPException(404, "No customer message exists for this order")
    return row


@router.get("/orders/{order_id}/customer-message", response_model=CustomerMessageOut)
async def get_customer_message(
    order_id: UUID,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require_all("orders.view", "prices.view")),
):
    from app.mail.outbound import gmail_ready, reply_recipient

    message = await latest_message(session, order_id)
    result = CustomerMessageOut.model_validate(message)
    if message.status == "draft":
        result.confirmation = await confirmation_state(session, message)
        order = await session.get(Order, order_id)
        result.requires_gmail = settings.mail_source == "gmail"
        inbound, result.send_to = await reply_recipient(session, order)
        if result.requires_gmail and inbound:
            result.subject = ("Re: " + inbound.subject).replace("\r", " ").replace("\n", " ")[:300]
        result.can_send_by_gmail = bool(result.send_to) and await gmail_ready(session) and has(user, "email.send")
    return result


@router.get("/orders/{order_id}/customer-message/confirmation")
async def view_confirmation(
    order_id: UUID,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require_all("orders.view", "prices.view")),
):
    order = await get_or_404(session, Order, order_id)
    message = await latest_message(session, order_id)
    content = await confirmation_pdf(session, order, message) if message.status == "draft" else None
    if content is None:
        raise HTTPException(404, "This reply has no order confirmation.")
    return Response(content, media_type="application/pdf", headers={
        "Content-Disposition": f'inline; filename="{file_name(order)}"', "Cache-Control": "no-store"})


class ReplyEdit(BaseModel):
    message_id: UUID
    opening: str
    closing: str


def reply_sections(text: str):
    # Generated replies use a separate paragraph for the reviewed commercial facts.
    sections = text.rsplit("\n\n", 2)
    if len(sections) != 3 or not all(section.strip() for section in sections):
        raise HTTPException(409, "This legacy reply has no separate order facts. Regenerate the draft first.")
    return sections


@router.patch("/orders/{order_id}/customer-message", response_model=CustomerMessageOut)
async def edit_customer_message(
    order_id: UUID, body: ReplyEdit, session: AsyncSession = Depends(get_session),
    user: User = Depends(require_all("orders.view", "prices.view", "email.draft")),
):
    from app.mail.outbound import prior_delivery

    order = await workflow.lock_order(session, order_id)
    if order is None:
        raise HTTPException(404, "Order not found")
    current = await latest_message(session, order_id)
    if current.id != body.message_id or current.status != "draft" or order.status not in (
        "REPLY_DRAFTED", "WAITING_CUSTOMER", "DECLINED"
    ):
        raise HTTPException(409, "The order or draft changed. Refresh before editing.")
    if await prior_delivery(session, current):
        raise HTTPException(409, "Delivery is pending or confirmed. This reply cannot be edited.")
    opening, closing = (s.replace("\r\n", "\n").strip() for s in (body.opening, body.closing))
    if not opening or not closing or "\n\n" in closing or any(
        len(part) > 4000 or "\x00" in part or "\r" in part for part in (opening, closing)
    ):
        raise HTTPException(422, "Use a nonempty opening and one closing paragraph, up to 4000 characters each.")
    _, facts, _ = reply_sections(current.draft_text)
    revised = f"{opening}\n\n{facts}\n\n{closing}"
    if revised != current.draft_text:
        current.status = "superseded"
        revision = CustomerMessage(order_id=order_id, plan_option_id=current.plan_option_id,
                                   subject=current.subject, draft_text=revised, status="draft",
                                   confirmed_date=current.confirmed_date,
                                   created_at=datetime.now(UTC))
        session.add(revision)
        await session.flush()
        await write_audit(session, user, "revise_reply", "customer_messages", revision.id,
                          before={"message_id": str(current.id)}, after={"order_id": str(order_id)})
        await session.commit()
    return await get_customer_message(order_id, session, user)


class ReplyApproval(BaseModel):
    message_id: UUID
    recipient: str | None
    subject: str
    draft_text: str


async def reviewed_reply(session, order, message, approval):
    from app.mail.outbound import reply_recipient

    inbound, recipient = await reply_recipient(session, order)
    subject = message.subject
    if settings.mail_source == "gmail" and inbound:
        subject = ("Re: " + inbound.subject).replace("\r", " ").replace("\n", " ")[:300]
    if approval is None:
        raise HTTPException(409, "Update the desktop app and review the reply before sending.")
    if (approval.message_id, approval.recipient, approval.subject, approval.draft_text) != (
        message.id, recipient, subject, message.draft_text
    ):
        raise HTTPException(409, "The draft or recipient changed. Review the updated reply before sending.")
    return inbound, recipient, subject


@router.post("/orders/{order_id}/customer-message/sent", response_model=CustomerMessageOut)
async def mark_message_sent(
    order_id: UUID,
    approval: ReplyApproval | None = None,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("orders.review")),
):
    order = await workflow.lock_order(session, order_id)
    if order is None:
        raise HTTPException(404, "Order not found")
    message = await latest_message(session, order_id)
    if message.status == "draft":
        if settings.mail_source == "gmail":
            raise HTTPException(409, "Send the approved reply through the shared Gmail mailbox first.")
        from app.mail.outbound import prior_delivery

        if order.status not in ("REPLY_DRAFTED", "WAITING_CUSTOMER", "DECLINED") or await prior_delivery(session, message):
            raise HTTPException(409, "The order changed or Gmail delivery is pending. Refresh before confirming.")
        await reviewed_reply(session, order, message, approval)
        await record_reply_sent(session, order, message, user, "sent_by_sales")
        await session.commit()
    return message


REPLY_STATES = ("REPLY_DRAFTED", "WAITING_CUSTOMER", "DECLINED")


@router.post("/orders/{order_id}/customer-message/send", response_model=CustomerMessageOut)
async def send_message_by_gmail(
    order_id: UUID,
    approval: ReplyApproval | None = None,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require_all("orders.review", "orders.view", "prices.view", "email.view", "email.send")),
):
    """Send the reply to the customer from the shared Gmail, then mark it sent. Never sends twice."""
    return await send_reply_by_gmail(session, user, order_id, approval)


async def send_reply_by_gmail(session: AsyncSession, user: User, order_id: UUID, approval: ReplyApproval | None):
    """Shared by the order page button and Ping's one-tap card. Raises HTTPException with a plain reason."""
    from app.mail.outbound import send_customer_reply

    order = await workflow.lock_order(session, order_id)
    if order is None:
        raise HTTPException(404, "Order not found")
    message = await latest_message(session, order_id)
    if message.status != "draft":
        return message
    if order.status not in REPLY_STATES:
        raise HTTPException(409, "This order has changed. Review the current order before replying.")
    reviewed = await reviewed_reply(session, order, message, approval)
    try:
        email = await send_customer_reply(session, user, order, message, reviewed)
    except ValueError as problem:
        raise HTTPException(409, str(problem)) from problem
    if email.status == "failed":
        await session.commit()
        raise HTTPException(502, f"Gmail did not send it, so nothing reached the customer ({email.last_error}). "
                                 "You can press Send by Gmail again.")
    if email.status != "sent":
        await session.commit()
        raise HTTPException(409, "Gmail did not confirm the send. Look in the Gmail Sent folder; the app will not "
                                 "send it twice. The mailbox sync will check for confirmation automatically.")
    order = await session.get(Order, order_id, with_for_update=True, populate_existing=True)
    message = await session.get(CustomerMessage, message.id, with_for_update=True, populate_existing=True)
    if message.status == "draft":
        await record_reply_sent(session, order, message, user, "sent_by_gmail")
    await session.commit()
    return message


class CancelIn(BaseModel):
    reason: str


class CustomerAnswerIn(BaseModel):
    accepted: bool
    comment: str | None = None


async def locked_run(session: AsyncSession, order_id: UUID) -> tuple[Order, WorkflowRun]:
    order = await workflow.lock_order(session, order_id)
    if order is None:
        raise HTTPException(404, "Order not found")
    run = await workflow.find_run(session, order.id)
    if run is None:
        run = WorkflowRun(order_id=order.id, state=order.status, attempts={})
        session.add(run)
    return order, run


@router.post("/orders/{order_id}/cancel", response_model=OrderSummary)
async def cancel_order(
    order_id: UUID,
    body: CancelIn,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("orders.cancel", "orders.manage")),
):
    """Stop an order and free its stock holds, machine time and draft purchase requests."""
    reason = body.reason.strip()
    if not reason or len(reason) > 500:
        raise HTTPException(422, "Give a reason of 1 to 500 characters")
    order, run = await locked_run(session, order_id)
    if order.status in CLOSED_ORDER_STATES:
        raise HTTPException(409, f"The order is already {order.status}")
    if order.status == "IN_PRODUCTION" and not has(user, "orders.manage"):
        raise HTTPException(403, "Your department cannot cancel an order in production")
    await workflow.cancel(session, order, run, reason)
    await write_audit(session, user, "cancel_order", "orders", order.id, None, {"reason": reason})
    await session.commit()
    return summary(order, None, False)


@router.delete("/orders/{order_id}", status_code=204)
async def delete_order(
    order_id: UUID,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("orders.manage")),
):
    """Delete a completed order for good. Stock totals and the history record of the deletion stay."""
    try:
        file_path = await delete_completed_order(session, user, order_id)
    except LookupError as error:
        raise HTTPException(404, str(error)) from error
    except ValueError as error:
        raise HTTPException(409, str(error)) from error
    await session.commit()
    if file_path:
        await asyncio.to_thread(document_path(file_path).unlink, missing_ok=True)


@router.post("/orders/{order_id}/retry", response_model=OrderSummary)
async def retry_order(
    order_id: UUID,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("orders.manage")),
):
    """Run the failed step of a FAILED order again."""
    order, run = await locked_run(session, order_id)
    try:
        await workflow.retry_failed(session, order, run)
    except ValueError as error:
        raise HTTPException(409, str(error)) from error
    await write_audit(session, user, "retry_order", "orders", order.id, None, {"state": run.state})
    await session.commit()
    return summary(order, None, False)


@router.post("/orders/{order_id}/customer-answer", response_model=OrderSummary)
async def customer_answer(
    order_id: UUID,
    body: CustomerAnswerIn,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("orders.review")),
):
    """Record the customer's answer to a counter-offer (a later delivery date)."""
    order, run = await locked_run(session, order_id)
    try:
        await workflow.customer_answer(session, order, run, body.accepted, body.comment)
    except ValueError as error:
        raise HTTPException(409, str(error)) from error
    await write_audit(
        session,
        user,
        "customer_answer",
        "orders",
        order.id,
        None,
        {"accepted": body.accepted, "comment": body.comment},
    )
    await session.commit()
    return summary(order, None, False)


@router.post("/orders/{order_id}/release-intake", response_model=OrderSummary)
async def release_intake(
    order_id: UUID,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("orders.review")),
):
    """Sales checked a PO email from an unknown sender: let the order agent read it."""
    order = await workflow.lock_order(session, order_id)
    if order is None:
        raise HTTPException(404, "Order not found")
    if order.status != "SENDER_REVIEW":
        raise HTTPException(409, "This order is not waiting for a sender check")
    order.status = "RECEIVED"
    await stage_event(
        session, order.id, "event.order.received", from_agent="api", document_id=order.source_document_id
    )
    await write_audit(session, user, "release_intake", "orders", order.id, None, {"status": "RECEIVED"})
    await session.commit()
    await flush_events(order.id, retry=True)
    return summary(order, None, False)


@router.post("/orders/{order_id}/treat-as-po", response_model=OrderSummary)
async def treat_as_po(
    order_id: UUID,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("orders.review")),
):
    """The email was set aside as "not a PO" by mistake: send it to PO review (or to the order agent)."""
    order = await workflow.lock_order(session, order_id)
    if order is None:
        raise HTTPException(404, "Order not found")
    if order.status != "NOT_PO":
        raise HTTPException(409, "This order is not marked as not a PO")
    run = await workflow.find_run(session, order.id)
    if run is None:  # set aside before the order agent read it
        order.status = "RECEIVED"
        await stage_event(
            session, order.id, "event.order.received", from_agent="api", document_id=order.source_document_id
        )
    else:  # the agent read it and found nothing: sales fills in the fields
        await workflow.transition(session, order, run, "NEEDS_FIELD_CHECK")
    await write_audit(session, user, "treat_as_po", "orders", order.id, {"status": "NOT_PO"}, {"status": order.status})
    await session.commit()
    await flush_events(order.id, retry=True)
    return summary(order, None, False)


@router.post("/orders/not-po-cleanup")
async def not_po_cleanup(session: AsyncSession = Depends(get_session), user: User = Depends(require("settings.manage"))):
    """Move emails that are clearly not purchase orders out of PO review. Nothing is deleted;
    each one can be brought back with "This is a PO, read it"."""
    from app.agents.order.extraction import no_po_found
    from app.agents.order.intake import Attachment, EmailMetadata
    from app.agents.order.po_filter import is_po_email

    rows = (
        await session.execute(
            select(Order, SourceDocument)
            .join(SourceDocument, SourceDocument.id == Order.source_document_id)
            .where(
                Order.status.in_(("SENDER_REVIEW", "RECEIVED", "EXTRACTED", "NEEDS_FIELD_CHECK")),
                SourceDocument.email_message_id.is_not(None),
            )
            .order_by(Order.created_at)
            .with_for_update(of=Order)
        )
    ).all()
    moved = []
    for order, document in rows:
        email = EmailMetadata(document.email_message_id, document.email_from or "", document.email_subject or "",
                              document.email_body or "")
        # The stored file's size is unknown here, so an image counts as a document (the safe side).
        attachment = Attachment(document.file_name, b"x" * 50_000)
        if is_po_email(email, [attachment]) and not await no_po_found(session, order):
            continue
        run = await workflow.find_run(session, order.id)
        before = order.status
        if run is None:
            order.status = "NOT_PO"
        else:
            await workflow.transition(session, order, run, "NOT_PO")
        await write_audit(session, user, "not_po_cleanup", "orders", order.id, {"status": before}, {"status": "NOT_PO"})
        moved.append(order.order_number)
    await session.commit()
    return {"moved": len(moved), "orders": moved}
