"""Shared by the agents that take part in a huddle: turn their facts into a short spoken view.

Facts are worked out by rules in each agent. The AI only writes one or two sentences from them,
on the agent's own model (GLM unless AI_MODEL_<AGENT> says otherwise). Any AI problem gives no view,
never a failed task: the facts alone are still useful.
"""

import logging
import uuid

from sqlalchemy import select

from app.llm.client import call_ai
from app.models import Order

logger = logging.getLogger(__name__)

ROLES = {
    "material": "the material agent: you know stock, holds and incoming material",
    "quality": "the quality agent: you know inspections, failed checks and scrap",
    "order": "the order agent: you know the customers, due dates and order values",
}

SYSTEM = (
    "You are {role} in a small factory. Several orders are hit by one problem and the agents are "
    "meeting to choose a fix. Using only the facts given, say in at most two short sentences what the "
    "others must know from your side, such as which order is most at risk or which fix would cause "
    "trouble. Plain English, no lists, no greetings, do not invent numbers."
)


def facts_text(reason: str, facts: dict[str, list[str]], order_numbers: dict[str, str]) -> str:
    lines = [f"Problem: {reason}"]
    for order_id, items in facts.items():
        lines.append(f"{order_numbers.get(order_id, 'Order')}: " + "; ".join(items or ["nothing to report"]))
    return "\n".join(lines)


async def give_view(
    agent: str, reason: str, facts: dict[str, list[str]], order_numbers: dict[str, str]
) -> str | None:
    if not any(facts.values()):
        return None
    try:
        result = await call_ai(
            agent,
            "huddle",
            [{"role": "user", "content": facts_text(reason, facts, order_numbers)}],
            system=SYSTEM.format(role=ROLES[agent]),
            max_tokens=200,
        )
    except Exception as error:  # the daily limit, no price, provider down: the facts still count
        logger.warning("Huddle view from %s skipped: %s", agent, error)
        return None
    return result.text.strip()[:600] or None


async def order_numbers(session, order_ids: list[uuid.UUID]) -> dict[str, str]:
    rows = await session.execute(select(Order.id, Order.order_number).where(Order.id.in_(order_ids)))
    return {str(order_id): number for order_id, number in rows.all()}
