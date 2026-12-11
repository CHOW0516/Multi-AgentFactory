"""PLC working-speed and human/setup overhead profiler.

Separates machine cycle speed (scales with quantity) from human/setup overhead (per-job) and
micro-stops (unscheduled idle gaps during active production), using real MachineEvent telemetry.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from statistics import median
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.permissions import alert_users
from app.models import (
    FactoryMemory,
    Machine,
    MachineEvent,
    MachinePerformanceProfile,
    OrderLine,
    Part,
    Routing,
    ScheduleSlot,
)
from app.orchestrator.outbox import notify_once
from app.schemas.api import MachinePerformanceOut

logger = logging.getLogger(__name__)

# Bayesian prior weight (virtual nominal jobs at speed_ratio=1.0) so a single outlier never dominates.
PRIOR_WEIGHT = 5.0
EWMA_ALPHA = 0.25
MIN_SPEED_RATIO = 0.50
MAX_SPEED_RATIO = 2.50
MAX_SETUP_OVERRUN_MIN = 240.0
MAX_MICRO_STOP_RATE = 0.50
DRIFT_SPEED_THRESHOLD = 0.15  # >= 15% slower or faster than routing nominal
DRIFT_SETUP_THRESHOLD = 15.0  # >= 15 min average setup/start overrun
DRIFT_MIN_SAMPLES = 3


@dataclass(frozen=True)
class EffectivePerformance:
    speed_ratio: float = 1.0
    setup_overrun_minutes: float = 0.0
    setup_p80_minutes: float = 0.0
    micro_stop_rate: float = 0.0
    sample_count: int = 0


def shrink_ratio(raw_ratio: float, sample_count: int) -> float:
    """Blend an observed speed ratio toward 1.0 based on sample count."""
    if sample_count <= 0:
        return 1.0
    weight = sample_count / (sample_count + PRIOR_WEIGHT)
    return round(1.0 + weight * (raw_ratio - 1.0), 4)


def shrink_value(raw_value: float, sample_count: int) -> float:
    if sample_count <= 0:
        return 0.0
    weight = sample_count / (sample_count + PRIOR_WEIGHT)
    return round(weight * raw_value, 4)


def is_drifting(profile: MachinePerformanceProfile) -> bool:
    if profile.sample_count < DRIFT_MIN_SAMPLES:
        return False
    return (
        abs(float(profile.speed_ratio) - 1.0) >= DRIFT_SPEED_THRESHOLD
        or float(profile.setup_overrun_minutes) >= DRIFT_SETUP_THRESHOLD
    )


def describe_profile(profile: MachinePerformanceProfile) -> str | None:
    if profile.sample_count <= 0:
        return None
    ratio = float(profile.speed_ratio)
    parts: list[str] = []
    pct = round((ratio - 1.0) * 100)
    if pct >= 3:
        parts.append(f"{pct}% slower than routing")
    elif pct <= -3:
        parts.append(f"{abs(pct)}% faster than routing")
    else:
        parts.append("on nominal cycle speed")
    setup = float(profile.setup_overrun_minutes)
    if setup >= 2.0:
        parts.append(f"+{setup:.0f} min avg setup/start delay")
    micro = float(profile.micro_stop_rate) * 100
    if micro >= 2.0:
        parts.append(f"{micro:.0f}% micro-stops")
    return ", ".join(parts) + f" ({profile.sample_count} jobs)"


async def _slot_routing(session: AsyncSession, slot: ScheduleSlot, machine_type: str) -> tuple[UUID | None, Routing | None]:
    part_ids = list(
        await session.scalars(
            select(OrderLine.part_id)
            .where(OrderLine.order_id == slot.order_id, OrderLine.part_id.is_not(None))
            .order_by(OrderLine.line_number)
        )
    )
    if not part_ids:
        return None, None
    routing = await session.scalar(
        select(Routing)
        .where(
            Routing.part_id.in_(part_ids),
            Routing.step_number == slot.routing_step,
            Routing.machine_type == machine_type,
        )
        .limit(1)
    )
    if routing is None:
        routing = await session.scalar(
            select(Routing)
            .where(Routing.part_id.in_(part_ids), Routing.machine_type == machine_type)
            .order_by(Routing.step_number)
            .limit(1)
        )
    return (routing.part_id if routing else part_ids[0]), routing


def _measure_from_events(
    slot: ScheduleSlot,
    events: list[MachineEvent],
    nominal_cycle_seconds: float,
    nominal_setup_minutes: float,
    completed_at: datetime,
) -> tuple[float, float, float, int]:
    """Return (speed_ratio, setup_overrun_minutes, micro_stop_rate, running_seconds)."""
    counts = [
        (event.happened_at, int(event.value))
        for event in events
        if event.event_type == "count" and event.value.lstrip("-").isdigit()
    ]
    statuses = [(event.happened_at, event.value) for event in events if event.event_type == "status"]

    first_count_at = next((at for at, value in counts if value > 0), None)
    # Setup + late operator start overhead (minutes beyond nominal setup).
    if first_count_at is not None:
        actual_start_delay_min = max(0.0, (first_count_at - slot.start_at).total_seconds() / 60.0)
        setup_overrun = max(
            -nominal_setup_minutes,
            min(MAX_SETUP_OVERRUN_MIN, actual_start_delay_min - nominal_setup_minutes),
        )
    else:
        setup_overrun = 0.0

    # Active run window and micro-stop idle fraction.
    run_begin = first_count_at or slot.start_at
    active_span = max(1.0, (completed_at - run_begin).total_seconds())
    idle_seconds = 0.0
    running_seconds = 0.0
    cur_status = "running"
    cur_time = run_begin
    for at, val in statuses:
        if at <= run_begin:
            cur_status = val
            continue
        if at > completed_at:
            break
        dt = max(0.0, (at - cur_time).total_seconds())
        if cur_status == "running":
            running_seconds += dt
        elif cur_status in ("idle", "setup") and dt < 600:  # brief unscheduled pauses (<10m)
            idle_seconds += dt
        cur_time, cur_status = at, val
    tail = max(0.0, (completed_at - cur_time).total_seconds())
    if cur_status == "running":
        running_seconds += tail
    elif cur_status in ("idle", "setup") and tail < 600:
        idle_seconds += tail
    if not statuses:
        running_seconds = active_span

    micro_stop_rate = max(0.0, min(MAX_MICRO_STOP_RATE, idle_seconds / active_span))

    # Inter-part cycle samples during active running (filtering long pauses > 3x nominal).
    gap_cap = max(60.0, 3.0 * nominal_cycle_seconds)
    per_part_samples: list[float] = []
    for (t0, c0), (t1, c1) in zip(counts, counts[1:], strict=False):
        delta_parts = c1 - c0
        delta_sec = (t1 - t0).total_seconds()
        if delta_parts > 0 and delta_sec > 0:
            per_part = delta_sec / delta_parts
            if per_part <= gap_cap:
                per_part_samples.append(per_part)

    if per_part_samples and nominal_cycle_seconds > 0:
        actual_cycle = float(median(per_part_samples))
        speed_ratio = actual_cycle / nominal_cycle_seconds
    elif slot.quantity > 0 and nominal_cycle_seconds > 0:
        effective_run = max(1.0, running_seconds)
        actual_cycle = effective_run / float(slot.quantity)
        speed_ratio = actual_cycle / nominal_cycle_seconds
    else:
        speed_ratio = 1.0

    speed_ratio = max(MIN_SPEED_RATIO, min(MAX_SPEED_RATIO, speed_ratio))
    return speed_ratio, setup_overrun, micro_stop_rate, int(round(running_seconds))


def _blend(old: float, obs: float, count_before: int) -> float:
    if count_before <= 0:
        return obs
    if count_before < 5:
        return (old * count_before + obs) / (count_before + 1)
    return (1.0 - EWMA_ALPHA) * old + EWMA_ALPHA * obs


async def _upsert_profile(
    session: AsyncSession,
    machine_id: UUID,
    part_id: UUID | None,
    *,
    obs_speed: float,
    obs_setup: float,
    obs_micro: float,
    running_seconds: int,
    observed_at: datetime,
) -> MachinePerformanceProfile:
    query = select(MachinePerformanceProfile).where(
        MachinePerformanceProfile.machine_id == machine_id,
        MachinePerformanceProfile.part_id.is_(None) if part_id is None else MachinePerformanceProfile.part_id == part_id,
    )
    profile = await session.scalar(query)
    if profile is None:
        profile = MachinePerformanceProfile(
            machine_id=machine_id,
            part_id=part_id,
            speed_ratio=Decimal(f"{obs_speed:.4f}"),
            setup_overrun_minutes=Decimal(f"{max(0.0, obs_setup):.2f}"),
            setup_p80_minutes=Decimal(f"{max(0.0, obs_setup):.2f}"),
            micro_stop_rate=Decimal(f"{obs_micro:.4f}"),
            sample_count=1,
            observed_running_seconds=max(0, running_seconds),
            last_observed_at=observed_at,
        )
        session.add(profile)
        await session.flush()
        return profile

    n = profile.sample_count
    new_speed = _blend(float(profile.speed_ratio), obs_speed, n)
    positive_setup = max(0.0, obs_setup)
    new_setup = _blend(float(profile.setup_overrun_minutes), positive_setup, n)
    # Approximate upper-quantile P80 tracker: moves faster upward than downward.
    old_p80 = float(profile.setup_p80_minutes)
    if positive_setup > old_p80:
        new_p80 = old_p80 + 0.35 * (positive_setup - old_p80)
    else:
        new_p80 = old_p80 + 0.10 * (positive_setup - old_p80)
    new_micro = _blend(float(profile.micro_stop_rate), obs_micro, n)

    profile.speed_ratio = Decimal(f"{max(MIN_SPEED_RATIO, min(MAX_SPEED_RATIO, new_speed)):.4f}")
    profile.setup_overrun_minutes = Decimal(f"{max(0.0, min(MAX_SETUP_OVERRUN_MIN, new_setup)):.2f}")
    profile.setup_p80_minutes = Decimal(f"{max(0.0, min(MAX_SETUP_OVERRUN_MIN, new_p80)):.2f}")
    profile.micro_stop_rate = Decimal(f"{max(0.0, min(MAX_MICRO_STOP_RATE, new_micro)):.4f}")
    profile.sample_count = n + 1
    profile.observed_running_seconds = int(profile.observed_running_seconds or 0) + max(0, running_seconds)
    profile.last_observed_at = observed_at
    await session.flush()
    return profile


async def record_completed_slot_performance(
    session: AsyncSession,
    machine: Machine,
    slot: ScheduleSlot,
    completed_at: datetime,
) -> MachinePerformanceProfile | None:
    """Update machine (and part-specific) PLC performance profiles when a slot finishes."""
    part_id, routing = await _slot_routing(session, slot, machine.machine_type)
    planned_seconds = max(1.0, (slot.end_at - slot.start_at).total_seconds())
    nominal_setup = float(routing.setup_minutes) if routing else 0.0
    nominal_cycle = (
        float(routing.cycle_seconds_per_part)
        if routing and routing.cycle_seconds_per_part > 0
        else max(1.0, (planned_seconds - nominal_setup * 60.0) / max(1.0, float(slot.quantity)))
    )
    events = list(
        await session.scalars(
            select(MachineEvent)
            .where(
                MachineEvent.machine_id == machine.id,
                MachineEvent.event_type.in_(("count", "status")),
                MachineEvent.happened_at >= slot.start_at - timedelta(minutes=30),
                MachineEvent.happened_at <= completed_at,
            )
            .order_by(MachineEvent.happened_at, MachineEvent.id)
        )
    )
    obs_speed, obs_setup, obs_micro, run_sec = _measure_from_events(
        slot, events, nominal_cycle, nominal_setup, completed_at
    )
    machine_profile = await _upsert_profile(
        session,
        machine.id,
        None,
        obs_speed=obs_speed,
        obs_setup=obs_setup,
        obs_micro=obs_micro,
        running_seconds=run_sec,
        observed_at=completed_at,
    )
    part_profile = None
    if part_id is not None:
        part_profile = await _upsert_profile(
            session,
            machine.id,
            part_id,
            obs_speed=obs_speed,
            obs_setup=obs_setup,
            obs_micro=obs_micro,
            running_seconds=run_sec,
            observed_at=completed_at,
        )

    target = part_profile if (part_profile and is_drifting(part_profile)) else machine_profile
    if is_drifting(target):
        part_label = ""
        if target.part_id is not None:
            part = await session.get(Part, target.part_id)
            if part:
                part_label = f" on {part.part_number}"
        desc = describe_profile(target) or f"speed ratio {float(target.speed_ratio):.2f}x"
        summary = f"{machine.code}{part_label}: PLC telemetry shows {desc}."
        day_key = completed_at.astimezone(UTC).date().isoformat()
        await notify_once(
            session,
            await alert_users(session, "schedule.view"),
            "plc_speed_drift",
            f"{machine.code}: speed/setup drift detected",
            summary + " Adaptive scheduling has adjusted future estimates; ask Ping to calibrate master routing.",
            f"/?machine={machine.code}",
            dedupe_key=f"plc_drift:{machine.id}:{target.part_id or 'all'}:{day_key}",
            severity="warning",
            actionable=True,
        )
        existing_mem = await session.scalar(
            select(FactoryMemory.id).where(
                FactoryMemory.scope_type == "machine",
                FactoryMemory.scope_key == machine.code,
                FactoryMemory.source_type == "plc_drift",
                FactoryMemory.source_id == target.id,
                FactoryMemory.active.is_(True),
            )
        )
        if existing_mem is None:
            session.add(
                FactoryMemory(
                    scope_type="machine",
                    scope_key=machine.code,
                    summary=summary,
                    source_type="plc_drift",
                    source_id=target.id,
                    confidence=Decimal("0.900"),
                )
            )
        # Stage a proactive, human-reviewed routing calibration proposal when part routing is known.
        if target.part_id is not None and routing is not None:
            part_obj = await session.get(Part, target.part_id)
            if part_obj is not None:
                from app.api.action_proposals import draft_proactive

                suggested_cycle = Decimal(
                    f"{max(1.0, float(routing.cycle_seconds_per_part) * float(target.speed_ratio)):.2f}"
                )
                suggested_setup = max(0, int(round(routing.setup_minutes + float(target.setup_overrun_minutes))))
                await draft_proactive(
                    session,
                    "calibrate_routing",
                    {
                        "part_number": part_obj.part_number,
                        "machine_code": machine.code,
                        "cycle_seconds_per_part": str(suggested_cycle),
                        "setup_minutes": suggested_setup,
                        "note": summary,
                    },
                    dedupe_seed=f"{machine.id}:{part_obj.id}:{day_key}",
                )
    return machine_profile


async def load_profiles(
    session: AsyncSession,
    machine_ids: list[UUID],
    part_ids: set[UUID] | None = None,
) -> dict[tuple[UUID, UUID | None], EffectivePerformance]:
    """Load shrunk effective profiles for CP-SAT scheduling keyed by (machine_id, part_id | None)."""
    if not machine_ids:
        return {}
    query = select(MachinePerformanceProfile).where(MachinePerformanceProfile.machine_id.in_(machine_ids))
    if part_ids:
        query = query.where(
            MachinePerformanceProfile.part_id.is_(None) | MachinePerformanceProfile.part_id.in_(part_ids)
        )
    else:
        query = query.where(MachinePerformanceProfile.part_id.is_(None))
    rows = list(await session.scalars(query))
    result: dict[tuple[UUID, UUID | None], EffectivePerformance] = {}
    for row in rows:
        n = row.sample_count
        result[(row.machine_id, row.part_id)] = EffectivePerformance(
            speed_ratio=shrink_ratio(float(row.speed_ratio), n),
            setup_overrun_minutes=shrink_value(float(row.setup_overrun_minutes), n),
            setup_p80_minutes=shrink_value(float(row.setup_p80_minutes), n),
            micro_stop_rate=shrink_value(float(row.micro_stop_rate), n),
            sample_count=n,
        )
    return result


async def machine_performance_summary(session: AsyncSession, machine_id: UUID) -> MachinePerformanceOut:
    profile = await session.scalar(
        select(MachinePerformanceProfile).where(
            MachinePerformanceProfile.machine_id == machine_id,
            MachinePerformanceProfile.part_id.is_(None),
        )
    )
    if profile is None:
        return MachinePerformanceOut()
    return MachinePerformanceOut(
        speed_ratio=shrink_ratio(float(profile.speed_ratio), profile.sample_count),
        setup_overrun_minutes=round(shrink_value(float(profile.setup_overrun_minutes), profile.sample_count), 1),
        setup_p80_minutes=round(shrink_value(float(profile.setup_p80_minutes), profile.sample_count), 1),
        micro_stop_rate=round(shrink_value(float(profile.micro_stop_rate), profile.sample_count), 4),
        sample_count=profile.sample_count,
        observed_running_seconds=int(profile.observed_running_seconds or 0),
        last_observed_at=profile.last_observed_at,
        drift_alert=is_drifting(profile),
        summary=describe_profile(profile),
    )
