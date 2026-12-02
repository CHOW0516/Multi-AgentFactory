"""Agent huddle: when one machine problem hits several orders, the agents meet and the orchestrator
recommends one plan option per order.

The huddle only advises. Approvals are created as usual before it starts, the manager still decides,
and any failure (an agent that does not answer, the AI, the daily cost limit) only means no pick.

Steps, driven by `advance()` in the orchestrator's poll loop:
  new        -> huddle_view tasks sent to material and order (they show on the Agent Map)
  gathering  -> views come back through `record_view()`; wait for all, or for the timeout
  done       -> the orchestrator's AI picked options (`picks`), or
  no_pick    -> no AI pick; the facts and views are still saved and shown
"""

import logging
import re
import string
import uuid
from collections import Counter
from datetime import UTC, datetime, timedelta

from sqlalchemy import select

from app.api.settings import effective_settings
from app.core.config import settings
from app.core.db import session_scope
from app.core.permissions import users_with
from app.llm.client import call_ai
from app.messaging import publish_task
from app.models import Huddle, Machine, Order, PlanOption
from app.schemas.contracts import HuddleViewResult

from .outbox import notify

logger = logging.getLogger(__name__)

SPEAKERS = ("material", "order")  # quality retired with the QC department (migration 0009)

SYSTEM = (
    "You are the orchestrator of a small factory's agents. One problem hits several orders that share "
    "machines. The planning agent gives each order's options, labelled A, B, C. The material "
    "and order agents give their facts and views. Pick exactly one option per order, thinking about all "
    "orders together: protect the most important customers and the hardest due dates, avoid options "
    "the other agents warn about, and keep extra cost low. Give each pick a reason of one short "
    "sentence, and a summary of at most two sentences. Use only the facts given. Also give translations "
    "of that same summary, each pick reason, and each supplied agent's spoken view in Simplified Chinese "
    "and Bahasa Melayu. Keep identifiers, every number, units, and the recommendation unchanged."
)

TRANSLATED_HUDDLE = {
    "type": "object",
    "properties": {
        "summary": {"type": "string"},
        "reasons": {
            "type": "array",
            "items": {
                "type": "object", "properties": {"order": {"type": "string"}, "reason": {"type": "string"}},
                "required": ["order", "reason"],
            },
        },
        "views": {"type": "object", "properties": {agent: {"type": "string"} for agent in SPEAKERS}},
    },
}

PICK_SCHEMA = {
    "type": "object",
    "properties": {
        "picks": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "order": {"type": "string", "description": "order number, e.g. SO-2026-0012"},
                    "option": {"type": "string", "description": "option letter, e.g. A"},
                    "reason": {"type": "string"},
                },
                "required": ["order", "option", "reason"],
            },
        },
        "summary": {"type": "string"},
        "localizations": {"type": "object", "properties": {"zh-Hans": TRANSLATED_HUDDLE, "ms": TRANSLATED_HUDDLE}},
    },
    "required": ["picks", "summary"],
}


def option_line(label: str, option: PlanOption) -> str:
    parts = [f"{label}: {option.option_type.replace('_', ' ')}, finishes {option.finish_date:%d %b}"]
    if option.extra_cost:
        parts.append(f"extra cost {option.extra_cost:,.0f}")
    if option.overtime_hours:
        parts.append(f"{option.overtime_hours.normalize():f} h overtime")
    if option.is_recommended:
        parts.append("planner's choice")
    line = ", ".join(parts)
    return f"{line}. {option.explanation}" if option.explanation else line


async def problem_text(session, job_after: dict) -> str:
    machine = await session.get(Machine, uuid.UUID(job_after["machine_id"]))
    code = machine.code if machine else "A machine"
    if job_after.get("late_order_id"):
        return f"{code} is busy longer because a running job is late"
    return f"{code} is unavailable: {job_after.get('reason') or 'breakdown'}"


async def maybe_start(session, job, options: dict[str, list]) -> Huddle | None:
    """Called when a machine replan has its options. Starts a huddle when enough orders are hit."""
    values = await effective_settings(session)
    hit = {order_id: ids for order_id, ids in options.items() if ids}
    if not values["huddle_enabled"] or len(hit) < max(1, int(values["huddle_min_orders"])):
        return None
    if await session.scalar(select(Huddle.id).where(Huddle.trigger_id == job.id)):
        return None
    planning_facts, planning_options = {}, {}
    for order_id, ids in hit.items():
        rows = list(
            await session.scalars(
                select(PlanOption)
                .where(PlanOption.id.in_([uuid.UUID(str(identifier)) for identifier in ids]))
                .order_by(PlanOption.finish_date, PlanOption.id)
            )
        )
        labels = list(zip(string.ascii_uppercase, rows, strict=False))
        planning_options[order_id] = {label: str(option.id) for label, option in labels}
        planning_facts[order_id] = [option_line(label, option) for label, option in labels]
    huddle = Huddle(
        trigger_id=job.id,
        reason=await problem_text(session, job.after),
        machine_id=uuid.UUID(job.after["machine_id"]),
        order_ids=list(hit),
        status="new",
        views={"planning": {"facts": planning_facts, "view": None, "options": planning_options}},
        picks={},
    )
    session.add(huddle)
    return huddle


async def record_view(message) -> None:
    """A huddle_view result from material or order."""
    if not message.correlation_id or message.from_agent not in SPEAKERS:
        return
    async with session_scope() as session:
        huddle = await session.get(Huddle, message.correlation_id, with_for_update=True)
        if huddle is None or huddle.status != "gathering":
            return
        if message.status == "failed":
            view = {"facts": {}, "view": None, "failed": True}
        else:
            result = HuddleViewResult.model_validate(message.payload)
            view = {"facts": result.facts, "view": result.view}
        huddle.views = huddle.views | {message.from_agent: view}


async def advance(now=None) -> None:
    now = now or datetime.now(UTC)
    async with session_scope() as session:
        waiting = list(
            await session.scalars(select(Huddle.id).where(Huddle.status.in_(("new", "gathering"))))
        )
    for identifier in waiting:
        async with session_scope() as session:
            huddle = await session.get(Huddle, identifier, with_for_update=True)
            if huddle.status == "new":
                await ask_agents(huddle, now)
            elif huddle.status == "gathering":
                answered = all(agent in huddle.views for agent in SPEAKERS)
                timeout = timedelta(seconds=settings.huddle_view_timeout_seconds)
                if answered or now - huddle.asked_at >= timeout:
                    await decide(session, huddle, now)


async def ask_agents(huddle: Huddle, now: datetime) -> None:
    payload = dict(huddle_id=huddle.id, reason=huddle.reason, order_ids=huddle.order_ids)
    for agent in SPEAKERS:
        await publish_task(agent, "huddle_view", None, payload, huddle.id)
    huddle.status, huddle.asked_at = "gathering", now


def prompt_text(huddle: Huddle, numbers: dict[str, str], dates: dict[str, str]) -> str:
    planning = huddle.views["planning"]
    lines = [f"Problem: {huddle.reason}", ""]
    for order_id in huddle.order_ids:
        lines.append(f"{numbers.get(order_id, order_id)} ({dates.get(order_id, 'no due date')}). Options:")
        lines.extend(f"  {line}" for line in planning["facts"].get(order_id, []))
        for agent in SPEAKERS:
            facts = (huddle.views.get(agent) or {}).get("facts", {}).get(order_id)
            if facts:
                lines.append(f"  {agent} agent: " + "; ".join(facts))
        lines.append("")
    for agent in SPEAKERS:
        view = (huddle.views.get(agent) or {}).get("view")
        if view:
            lines.append(f"The {agent} agent says: {view}")
    return "\n".join(lines)


def valid_picks(data, huddle: Huddle, numbers: dict[str, str]) -> dict:
    """Keep only picks that name an order in this huddle and one of that order's real options."""
    by_number = {number: order_id for order_id, number in numbers.items()}
    options = huddle.views["planning"]["options"]
    picks = {}
    for pick in (data or {}).get("picks") or []:
        order_id = by_number.get(str(pick.get("order", "")).strip())
        label = str(pick.get("option", "")).strip().upper()[:1]
        option_id = options.get(order_id, {}).get(label) if order_id else None
        if option_id and order_id not in picks:
            picks[order_id] = {"option_id": option_id, "reason": str(pick.get("reason", ""))[:300]}
    return picks


FACT_TOKEN = re.compile(r"[A-Z]+(?:-[A-Z]+)*-\d+(?:-\d+)*|[+-]?\d+(?:[.,]\d+)*")


def matching_translation(source, translated):
    if not isinstance(source, str) or not isinstance(translated, str):
        return None
    translated = translated.strip()
    if not translated or len(translated) > 800:
        return None
    if Counter(FACT_TOKEN.findall(source)) != Counter(FACT_TOKEN.findall(translated)):
        return None
    return translated


def localize_views(data, huddle, picks, numbers, summary):
    localizations = {}
    options = data.get("localizations") if isinstance(data, dict) else None
    if not isinstance(options, dict):
        return localizations
    for language in ("zh-Hans", "ms"):
        view = options.get(language)
        if not isinstance(view, dict):
            continue
        translated = view.get("reasons")
        reasons = {
            entry.get("order"): entry.get("reason") for entry in translated
            if isinstance(entry, dict) and isinstance(entry.get("order"), str)
        } if isinstance(translated, list) else {}
        views = view.get("views") if isinstance(view.get("views"), dict) else {}
        localizations[language] = {
            "summary": matching_translation(summary, view.get("summary")),
            "reasons": {
                identifier: matching_translation(pick["reason"], reasons.get(numbers[identifier]))
                for identifier, pick in picks.items()
            },
            "views": {
                agent: matching_translation((huddle.views.get(agent) or {}).get("view"), views.get(agent))
                for agent in SPEAKERS
            },
        }
    return localizations


async def decide(session, huddle: Huddle, now: datetime) -> None:
    orders = list(
        await session.scalars(
            select(Order).where(Order.id.in_([uuid.UUID(order_id) for order_id in huddle.order_ids]))
        )
    )
    numbers = {str(order.id): order.order_number for order in orders}
    dates = {}
    for order in orders:
        target = order.promised_date or order.due_date
        if target:
            dates[str(order.id)] = f"{'promised' if order.promised_date else 'due'} {target:%d %b}"
    huddle.status = "deciding"
    try:
        result = await call_ai(
            "orchestrator",
            "huddle",
            [{"role": "user", "content": prompt_text(huddle, numbers, dates)}],
            system=SYSTEM,
            response_schema=PICK_SCHEMA,
            max_tokens=2600,
        )
        picks = valid_picks(result.data, huddle, numbers)
        summary = str((result.data or {}).get("summary") or "").strip()[:600] or None
        huddle.localizations = localize_views(result.data, huddle, picks, numbers, summary)
    except Exception as error:
        logger.warning("Huddle %s made no pick: %s", huddle.id, error)
        picks, summary = {}, None
    huddle.picks = picks
    huddle.status = "done" if picks else "no_pick"
    huddle.summary = summary or (
        "The agents shared their facts. No option was picked, so review the schedule stage of each order."
    )
    huddle.finished_at = now
    notify(
        session,
        await users_with(session, "agent_map.view", include_admins=False),
        "huddle_done",
        f"Agents met: {huddle.reason}",
        huddle.summary,
        f"/orders/{orders[0].id}?stage=schedule" if orders else "/orders",
    )
