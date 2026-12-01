"""Customer replies to counter-offers: an email answer must not become a new order.

Rules decide whether an email is a reply: the sender matches the customer of an order that waits
for the customer's answer, and the subject or body names that order's PO or order number. Only then
the Order agent's AI reads it (accepts, rejects, a question). It only advises: sales confirms with
one click, and the order never moves on by itself. Any AI problem leaves the reply "unread".
"""

import logging
import re
from decimal import Decimal

from sqlalchemy import select, text

from app.agents.order.intake import Attachment, EmailMetadata, sender_customer_ids
from app.core.db import session_scope
from app.core.permissions import users_with
from app.llm.client import call_ai
from app.models import CustomerMessage, CustomerReply, Order
from app.orchestrator.outbox import notify

logger = logging.getLogger(__name__)

BODY_FILE = "email-body.txt"
MAX_BODY_CHARS = 20_000
# A PO number shorter than this ("12") would match too much text.
MIN_REFERENCE_CHARS = 4

VERDICT_WORDS = {
    "accepts": "accepts the new date",
    "rejects": "rejects the new date",
    "question": "asks a question or wants a change",
    "not_about_order": "is not about the offer",
    "unread": "not read by the agent",
}

SYSTEM = (
    "You are the order agent of a small factory. We sent a customer a counter-offer (usually a later "
    "delivery date). Read the customer's email and say if they accept the offer, reject it, ask a "
    "question or want a change, or write about something else. Lines quoted from our own email do not "
    "count. If unsure, say question. Quote the customer's own words that show it, at most one sentence."
)

SCHEMA = {
    "type": "object",
    "properties": {
        "verdict": {"type": "string", "enum": ["accepts", "rejects", "question", "not_about_order"]},
        "confidence": {"type": "number", "description": "0 to 1"},
        "quote": {"type": "string"},
    },
    "required": ["verdict", "confidence", "quote"],
}


def mentions(reference: str | None, words: str) -> bool:
    if not reference or len(reference.strip()) < MIN_REFERENCE_CHARS:
        return False
    pattern = rf"(?<!\w){re.escape(reference.strip())}(?!\w)"
    return re.search(pattern, words, re.IGNORECASE) is not None


def without_quoted_lines(body: str) -> str:
    return "\n".join(line for line in body.splitlines() if not line.lstrip().startswith(">")).strip()


async def waiting_order(session, email: EmailMetadata) -> Order | None:
    """The newest order waiting for this sender's answer that the email names, or None."""
    customer_ids = await sender_customer_ids(session, email.sender)
    if not customer_ids:
        return None
    orders = await session.scalars(
        select(Order)
        .where(Order.status == "WAITING_CUSTOMER", Order.customer_id.in_(customer_ids))
        .order_by(Order.updated_at.desc(), Order.id)
    )
    words = f"{email.subject}\n{email.body}"
    return next(
        (
            order
            for order in orders
            if mentions(order.po_number, words) or mentions(order.order_number, words)
        ),
        None,
    )


async def read_reply(order: Order, offer: str | None, body: str) -> tuple[str, Decimal | None, str | None]:
    content = f"Our counter-offer:\n{offer or '(not saved)'}\n\nThe customer's email:\n{body}"
    try:
        result = await call_ai(
            "order",
            "reply",
            [{"role": "user", "content": content}],
            system=SYSTEM,
            response_schema=SCHEMA,
            order_id=order.id,
            max_tokens=300,
        )
        data = result.data or {}
        verdict = str(data.get("verdict", ""))
        if verdict not in VERDICT_WORDS or verdict == "unread":
            raise ValueError(f"Unknown verdict {verdict!r}")
        confidence = min(max(float(data.get("confidence", 0)), 0.0), 1.0)
        quote = str(data.get("quote") or "").strip()[:500] or None
        return verdict, Decimal(f"{confidence:.3f}"), quote
    except Exception as error:  # the daily limit, no price, provider down, bad answer: sales reads it
        logger.warning("Customer reply for %s not read by the AI: %s", order.order_number, error)
        return "unread", None, None


async def capture(email: EmailMetadata, attachments: list[Attachment]) -> bool:
    """Save the email as a reply when it answers a waiting order.

    Returns True when intake must skip it: a reply with no PO file attached. A reply that carries a
    real document is saved and still goes through intake, so a revised PO is not lost.
    """
    async with session_scope() as session:
        if await session.scalar(
            select(CustomerReply.id).where(CustomerReply.email_message_id == email.message_id)
        ):
            return True
        order = await waiting_order(session, email)
        if order is None:
            return False
        offer = await session.scalar(
            select(CustomerMessage.draft_text)
            .where(CustomerMessage.order_id == order.id)
            .order_by(CustomerMessage.created_at.desc())
            .limit(1)
        )
    reply_only = all(attachment.filename == BODY_FILE for attachment in attachments)
    body = email.body[:MAX_BODY_CHARS]
    verdict, confidence, quote = await read_reply(order, offer, without_quoted_lines(body) or body)

    async with session_scope() as session:
        await session.execute(
            text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
            {"key": f"order.reply:{email.message_id}"},
        )
        if await session.scalar(
            select(CustomerReply.id).where(CustomerReply.email_message_id == email.message_id)
        ):
            return reply_only
        session.add(
            CustomerReply(
                order_id=order.id,
                email_message_id=email.message_id,
                sender=email.sender[:300],
                subject=email.subject[:500],
                body=body,
                verdict=verdict,
                confidence=confidence,
                quote=quote,
                status="open",
            )
        )
        notify(
            session,
            await users_with(session, "orders.review", include_admins=False),
            "customer_reply",
            f"Customer replied about {order.order_number}: {VERDICT_WORDS[verdict]}",
            (f'"{quote}" ' if quote else "") + "Confirm or ignore it on the order page.",
            f"/orders/{order.id}",
        )
    return reply_only
