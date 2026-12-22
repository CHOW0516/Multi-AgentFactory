"""Stage live events with the business transaction using the shared audit table."""

import logging
import uuid
from datetime import UTC, datetime, timedelta

from fastapi.encoders import jsonable_encoder
from sqlalchemy import select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import session_scope
from app.messaging import ContractError, publish_event
from app.messaging.describe import alert_agent, notice_template
from app.models import ActionProposal, AuditLog, Notification

OUTBOX = "p3_event_outbox"
REJECTED = "p3_event_outbox_rejected"
logger = logging.getLogger(__name__)


_last_stamp = datetime.min.replace(tzinfo=UTC)


def next_stamp() -> datetime:
    """The outbox publishes in created_at order. A coarse clock (Windows) gives several events the same time,
    and their random ids would then decide the order, so always move forward."""
    global _last_stamp
    _last_stamp = max(datetime.now(UTC), _last_stamp + timedelta(microseconds=1))
    return _last_stamp


def emit(
    session: AsyncSession,
    routing_key: str,
    payload: dict,
    actor: str = "orchestrator",
    *,
    message_id: uuid.UUID | None = None,
) -> None:
    """Stage an event in the outbox. Its row id becomes the published message_id, so a crash between
    publishing and deleting the row republishes the same id (consumers skip it). Pass `message_id` for
    an id derived from the business fact, e.g. a uuid5 of a counter reading."""
    session.add(
        AuditLog(
            id=message_id or uuid.uuid4(),
            agent=actor,
            entity=OUTBOX,
            action=routing_key,
            after=jsonable_encoder(payload),
            created_at=next_stamp(),
        )
    )


# Kinds that ask someone to act; they make the assistant control pulse. The rest are informational.
ACTIONABLE_KINDS = frozenset(
    {
        "approval_created", "approval_reminder", "approval_escalated", "field_check", "po_receipt",
        "reply_drafted", "sender_review", "customer_reply", "workflow_failed", "machine_unavailable",
        "behind_schedule", "email_skipped", "purchase_drafted", "order_stuck",
        "final_check", "ready_to_deliver", "material_use",
    }
)


def notify(
    session: AsyncSession, users: list, kind: str, title: str, body=None, link=None, *, severity="info", actionable=None
) -> None:
    actionable = kind in ACTIONABLE_KINDS if actionable is None else actionable
    user_ids = list(dict.fromkeys(user.id for user in users))
    for user_id in user_ids:
        session.add(
            Notification(
                user_id=user_id, kind=kind, title=title, body=body, link=link, severity=severity, actionable=actionable
            )
        )
    _announce(session, user_ids, kind, title, body, link, severity, actionable)


async def notify_once(
    session: AsyncSession,
    users: list,
    kind: str,
    title: str,
    body=None,
    link=None,
    *,
    dedupe_key: str,
    severity="info",
    actionable=False,
) -> list:
    """Like notify, but one card per (user, dedupe_key): repeated or retried delivery of the same event
    adds nothing and announces nothing. Returns the user ids that got a new notification."""
    user_ids = list(dict.fromkeys(user.id for user in users))
    if not user_ids:
        return []
    rows = [
        dict(user_id=user_id, kind=kind, title=title, body=body, link=link, dedupe_key=dedupe_key,
             severity=severity, actionable=actionable)
        for user_id in user_ids
    ]
    statement = (
        insert(Notification)
        .values(rows)
        .on_conflict_do_nothing(index_elements=["user_id", "dedupe_key"], index_where=text("dedupe_key IS NOT NULL"))
        .returning(Notification.user_id)
    )
    created = list((await session.scalars(statement)).all())
    _announce(session, created, kind, title, body, link, severity, actionable)
    return created


def _announce(session, user_ids, kind, title, body, link, severity, actionable) -> None:
    if user_ids:
        emit(
            session,
            "event.notification",
            dict(user_ids=user_ids, kind=kind, title=title, body=body, link=link, agent=alert_agent(kind),
                 severity=severity, actionable=actionable,
                 message_template=notice_template(title), detail_template=notice_template(body, detail=True)),
        )


async def drain_events(limit: int = 100) -> None:
    for _ in range(limit):
        async with session_scope() as session:
            event = await session.scalar(
                select(AuditLog)
                .where(AuditLog.entity == OUTBOX)
                .order_by(AuditLog.created_at, AuditLog.id)
                .limit(1)
                .with_for_update(skip_locked=True)
            )
            if event is None:
                return
            payload = event.after
            if (
                event.action == "event.chat.proposal_changed"
                and isinstance(payload, dict)
                and "kind" not in payload
                and "proposal_id" in payload
            ):
                # Older rows lack the kind used to enforce proposal visibility.
                proposal = await session.get(ActionProposal, uuid.UUID(payload["proposal_id"]))
                payload = payload | {"kind": proposal.kind if proposal else None}
            try:
                await publish_event(event.action, payload, from_agent=event.agent, message_id=event.id)
            except ContractError:
                # An event that can never pass its contract must not block every later event (the outbox
                # is ordered). Keep it, set aside, for the audit trail and investigation.
                logger.exception("Outbox event %s %s rejected by its contract; set aside", event.id, event.action)
                event.entity = REJECTED
                continue
            await session.delete(event)
