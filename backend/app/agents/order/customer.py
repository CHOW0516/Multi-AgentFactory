"""Draft customer wording around facts computed from the selected option."""

import logging
from datetime import UTC, datetime
from decimal import Decimal
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.planning.confidence import promise_date
from app.core.audit import write_audit
from app.models import CustomerMessage, Order, OrderLine, PlanOption, WorkflowRun
from app.schemas.contracts import DraftCustomerReplyResult

logger = logging.getLogger(__name__)

OPENINGS = {
    "confirm": "Thank you for your purchase order.",
    "propose a new date": "Thank you for your purchase order. We have reviewed it against our schedule.",
    "split delivery": "Thank you for your purchase order. To get the parts to you as early as possible, we "
    "propose two deliveries.",
    "decline": "Thank you for your purchase order and for thinking of us.",
}


async def draft_customer_reply(
    session: AsyncSession, order_id: UUID, plan_option_id: UUID | None
) -> DraftCustomerReplyResult:
    order = await session.get(Order, order_id, with_for_update={"key_share": True})
    if order is None:
        raise ValueError("Order not found")
    existing = await session.scalar(
        select(CustomerMessage)
        .where(
            CustomerMessage.order_id == order_id,
            CustomerMessage.plan_option_id == plan_option_id,
        )
        .order_by(CustomerMessage.created_at.desc())
        .limit(1)
    )
    run = await session.scalar(select(WorkflowRun).where(WorkflowRun.order_id == order_id))
    # The customer agreed to this offer and the plan is booked: the offer email is done, now confirm the order.
    accepted = (
        plan_option_id is not None
        and order.status == "CONFIRMED"
        and run is not None
        and (run.attempts or {}).get("customer_accepted") == str(plan_option_id)
    )
    if existing and not (accepted and existing.confirmed_date is None):
        return DraftCustomerReplyResult(customer_message_id=existing.id)
    if existing and existing.status == "draft":
        existing.status = "superseded"  # The customer answered before the offer email was sent.

    reference = (order.po_number or order.order_number).replace("\r", " ").replace("\n", " ")
    confirmed_date = None
    if plan_option_id is None:
        scenario, facts = "decline", f"We are unable to accept purchase order {reference}."
    else:
        option = await session.get(PlanOption, plan_option_id)
        if option is None or option.order_id != order_id:
            raise ValueError("Plan option not found for this order")
        # The date to promise may sit later than the solver's date (setting promise_confidence_percent).
        full_date = await promise_date(session, option, order)
        if accepted and order.promised_date:
            full_date = order.promised_date
        if option.option_type == "split":
            if option.split_quantity_first is None or option.split_finish_date_first is None:
                raise ValueError("Split option is missing its first delivery quantity or date")
            first_quantity = Decimal(option.split_quantity_first)
            total = await session.scalar(
                select(func.sum(OrderLine.quantity)).where(OrderLine.order_id == order_id)
            )
            if total is None or not 0 < first_quantity < total:
                raise ValueError("Split option quantity does not match the order")
            scenario = "split delivery"
            facts = (
                f"For purchase order {reference}, we {'will' if accepted else 'can'} deliver {first_quantity.normalize():f} "
                f"by {option.split_finish_date_first:%d %B %Y} and the remaining "
                f"{(total - first_quantity).normalize():f} by {full_date:%d %B %Y}."
            )
        elif not accepted and order.due_date is not None and full_date > order.due_date:
            scenario = "propose a new date"
            facts = f"We can deliver purchase order {reference} by {full_date:%d %B %Y}."
        else:
            scenario = "confirm"
            facts = f"We confirm delivery of purchase order {reference} by {full_date:%d %B %Y}."
        if accepted or (scenario == "confirm" and order.status == "CONFIRMED"):
            confirmed_date = full_date

    # A fixed courtesy line per case. This replaced an AI call per reply: the AI was not allowed to
    # use dates, quantities, names or promises, so it could only rephrase these lines.
    opening = "Thank you for agreeing to the new delivery plan." if accepted else OPENINGS[scenario]
    message = CustomerMessage(
        order_id=order_id,
        plan_option_id=plan_option_id,
        subject=f"Purchase order {reference}",
        draft_text=f"Hello,\n\n{opening}\n\n{facts}\n\nBest regards,\nSales",
        status="draft",
        confirmed_date=confirmed_date,
    )
    session.add(message)
    await session.flush()
    await write_audit(
        session,
        "order",
        "draft_customer_reply",
        "customer_messages",
        message.id,
        None,
        {"order_id": str(order_id), "status": "draft"},
    )
    return DraftCustomerReplyResult(customer_message_id=message.id)


async def close_order(session: AsyncSession, order_id: UUID) -> None:
    order = await session.get(Order, order_id, with_for_update=True)
    if order is None:
        raise ValueError("Order not found")
    if order.status != "COMPLETED":
        before = {"status": order.status}
        order.status, order.completed_at = "COMPLETED", datetime.now(UTC)
        await write_audit(
            session,
            "order",
            "close_order",
            "orders",
            order.id,
            before,
            {"status": order.status, "completed_at": order.completed_at.isoformat()},
        )
