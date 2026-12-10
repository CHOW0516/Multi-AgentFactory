"""Tell people when an order is stuck: what is wrong, the exact fix, and a Fix it link that starts Ping's guide.

One alert per order and problem; a new problem on the same order gets a new alert. No AI calls."""

import time
from datetime import UTC, datetime

from app.core.db import session_scope
from app.core.permissions import alert_users

from .outbox import notify_once

CHECK_EVERY_SECONDS = 60
_last_check = 0.0


async def advance(now=None, *, force=False):
    global _last_check
    if not force and time.monotonic() - _last_check < CHECK_EVERY_SECONDS:
        return
    _last_check = time.monotonic()
    from app.api.guide import STUCK_AFTER, guides_for, open_orders

    now = now or datetime.now(UTC)
    async with session_scope() as session:
        orders = await open_orders(session, waited_since=now - STUCK_AFTER)
        statuses = {str(order.id): order.status for order in orders}
        for guide in await guides_for(session, orders):
            recipients = [user for user in await alert_users(session, guide.capability)]
            await notify_once(
                session, recipients, "order_stuck",
                f"{guide.order_number} needs you: {guide.title}", guide.fix, guide.link,
                dedupe_key=f"stuck:{guide.order_id}:{statuses[guide.order_id]}:{guide.code}",
                severity="warning", actionable=True,
            )
