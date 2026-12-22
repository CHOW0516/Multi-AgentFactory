from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock

from app.agents.order.events import OUTBOX
from app.api import readiness
from app.core.db import get_session
from app.main import app
from app.models import AuditLog


async def test_unavailable_database_does_not_report_healthy(client, monkeypatch):
    broken = AsyncMock()
    broken.execute.side_effect = broken.scalar.side_effect = RuntimeError("private connection details")
    monkeypatch.setitem(app.dependency_overrides, get_session, lambda: broken)
    monkeypatch.setattr(readiness, "workers_ready", AsyncMock(return_value=True))
    assert (await client.get("/api/live")).status_code == 200
    for url in ("/api/health", "/api/ready"):
        response = await client.get(url)
        assert response.status_code == 503 and "private" not in response.text


async def test_consumer_and_event_backlog_recovery(client, db_session, monkeypatch):
    workers = AsyncMock(return_value=False)
    monkeypatch.setattr(readiness, "workers_ready", workers)
    assert (await client.get("/api/ready")).status_code == 503
    workers.return_value = True
    assert (await client.get("/api/ready")).status_code == 200
    event = AuditLog(entity=OUTBOX, action="pending", created_at=datetime.now(UTC) - timedelta(minutes=6))
    db_session.add(event)
    await db_session.commit()
    response = await client.get("/api/ready")
    assert response.status_code == 503 and not response.json()["events_current"]
    event.action = "published"
    await db_session.commit()
    assert (await client.get("/api/ready")).status_code == 200
