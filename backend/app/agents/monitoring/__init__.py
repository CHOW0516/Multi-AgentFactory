"""Machine event ingestion and production progress calculations."""

import logging
import math
from datetime import datetime, timedelta
from decimal import Decimal
from typing import Protocol

from sqlalchemy import and_, or_, select
from sqlalchemy.dialects.postgresql import distinct_on

from app.core.audit import write_audit
from app.core.db import session_scope
from app.models import (
    AuditLog,
    Machine,
    MachineEvent,
    MachinePerformanceProfile,
    MaintenanceEvent,
    Order,
    ScheduleSlot,
)
from app.models.orders import RELEASED_FOR_PRODUCTION
from app.orchestrator.outbox import emit
from app.schemas.contracts import MachineRaw

STATUSES = {"running", "idle", "setup", "down", "maintenance"}
DOWN_STATUSES = {"down", "maintenance"}
logger = logging.getLogger(__name__)


async def close_breakdowns(session, machine_id, recovered_at: datetime) -> None:
    """End every breakdown still open at recovery time, so planning can use the machine again."""
    open_breakdowns = await session.scalars(
        select(MaintenanceEvent).where(
            MaintenanceEvent.machine_id == machine_id,
            MaintenanceEvent.maintenance_type == "breakdown",
            MaintenanceEvent.start_at <= recovered_at,
            or_(MaintenanceEvent.end_at.is_(None), MaintenanceEvent.end_at > recovered_at),
        )
    )
    for breakdown in open_breakdowns:
        breakdown.end_at = recovered_at
        hours = (recovered_at - breakdown.start_at).total_seconds() / 3600
        breakdown.downtime_hours = Decimal(str(round(hours, 2)))
        await write_audit(
            session,
            "monitoring",
            "close_breakdown",
            "maintenance_event",
            breakdown.id,
            None,
            {"end_at": recovered_at.isoformat()},
        )


class MachineDataSource(Protocol):
    async def submit(self, data: MachineRaw) -> None: ...


class ManualSource:
    def __init__(self, session):
        self.session = session

    async def submit(self, data: MachineRaw) -> None:
        emit(self.session, "event.machine.raw", data.model_dump(mode="json"), actor="api")


class OpcUaSource:
    async def submit(self, data: MachineRaw) -> None:
        raise RuntimeError("OPC UA not configured")


async def reported_output(session, slot) -> int | None:
    """The latest part count reported for this job, or None when nobody reported any."""
    next_start = await session.scalar(
        select(ScheduleSlot.start_at)
        .where(
            ScheduleSlot.machine_id == slot.machine_id,
            ScheduleSlot.start_at > slot.start_at,
            ScheduleSlot.status.in_(("locked", "done")),
        )
        .order_by(ScheduleSlot.start_at)
        .limit(1)
    )
    filters = [
        MachineEvent.machine_id == slot.machine_id,
        MachineEvent.order_id == slot.order_id,
        MachineEvent.event_type == "count",
        MachineEvent.happened_at >= slot.start_at,
    ]
    if next_start:
        filters.append(MachineEvent.happened_at < next_start)
    count = await session.scalar(
        select(MachineEvent.value).where(*filters).order_by(MachineEvent.happened_at.desc()).limit(1)
    )
    return int(count) if count is not None else None


async def slot_for(session, machine_id, at):
    """The job a machine event belongs to: the active job currently occupying the machine.

    Normally this is the latest locked slot with start_at <= at. However, if the immediately
    preceding slot on this machine has recorded partial progress (0 < count < quantity) and the
    newer slot has not recorded any parts yet, the late running job keeps owning the machine so its
    PLC counts are never mis-attributed to the next order.
    """
    candidates = list(
        await session.execute(
            select(ScheduleSlot, Order.status)
            .join(Order)
            .where(
                ScheduleSlot.machine_id == machine_id,
                ScheduleSlot.status == "locked",
                ScheduleSlot.start_at <= at,
            )
            .order_by(ScheduleSlot.start_at.desc(), ScheduleSlot.id)
            .limit(2)
        )
    )
    if not candidates:
        return None
    latest, state = candidates[0]

    async def reported_for(slot_row: ScheduleSlot) -> int | None:
        val = await session.scalar(
            select(MachineEvent.value)
            .where(
                MachineEvent.machine_id == machine_id,
                MachineEvent.order_id == slot_row.order_id,
                MachineEvent.event_type == "count",
                MachineEvent.happened_at >= slot_row.start_at,
                MachineEvent.happened_at <= at,
            )
            .order_by(MachineEvent.happened_at.desc(), MachineEvent.id.desc())
            .limit(1)
        )
        return int(val) if val is not None else None

    if len(candidates) == 2:
        prev, prev_state = candidates[1]
        if prev_state in RELEASED_FOR_PRODUCTION and prev.end_at <= at and prev.order_id != latest.order_id:
            prev_reported = await reported_for(prev)
            if prev_reported is not None and 0 < prev_reported < prev.quantity:
                latest_reported = await reported_for(latest)
                if latest_reported is None or latest_reported <= 0:
                    return prev

    # Test release after ranking so a held job cannot redirect counts to an older slot.
    if state not in RELEASED_FOR_PRODUCTION:
        return None
    if latest.end_at > at:
        return latest
    if latest.quantity == 0:
        return None  # Setup-only time cannot be overdue for a part count.
    reported = await reported_for(latest)
    if reported is not None and reported >= latest.quantity:
        return None
    return latest


async def jobs_for(session, machine_ids, at):
    """`slot_for` plus the job's latest count for many machines in a fixed number of queries.

    Returns {machine_id: (slot, latest count since the slot started or None)}. Keep the job rules
    identical to `slot_for` (a parity test compares them).
    """
    from sqlalchemy import func

    ids = list(machine_ids)
    if not ids:
        return {}
    ranked = (
        select(
            ScheduleSlot.id.label("slot_id"),
            ScheduleSlot.machine_id.label("machine_id"),
            func.row_number()
            .over(
                partition_by=ScheduleSlot.machine_id,
                order_by=(ScheduleSlot.start_at.desc(), ScheduleSlot.id),
            )
            .label("rn"),
        )
        .where(
            ScheduleSlot.machine_id.in_(ids),
            ScheduleSlot.status == "locked",
            ScheduleSlot.start_at <= at,
        )
        .subquery()
    )
    rows = list(
        await session.execute(
            select(ScheduleSlot, ranked.c.rn, Order.status)
            .join(Order, Order.id == ScheduleSlot.order_id)
            .join(ranked, ScheduleSlot.id == ranked.c.slot_id)
            .where(ranked.c.rn <= 2)
        )
    )
    if not rows:
        return {}

    by_machine: dict = {}
    all_slots: list[ScheduleSlot] = []
    released = set()
    for slot, rn, state in rows:
        if state in RELEASED_FOR_PRODUCTION:
            released.add(slot.id)
        by_machine.setdefault(slot.machine_id, {})[rn] = slot
        all_slots.append(slot)

    # Fetch latest count <= at and latest overall count for the top-2 slots per machine in 2 queries.
    slot_ids = [s.id for s in all_slots]

    async def counts_for_slots(*extra):
        rows_c = await session.execute(
            select(ScheduleSlot.id, MachineEvent.value)
            .join(
                MachineEvent,
                and_(
                    MachineEvent.machine_id == ScheduleSlot.machine_id,
                    MachineEvent.order_id == ScheduleSlot.order_id,
                    MachineEvent.event_type == "count",
                    MachineEvent.happened_at >= ScheduleSlot.start_at,
                    *extra,
                ),
            )
            .where(ScheduleSlot.id.in_(slot_ids))
            .ext(distinct_on(ScheduleSlot.id))
            .order_by(ScheduleSlot.id, MachineEvent.happened_at.desc(), MachineEvent.id.desc())
        )
        return {slot_id: value for slot_id, value in rows_c}

    counts_at = await counts_for_slots(MachineEvent.happened_at <= at)
    counts_latest = await counts_for_slots()

    jobs = {}
    for machine_id, ranked_slots in by_machine.items():
        latest = ranked_slots.get(1)
        prev = ranked_slots.get(2)
        if latest is None:
            continue
        chosen = latest
        if prev is not None and prev.id in released and prev.end_at <= at and prev.order_id != latest.order_id:
            prev_val = counts_at.get(prev.id)
            latest_val = counts_at.get(latest.id)
            if (
                prev_val is not None
                and 0 < int(prev_val) < prev.quantity
                and (latest_val is None or int(latest_val) <= 0)
            ):
                chosen = prev
        if chosen.id not in released:
            continue
        if chosen.end_at <= at:
            done = counts_at.get(chosen.id)
            if chosen.quantity == 0 or (done is not None and int(done) >= chosen.quantity):
                continue  # finished its full quantity: later events belong to no order
        jobs[machine_id] = (chosen, counts_latest.get(chosen.id))
    return jobs


def minutes_behind(slot, count: int, at: datetime) -> int:
    if slot.quantity <= 0 or count >= slot.quantity:
        return 0
    duration_minutes = (slot.end_at - slot.start_at).total_seconds() / 60
    elapsed_minutes = (at - slot.start_at).total_seconds() / 60
    return max(0, int(elapsed_minutes - float(count / slot.quantity) * duration_minutes))


async def recent_running_cycle_seconds(
    session, machine_id, order_id, since: datetime, at: datetime, window_minutes: int = 15
) -> float | None:
    """Observed recent seconds-per-part over the last `window_minutes`, isolating true run pace from late starts."""
    window_start = max(since, at - timedelta(minutes=window_minutes))
    events = list(
        await session.scalars(
            select(MachineEvent)
            .where(
                MachineEvent.machine_id == machine_id,
                MachineEvent.order_id == order_id,
                MachineEvent.event_type == "count",
                MachineEvent.happened_at >= window_start,
                MachineEvent.happened_at <= at,
            )
            .order_by(MachineEvent.happened_at, MachineEvent.id)
        )
    )
    if len(events) < 2:
        return None
    first_at, first_count = events[0].happened_at, int(events[0].value)
    last_at, last_count = events[-1].happened_at, int(events[-1].value)
    delta_parts = last_count - first_count
    delta_seconds = (last_at - first_at).total_seconds()
    if delta_parts <= 0 or delta_seconds <= 0:
        return None
    return delta_seconds / delta_parts


def expected_end(
    slot,
    count: int,
    at: datetime,
    delay_minutes: int,
    *,
    recent_cycle_seconds: float | None = None,
    micro_stop_rate: float = 0.0,
) -> datetime:
    """When the job should finish if it keeps its active pace.

    When `recent_cycle_seconds` is available, projects remaining parts using recent running pace so
    an early setup/operator delay does not falsely inflate the machine's run-time projection.
    Never earlier than the planned end plus the delay already seen, capped at twice planned run time.
    """
    at_least = slot.end_at + timedelta(minutes=delay_minutes)
    if count <= 0:
        return at_least
    remaining = max(0.0, float(slot.quantity) - count)
    if recent_cycle_seconds is not None and recent_cycle_seconds > 0 and remaining > 0:
        at_pace = at + timedelta(seconds=remaining * recent_cycle_seconds * (1.0 + max(0.0, micro_stop_rate)))
    else:
        at_pace = slot.start_at + (at - slot.start_at) * (float(slot.quantity) / count)
    at_most = slot.end_at + (slot.end_at - slot.start_at)
    return min(max(at_least, at_pace), max(at_least, at_most))


async def handle(message):
    raw = MachineRaw.model_validate(message.payload)
    async with session_scope() as session:
        await apply_reading(session, raw, message.message_id, sender=message.from_agent)


async def apply_reading(session, raw: MachineRaw, message_id, *, sender="api"):
    if raw.at.tzinfo is None:
        raise ValueError("Machine events require a timezone")
    machine = await session.scalar(select(Machine).where(Machine.id == raw.machine_id).with_for_update())
    if machine is None or await session.get(MachineEvent, message_id):
        return
    if sender != "api" and sender != machine.data_source:
        logger.warning("Rejected machine reading: machine=%s source=%s sender=%s", machine.id, machine.data_source, sender)
        return
    slot = await slot_for(session, machine.id, raw.at)
    if raw.kind == "status":
        if raw.value not in STATUSES:
            raise ValueError("Unknown machine status")
        latest = await session.scalar(
            select(MachineEvent.happened_at)
            .where(MachineEvent.machine_id == machine.id, MachineEvent.event_type == "status")
            .order_by(MachineEvent.happened_at.desc())
            .limit(1)
        )
        if (latest is None or latest <= raw.at) and machine.status != raw.value:
            before = machine.status
            machine.status = raw.value
            emit(
                session,
                "event.machine.status_changed",
                dict(machine_id=machine.id, status=raw.value),
                actor="monitoring",
            )
            await write_audit(
                session,
                "monitoring",
                "status_changed",
                "machine",
                machine.id,
                {"status": before},
                {"status": raw.value},
            )
            if before in DOWN_STATUSES and raw.value not in DOWN_STATUSES:
                await close_breakdowns(session, machine.id, raw.at)
            if raw.value == "down":
                breakdown = await session.scalar(
                    select(MaintenanceEvent.id)
                    .where(
                        MaintenanceEvent.machine_id == machine.id,
                        MaintenanceEvent.maintenance_type == "breakdown",
                        MaintenanceEvent.start_at <= raw.at,
                        or_(MaintenanceEvent.end_at.is_(None), MaintenanceEvent.end_at > raw.at),
                    )
                    .limit(1)
                )
                if breakdown is None:
                    session.add(
                        MaintenanceEvent(
                            machine_id=machine.id,
                            maintenance_type="breakdown",
                            start_at=raw.at,
                            note=raw.reason or "Machine reported down",
                        )
                    )
        elif (latest is None or latest <= raw.at) and raw.value == "down" and raw.reason:
            open_breakdown = await session.scalar(
                select(MaintenanceEvent)
                .where(
                    MaintenanceEvent.machine_id == machine.id,
                    MaintenanceEvent.maintenance_type == "breakdown",
                    MaintenanceEvent.end_at.is_(None),
                )
                .order_by(MaintenanceEvent.start_at.desc())
                .limit(1)
            )
            if open_breakdown is not None and open_breakdown.note != raw.reason:
                before_note = open_breakdown.note
                open_breakdown.note = raw.reason
                await write_audit(
                    session,
                    "monitoring",
                    "breakdown_reason_updated",
                    "maintenance_event",
                    open_breakdown.id,
                    {"note": before_note},
                    {"note": raw.reason},
                )
    elif raw.kind == "power":
        kilowatts = float(raw.value)
        if not math.isfinite(kilowatts) or kilowatts < 0:
            raise ValueError("Power readings must be 0 kW or more")
    elif int(raw.value) < 0:
        raise ValueError("Production counts cannot be negative")
    if raw.kind == "count":
        count_val = int(raw.value)
        await write_audit(
            session,
            "monitoring",
            "output_recorded",
            "machine",
            machine.id,
            after={"count": count_val, "order_id": str(slot.order_id) if slot else None},
        )
        if slot:
            previous = await session.scalar(
                select(MachineEvent)
                .where(
                    MachineEvent.machine_id == machine.id,
                    MachineEvent.event_type == "count",
                    MachineEvent.order_id == slot.order_id,
                    MachineEvent.happened_at >= slot.start_at,
                    MachineEvent.happened_at <= raw.at,
                )
                .order_by(MachineEvent.happened_at.desc(), MachineEvent.id.desc())
                .limit(1)
            )
            delay = minutes_behind(slot, count_val, raw.at)
            if delay > 30:
                prev_delay = (
                    minutes_behind(slot, int(previous.value), previous.happened_at)
                    if previous is not None
                    else 0
                )
                cur_step = delay // 30
                prev_step = prev_delay // 30 if prev_delay > 30 else 0
                dedupe_id = f"{slot.id}:{cur_step}"
                already_watchdog = await session.scalar(
                    select(AuditLog.id).where(
                        AuditLog.entity == "delay_watchdog",
                        AuditLog.entity_id == dedupe_id,
                    )
                )
                if cur_step > prev_step and already_watchdog is None:
                    recent_cycle = await recent_running_cycle_seconds(
                        session, machine.id, slot.order_id, slot.start_at, raw.at
                    )
                    profile = await session.scalar(
                        select(MachinePerformanceProfile).where(
                            MachinePerformanceProfile.machine_id == machine.id,
                            MachinePerformanceProfile.part_id.is_(None),
                        )
                    )
                    micro_stop = float(profile.micro_stop_rate) if profile and profile.sample_count > 0 else 0.0
                    est_end = expected_end(
                        slot,
                        count_val,
                        raw.at,
                        delay,
                        recent_cycle_seconds=recent_cycle,
                        micro_stop_rate=micro_stop,
                    )
                    session.add(
                        AuditLog(
                            agent="monitoring",
                            action="delay_bucket_recorded",
                            entity="delay_watchdog",
                            entity_id=dedupe_id,
                            after={"minutes_behind": delay, "expected_end_at": est_end.isoformat()},
                        )
                    )
                    emit(
                        session,
                        "event.order.behind_schedule",
                        dict(
                            order_id=slot.order_id,
                            minutes_behind=delay,
                            machine_id=machine.id,
                            planned_end_at=slot.end_at,
                            expected_end_at=est_end,
                        ),
                        actor="monitoring",
                    )
    session.add(
        MachineEvent(
            id=message_id,
            machine_id=machine.id,
            event_type=raw.kind,
            value=raw.value,
            order_id=slot.order_id if slot else None,
            happened_at=raw.at,
        )
    )
    if raw.kind == "count" and slot and int(raw.value) >= slot.quantity:
        # First time this slot hits its full quantity: record learned PLC speed & human/setup profile.
        prev_done = await session.scalar(
            select(AuditLog.id).where(
                AuditLog.entity == "slot_performance_recorded",
                AuditLog.entity_id == str(slot.id),
            )
        )
        if prev_done is None:
            await session.flush()
            from app.agents.monitoring.performance import record_completed_slot_performance

            session.add(
                AuditLog(
                    agent="monitoring",
                    action="recorded",
                    entity="slot_performance_recorded",
                    entity_id=str(slot.id),
                    after={"machine_id": str(machine.id), "completed_at": raw.at.isoformat()},
                )
            )
            await record_completed_slot_performance(session, machine, slot, raw.at)
