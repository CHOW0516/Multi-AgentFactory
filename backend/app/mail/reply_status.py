"""Shared completion path for interactive and delayed customer reply confirmations."""

from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import write_audit
from app.models import CustomerMessage, Order, User
from app.orchestrator import workflow


async def latest_reply_id(session, order_id):
    return await session.scalar(
        select(CustomerMessage.id).where(CustomerMessage.order_id == order_id)
        .order_by(CustomerMessage.created_at.desc(), CustomerMessage.id).limit(1)
    )


async def record_reply_sent(session: AsyncSession, order: Order, message: CustomerMessage, user: User, status: str):
    if message.status != "draft":
        return
    before = {"status": message.status, "order_status": order.status}
    message.status, message.sent_by, message.sent_at = status, user.id, datetime.now(UTC)
    # Only the workflow changes order status. A confirmation reply moves the order on; a decline or
    # counter-offer reply does not (the order stays DECLINED or WAITING_CUSTOMER).
    current = await latest_reply_id(session, order.id)
    run = await workflow.find_run(session, order.id)
    if current == message.id and order.status == "REPLY_DRAFTED" and run is not None and run.state == "REPLY_DRAFTED":
        await workflow.transition(session, order, run, "CUSTOMER_REPLIED")
    await write_audit(
        session, user, "mark_sent", "customer_messages", message.id, before,
        {"status": message.status, "order_status": order.status, "order_id": str(order.id)},
    )
