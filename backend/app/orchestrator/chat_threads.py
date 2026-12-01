"""Shared PO conversations use the same customer and PO identity as order intake."""

from datetime import UTC, datetime
from hashlib import sha256

from sqlalchemy import func, or_, select, text
from sqlalchemy.dialects.postgresql import insert

from app.core.permissions import has
from app.models import CLOSED_ORDER_STATES, ChatEntry, ChatReadState, ChatThread, Customer, Order
from app.orchestrator.outbox import emit

WAITING_FOR_PO_REVIEW = ("RECEIVED", "SENDER_REVIEW", "EXTRACTED", "NEEDS_FIELD_CHECK", "FAILED")


def thread_access(user):
    private = (ChatThread.owner_id == user.id) & (ChatThread.owner_role == user.role)
    return or_(private, ChatThread.owner_id.is_(None)) if has(user, "assistant.actions") and has(user, "orders.view") else private


async def get_thread(session, user, thread_id, *, lock=False):
    query = select(ChatThread).where(ChatThread.id == thread_id, thread_access(user))
    if lock:
        query = query.with_for_update()
    return await session.scalar(query)


def next_position(thread):
    thread.last_position += 1
    thread.updated_at = datetime.now(UTC)
    return thread.last_position


def thread_changed(session, thread):
    emit(
        session, "event.chat.thread_changed",
        {"thread_id": thread.id, "owner_id": thread.owner_id, "owner_role": thread.owner_role},
    )


async def mark_read(session, user_id, thread_id, position):
    statement = insert(ChatReadState).values(user_id=user_id, thread_id=thread_id, position=position)
    await session.execute(
        statement.on_conflict_do_update(
            index_elements=[ChatReadState.user_id, ChatReadState.thread_id],
            set_={"position": func.greatest(ChatReadState.position, statement.excluded.position)},
        )
    )


async def private_thread(session, user, order=None, *, legacy=False):
    private_key = "legacy" if legacy else str(order.id) if order else None
    thread = ChatThread(
        owner_id=user.id,
        owner_role=user.role,
        private_key=private_key,
        title=order.order_number if order else None,
    )
    if private_key is None:
        session.add(thread)
        await session.flush()
        return thread
    await session.execute(
        insert(ChatThread)
        .values(owner_id=user.id, owner_role=user.role, private_key=private_key, title=thread.title)
        .on_conflict_do_nothing(index_elements=[ChatThread.owner_id, ChatThread.owner_role, ChatThread.private_key])
    )
    return await session.scalar(
        select(ChatThread).where(
            ChatThread.owner_id == user.id, ChatThread.owner_role == user.role,
            ChatThread.private_key == private_key,
        )
    )


def po_identity(order):
    return (order.po_number or "").strip().lower() if order.customer_id else ""


async def lock_po_identity(session, order):
    await session.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
        {"key": f"po-chat:{order.customer_id}:{po_identity(order)}"},
    )


async def po_thread(session, order, *, lock=False):
    key = po_identity(order)
    if not key:
        return None
    query = select(ChatThread).where(ChatThread.customer_id == order.customer_id, ChatThread.po_key == key)
    return await session.scalar(query.with_for_update() if lock else query)


async def record_po(session, order, previous=None):
    """Called under the PO identity lock as part of extraction or field confirmation."""
    thread = await po_thread(session, order, lock=True)
    if thread is None:
        thread = ChatThread(customer_id=order.customer_id, po_key=po_identity(order), title=order.po_number)
        session.add(thread)
        await session.flush()
    customer = await session.get(Customer, order.customer_id)
    for item in (previous, order):
        if item is None:
            continue
        revision = (item.po_revision or "").strip().casefold()
        event_key = sha256(revision.encode()).hexdigest()[:40]
        exists = await session.scalar(
            select(ChatEntry.id).where(ChatEntry.thread_id == thread.id, ChatEntry.event_key == event_key)
        )
        if exists is not None:
            continue
        session.add(
            ChatEntry(
                thread_id=thread.id, kind="po_revision" if thread.last_position else "po_received",
                position=next_position(thread),
                status="complete", order_id=item.id, event_key=event_key,
                details={
                    "po": item.po_number, "customer": customer.name, "revision": item.po_revision,
                    "order": item.order_number, "due_date": item.due_date.isoformat() if item.due_date else None,
                },
            )
        )
        thread_changed(session, thread)
    return thread


async def active_po_order(session, thread):
    # Only orders attached by intake count. A new revision needing review must not replace a live order.
    candidates = (
        select(Order.id)
        .join(ChatEntry, ChatEntry.order_id == Order.id)
        .where(
            ChatEntry.thread_id == thread.id, ChatEntry.event_key.is_not(None),
            Order.customer_id == thread.customer_id, func.lower(func.trim(Order.po_number)) == thread.po_key,
        )
        .order_by(ChatEntry.position.desc())
        .limit(1)
    )
    return await session.scalar(
        candidates.where(Order.status.not_in((*CLOSED_ORDER_STATES, *WAITING_FOR_PO_REVIEW)))
    ) or await session.scalar(candidates)
