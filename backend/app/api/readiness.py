"""Operational probes. No business data, credentials or exception details in responses."""

import asyncio
from datetime import UTC, datetime, timedelta

import aio_pika
from fastapi import APIRouter, Depends, Response
from sqlalchemy import func, select

from app.agents.order.events import OUTBOX as ORDER_OUTBOX
from app.core.config import settings
from app.core.db import get_session
from app.messaging import RESULTS_QUEUE
from app.models import AuditLog
from app.orchestrator.outbox import OUTBOX

router = APIRouter(tags=["operations"])
# Maintenance scans on a timer. These five consumers run in both deployment modes.
REQUIRED_QUEUES = (RESULTS_QUEUE, "agent.order", "agent.material", "agent.planning", "agent.monitoring")


@router.get("/live")
async def live():
    return {"status": "alive"}


async def workers_ready():
    # A passive queue lookup can close the channel if a queue doesn't exist.
    # Keep it independent of the shared publisher and don't create missing queues.
    async with await aio_pika.connect(settings.rabbitmq_url) as connection:
        async with connection.channel() as channel:
            for name in REQUIRED_QUEUES:
                queue = await channel.declare_queue(name, passive=True)
                if not queue.declaration_result.consumer_count:
                    return False
    return True


async def events_current(session):
    oldest = await session.scalar(select(func.min(AuditLog.created_at)).where(
        (AuditLog.entity == OUTBOX) |
        ((AuditLog.entity == ORDER_OUTBOX) & (AuditLog.action == "pending"))
    ))
    return oldest is None or oldest >= datetime.now(UTC) - timedelta(minutes=5)


@router.get("/ready")
async def ready(response: Response, session=Depends(get_session)):
    events, workers = await asyncio.gather(
        asyncio.wait_for(events_current(session), timeout=3),
        asyncio.wait_for(workers_ready(), timeout=3),
        return_exceptions=True,
    )
    healthy = events is True and workers is True
    if not healthy:
        response.status_code = 503
    return {"status": "ready" if healthy else "degraded", "events_current": events is True, "consumers": workers is True}
