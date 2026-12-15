"""Periodic silent-delay watchdog for active locked jobs.

Detects worker late starts, extended setups, or stalled machines even when zero PLC count events
arrive, and re-evaluates stepped delay escalations every +30 minutes.
"""

from __future__ import annotations

import logging
from datetime import UTC, datetime, timedelta

from sqlalchemy import select

from app.agents.monitoring import expected_end, minutes_behind, recent_running_cycle_seconds
from app.core.db import session_scope
from app.models import AuditLog, MachineEvent, MachinePerformanceProfile, Order, ScheduleSlot
from app.models.orders import RELEASED_FOR_PRODUCTION
from app.orchestrator.outbox import emit

logger = logging.getLogger(__name__)

WATCHDOG_ENTITY = "delay_watchdog"
DELAY_STEP_MINUTES = 30
CHECK_INTERVAL_SECONDS = 60
_last_scan_at: datetime | None = None


async def scan_silent_delays(now: datetime | None = None, *, force: bool = False) -> int:
    """Scan active unfinished locked slots for silent or worsening delays. Returns events emitted."""
    global _last_scan_at
    now = now or datetime.now(UTC)
    if not force and _last_scan_at is not None and (now - _last_scan_at).total_seconds() < CHECK_INTERVAL_SECONDS:
        return 0
    _last_scan_at = now

    emitted = 0
    cutoff_start = now - timedelta(minutes=DELAY_STEP_MINUTES)
    lookback_end = now - timedelta(hours=8)

    async with session_scope() as session:
        slots = list(
            await session.scalars(
                select(ScheduleSlot).join(Order)
                .where(
                    Order.status.in_(RELEASED_FOR_PRODUCTION),
                    ScheduleSlot.status == "locked",
                    ScheduleSlot.start_at <= cutoff_start,
                    ScheduleSlot.end_at >= lookback_end,
                )
                .order_by(ScheduleSlot.start_at, ScheduleSlot.id)
            )
        )
        for slot in slots:
            latest_count = await session.scalar(
                select(MachineEvent.value)
                .where(
                    MachineEvent.machine_id == slot.machine_id,
                    MachineEvent.order_id == slot.order_id,
                    MachineEvent.event_type == "count",
                    MachineEvent.happened_at >= slot.start_at,
                    MachineEvent.happened_at <= now,
                )
                .order_by(MachineEvent.happened_at.desc(), MachineEvent.id.desc())
                .limit(1)
            )
            count = int(latest_count) if latest_count is not None else 0
            if count >= slot.quantity:
                continue
            delay = minutes_behind(slot, count, now)
            if delay <= DELAY_STEP_MINUTES:
                continue
            step = delay // DELAY_STEP_MINUTES
            dedupe_id = f"{slot.id}:{step}"
            already = await session.scalar(
                select(AuditLog.id).where(AuditLog.entity == WATCHDOG_ENTITY, AuditLog.entity_id == dedupe_id)
            )
            if already is not None:
                continue

            recent_cycle = await recent_running_cycle_seconds(session, slot.machine_id, slot.order_id, slot.start_at, now)
            profile = await session.scalar(
                select(MachinePerformanceProfile).where(
                    MachinePerformanceProfile.machine_id == slot.machine_id,
                    MachinePerformanceProfile.part_id.is_(None),
                )
            )
            micro_stop = float(profile.micro_stop_rate) if profile and profile.sample_count > 0 else 0.0
            est_end = expected_end(
                slot,
                count,
                now,
                delay,
                recent_cycle_seconds=recent_cycle,
                micro_stop_rate=micro_stop,
            )
            session.add(
                AuditLog(
                    agent="monitoring",
                    action="silent_delay_detected",
                    entity=WATCHDOG_ENTITY,
                    entity_id=dedupe_id,
                    after={
                        "slot_id": str(slot.id),
                        "order_id": str(slot.order_id),
                        "machine_id": str(slot.machine_id),
                        "count": count,
                        "minutes_behind": delay,
                        "expected_end_at": est_end.isoformat(),
                    },
                )
            )
            emit(
                session,
                "event.order.behind_schedule",
                dict(
                    order_id=slot.order_id,
                    minutes_behind=delay,
                    machine_id=slot.machine_id,
                    planned_end_at=slot.end_at,
                    expected_end_at=est_end,
                ),
                actor="monitoring",
            )
            emitted += 1
    return emitted
