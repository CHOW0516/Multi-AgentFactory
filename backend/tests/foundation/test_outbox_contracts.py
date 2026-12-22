"""The ordered event outbox must never be blocked by one event, and every emitted event needs a contract."""

import re
import uuid
from pathlib import Path

from sqlalchemy import func, select

from app.models import AuditLog
from app.orchestrator.outbox import OUTBOX, REJECTED, drain_events, emit
from app.schemas.contracts import EVENTS

APP = Path(__file__).parents[2] / "app"


def test_every_emitted_event_has_a_contract():
    emitted = set()
    for path in APP.rglob("*.py"):
        emitted |= set(re.findall(r'emit\(\s*\w+,\s*"(event\.[a-z_.]+)"', path.read_text(encoding="utf-8")))
    assert emitted, "no emit() calls found; the pattern is out of date"
    assert emitted <= set(EVENTS), f"emitted without a contract: {sorted(emitted - set(EVENTS))}"


async def test_chat_and_permission_events_drain(db_session, fake_broker):
    emit(db_session, "event.chat.thread_changed", {"thread_id": uuid.uuid4(), "owner_id": uuid.uuid4(),
                                                   "owner_role": "sales", "deleted": True})
    emit(db_session, "event.chat.proposal_changed", {"proposal_id": uuid.uuid4(), "kind": "schedule"})
    emit(db_session, "event.permissions.changed", {"role": "sales"})
    emit(db_session, "event.order.state_changed", {"order_id": uuid.uuid4(), "from_state": "A", "to_state": "B"})
    await db_session.commit()
    await drain_events()
    for key in ("event.chat.thread_changed", "event.chat.proposal_changed", "event.permissions.changed",
                "event.order.state_changed"):
        assert len(fake_broker.published_to(key)) == 1, key
    assert await db_session.scalar(select(func.count()).select_from(AuditLog).where(AuditLog.entity == OUTBOX)) == 0


async def test_invalid_event_is_set_aside_and_later_events_still_deliver(db_session, fake_broker):
    emit(db_session, "event.not_a_contract", {"x": 1})
    emit(db_session, "event.order.state_changed", {"order_id": uuid.uuid4(), "from_state": "A", "to_state": "B"})
    await db_session.commit()
    await drain_events()
    assert len(fake_broker.published_to("event.order.state_changed")) == 1
    rejected = list(await db_session.scalars(select(AuditLog).where(AuditLog.entity == REJECTED)))
    assert [row.action for row in rejected] == ["event.not_a_contract"]
    assert await db_session.scalar(select(func.count()).select_from(AuditLog).where(AuditLog.entity == OUTBOX)) == 0
