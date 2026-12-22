"""PO conversations are tied to a saved order record."""

from datetime import UTC, datetime

from sqlalchemy import func, or_, select, text
from sqlalchemy.dialects.postgresql import insert

from app.core.permissions import has
from app.models import ChatEntry, ChatReadState, ChatThread, Customer
from app.orchestrator.outbox import emit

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


def thread_changed(session, thread, *, deleted=False):
    emit(
        session, "event.chat.thread_changed",
        {"thread_id": thread.id, "owner_id": thread.owner_id, "owner_role": thread.owner_role,
         **({"deleted": True} if deleted else {})},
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
    query = select(ChatThread).where(ChatThread.order_id == order.id)
    return await session.scalar(query.with_for_update() if lock else query)


async def record_po(session, order, previous=None):
    if previous is not None:
        await record_po(session, previous)
    if not po_identity(order):
        return None
    await session.execute(
        insert(ChatThread).values(customer_id=order.customer_id, po_key=f"order:{order.id}",
                                  order_id=order.id, title=order.po_number)
        .on_conflict_do_nothing(index_elements=[ChatThread.order_id])
    )
    thread = await po_thread(session, order, lock=True)
    exists = await session.scalar(
        select(ChatEntry.id).where(ChatEntry.thread_id == thread.id,
                                   ChatEntry.kind.in_(("po_received", "po_revision"))).limit(1)
    )
    if exists:
        return thread
    customer = await session.get(Customer, order.customer_id)
    session.add(
        ChatEntry(
            thread_id=thread.id, kind="po_received", position=next_position(thread), status="complete",
            order_id=order.id, event_key="po_received", created_at=order.created_at,
            details={"po": order.po_number, "customer": customer.name, "revision": order.po_revision,
                     "order": order.order_number, "due_date": order.due_date.isoformat() if order.due_date else None},
        )
    )
    thread_changed(session, thread)
    return thread


async def record_po_update(session, order, kind):
    thread = await record_po(session, order)
    if not thread or await session.scalar(
        select(ChatEntry.id).where(ChatEntry.thread_id == thread.id, ChatEntry.event_key == kind)
    ):
        return
    session.add(
        ChatEntry(thread_id=thread.id, kind=kind, position=next_position(thread),
                  status="complete", order_id=order.id, event_key=kind, created_at=datetime.now(UTC))
    )
    thread_changed(session, thread)
