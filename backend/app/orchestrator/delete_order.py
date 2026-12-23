"""Delete a completed order for good. Runs in the caller's transaction; the caller commits.

Most of an order's rows go with it (ON DELETE CASCADE). This module looks after the rest: records that
must outlive the order lose only their link to it, and other orders keep their machine time.
"""

from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, or_, select, update

from app.agents.planning.service import serialize_writes
from app.core.audit import write_audit
from app.models import (
    ActionProposal,
    Approval,
    ChatEntry,
    ChatThread,
    Customer,
    CustomerMessage,
    MachineEvent,
    Notification,
    Order,
    OutboundEmail,
    PlanOption,
    PurchaseRequest,
    ScheduleSlot,
    SourceDocument,
    StockMovement,
)

from .chat_threads import thread_changed
from .outbox import emit
from .workflow import lock_order


async def delete_chats(session, order_id):
    threads = list(await session.scalars(
        select(ChatThread).where(or_(ChatThread.order_id == order_id, ChatThread.private_key == str(order_id)))
        .order_by(ChatThread.id).with_for_update()
    ))
    busy = await session.scalar(select(ChatEntry.id).where(
        or_(ChatEntry.order_id == order_id, ChatEntry.thread_id.in_([thread.id for thread in threads])),
        ChatEntry.status.in_(("queued", "running")),
    ).limit(1))
    if busy:
        raise ValueError("Wait for Ping to finish answering about this order, then delete it.")
    for thread in threads:
        thread_changed(session, thread, deleted=True)
    await session.execute(delete(ChatThread).where(ChatThread.id.in_([thread.id for thread in threads])))
    await session.execute(update(ChatEntry).where(ChatEntry.order_id == order_id).values(order_id=None))


async def delete_emails(session, order_id):
    """The copies in Gmail stay. An email that is going out at this moment must first reach its end state."""
    emails = list(await session.scalars(
        select(OutboundEmail).where(OutboundEmail.order_id == order_id).with_for_update()
    ))
    just_now = datetime.now(UTC) - timedelta(minutes=2)
    if any(email.status == "sending" and email.sending_at and email.sending_at > just_now for email in emails):
        raise ValueError("An email for this order is still being sent. Try again in a few minutes.")
    await session.execute(delete(OutboundEmail).where(OutboundEmail.order_id == order_id))
    return [email.id for email in emails]


async def delete_completed_order(session, user, order_id) -> str | None:
    """Returns the stored file of an uploaded PO, to remove from disk after the commit."""
    await serialize_writes(session)  # no plan may lock or move machine time meanwhile
    order = await lock_order(session, order_id)
    if order is None:
        raise LookupError("Order not found")
    if order.status != "COMPLETED":
        raise ValueError("Only a completed order can be deleted.")

    await delete_chats(session, order.id)
    email_ids = await delete_emails(session, order.id)
    await session.execute(
        update(ActionProposal)
        .where(ActionProposal.target_id.in_([order.id, *email_ids]), ActionProposal.status == "pending")
        .values(status="stale", result={"reason": "The order was deleted."})
    )

    # Stock is the sum of its movements, so these rows stay. Their reference still names the order.
    for record in (StockMovement, PurchaseRequest, MachineEvent):
        await session.execute(update(record).where(record.order_id == order.id).values(order_id=None))
    await session.execute(update(Order).where(Order.previous_order_id == order.id).values(previous_order_id=None))

    # This order's plan may have moved other orders. Their machine time points at that plan and must stay.
    options = select(PlanOption.id).where(PlanOption.order_id == order.id)
    for record, column in (
        (ScheduleSlot, ScheduleSlot.plan_option_id),
        (Approval, Approval.chosen_option_id),
        (CustomerMessage, CustomerMessage.plan_option_id),
    ):
        await session.execute(
            update(record).where(column.in_(options), record.order_id != order.id).values({column.key: None})
        )
    await session.execute(delete(Notification).where(Notification.link.startswith(f"/orders/{order.id}")))

    customer = await session.get(Customer, order.customer_id) if order.customer_id else None
    await write_audit(session, user, "delete_order", "orders", order.id, {
        "order_number": order.order_number, "customer": customer.name if customer else None,
        "po_number": order.po_number, "status": order.status, "completed_at": str(order.completed_at),
    })
    # Every open screen reads its lists again.
    emit(session, "event.order.state_changed",
         dict(order_id=order.id, from_state=order.status, to_state=order.status))

    document = await session.get(SourceDocument, order.source_document_id) if order.source_document_id else None
    await session.execute(delete(Order).where(Order.id == order.id))

    # A PO that came by email stays with its email on the Mail page.
    if document is None or document.email_message_id:
        return None
    if await session.scalar(select(Order.id).where(Order.source_document_id == document.id).limit(1)):
        return None
    await session.delete(document)
    return document.file_path
