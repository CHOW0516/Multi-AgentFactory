"""Customer replies to counter-offers, read by the Order agent (app/agents/order/replies.py).

Sales confirms what the agent read: accept or reject moves the order on exactly like the
"Customer accepted / rejected" buttons; ignore only closes the reply.
"""

from datetime import UTC, datetime
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.orders import locked_run
from app.core.audit import write_audit
from app.core.db import get_session
from app.core.permissions import require, require_all
from app.models import CustomerReply, User
from app.orchestrator import workflow
from app.schemas.api import CustomerReplyHandleIn, CustomerReplyOut

router = APIRouter(tags=["customer replies"])

DONE = {"accept": "accepted", "reject": "rejected", "ignore": "ignored"}


@router.get("/orders/{order_id}/customer-replies", response_model=list[CustomerReplyOut])
async def list_replies(
    order_id: UUID,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require_all("orders.view", "prices.view")),
):
    """Newest first."""
    return list(
        await session.scalars(
            select(CustomerReply)
            .where(CustomerReply.order_id == order_id)
            .order_by(CustomerReply.created_at.desc(), CustomerReply.id)
        )
    )


@router.post("/customer-replies/{reply_id}/handle", response_model=CustomerReplyOut)
async def handle_reply(
    reply_id: UUID,
    body: CustomerReplyHandleIn,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("orders.review")),
):
    reply = await session.get(CustomerReply, reply_id)
    if reply is None:
        raise HTTPException(404, "Reply not found")
    order, run = await locked_run(session, reply.order_id)
    await session.refresh(reply, with_for_update=True)
    if reply.status != "open":
        raise HTTPException(409, "This reply was already handled")
    if body.action != "ignore":
        comment = f"Customer reply: {reply.quote}" if reply.quote else "Customer rejected by email."
        try:
            await workflow.customer_answer(session, order, run, body.action == "accept", comment)
        except ValueError as error:
            raise HTTPException(409, str(error)) from error
    reply.status, reply.handled_by, reply.handled_at = DONE[body.action], user.id, datetime.now(UTC)
    await write_audit(
        session,
        user,
        "customer_reply",
        "customer_replies",
        reply.id,
        {"status": "open"},
        {"status": reply.status, "verdict": reply.verdict, "order_id": str(order.id)},
    )
    await session.commit()
    return reply
