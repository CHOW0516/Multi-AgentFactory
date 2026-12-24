"""Load planning data, persist proposals, and atomically lock a selected schedule."""

import asyncio
import logging
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from functools import partial
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import delete, func, or_, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.maintenance.repair import expected_end, typical_repair_hours
from app.agents.material.service import UNKNOWN_READY_DATE, forecast, order_requirements, requirements
from app.agents.monitoring import reported_output
from app.agents.monitoring.performance import load_profiles
from app.agents.planning.calendar import Window, calendar, overlaps, utc
from app.agents.planning.confidence import SimJob, as_dict, confidence_for, promise_date
from app.agents.planning.options import (
    HOUR,
    MAX_DAYS_LATER_TO_SAVE,
    OUT_OF_TIME,
    Candidate,
    InterruptedJob,
    Scenario,
    propose,
    slot_snapshot,
)
from app.agents.planning.solver import Job
from app.api.settings import effective_settings
from app.core.audit import write_audit
from app.core.config import settings
from app.core.permissions import alert_users
from app.models import (
    CLOSED_ORDER_STATES,
    AuditLog,
    Holiday,
    Machine,
    MaintenanceEvent,
    Material,
    Order,
    OrderLine,
    PlanOption,
    Routing,
    ScheduleSlot,
    Shift,
)
from app.orchestrator.outbox import emit, notify
from app.schemas.api import WhatIfRequest, WhatIfResult
from app.schemas.contracts import (
    EstimateFinishResult,
    PlanOrderResult,
    RecheckResult,
    ReplanForMachinePayload,
    ReplanForMachineResult,
)

logger = logging.getLogger(__name__)
FAR_FUTURE = datetime.max.replace(tzinfo=UTC)
# Checks that save nothing wait here for a turn, so many at once leave threads for logins and real planning.
CHECKS = ThreadPoolExecutor(4, thread_name_prefix="plan-check")


async def serialize_writes(session: AsyncSession) -> None:
    # Keep approval writes serial even if another planning process is accidentally started.
    await session.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended('agent.planning.schedule', 0))")
    )


async def maintenance_windows(
    session: AsyncSession,
    machines: list[Machine],
    start: datetime,
    end: datetime = FAR_FUTURE,
) -> dict[UUID, list[Window]]:
    rows = await session.scalars(
        select(MaintenanceEvent).where(
            MaintenanceEvent.machine_id.in_([machine.id for machine in machines]),
            MaintenanceEvent.start_at < end,
            or_(MaintenanceEvent.end_at.is_(None), MaintenanceEvent.end_at > start),
        )
    )
    rows = list(rows)
    # An open breakdown ends after the machine's typical repair, not never (planned work without
    # an end still blocks until someone sets one).
    now = datetime.now(UTC)
    min_minutes = (await effective_settings(session))["breakdown_min_minutes"]
    repairs = await typical_repair_hours(session, [machine.id for machine in machines], now, min_minutes)
    blocks: dict[UUID, list[Window]] = defaultdict(list)
    short_stop = set()  # machines whose stop is still too short to count as a breakdown
    for row in rows:
        end = row.end_at
        if (
            end is None
            and row.maintenance_type == "breakdown"
            and now - row.start_at < timedelta(minutes=min_minutes)
        ):
            short_stop.add(row.machine_id)
            continue
        if end is None:
            end = (
                expected_end(row.start_at, max(now, start), repairs.get(row.machine_id))
                if row.maintenance_type == "breakdown"
                else FAR_FUTURE
            )
        blocks[row.machine_id].append((row.start_at, end))
    for machine in machines:
        if machine.id in short_stop:
            continue
        if machine.status in {"down", "maintenance"} and not any(
            left <= start < right for left, right in blocks[machine.id]
        ):
            end = (
                expected_end(start, start, repairs.get(machine.id))
                if machine.status == "down"
                else FAR_FUTURE
            )
            blocks[machine.id].append((start, end))
    return dict(blocks)


async def interrupted_jobs(
    session: AsyncSession, order_id: UUID, machines: list[Machine], stops: dict[UUID, list[Window]], now: datetime
) -> list[InterruptedJob]:
    """Started, unfinished jobs of this order that a machine stop cuts off.

    Either the stop still covers part of the planned time, or a breakdown did and the planned time is over.
    """
    codes = {machine.id: machine.code for machine in machines}
    started = await session.scalars(
        select(ScheduleSlot)
        .where(
            ScheduleSlot.order_id == order_id,
            ScheduleSlot.status == "locked",
            ScheduleSlot.start_at <= now,
            ScheduleSlot.quantity > 0,
        )
        .order_by(ScheduleSlot.start_at, ScheduleSlot.id)
    )
    found = []
    for slot in started:
        finished = await reported_output(session, slot)
        if finished is not None and finished >= slot.quantity:
            continue
        if slot.end_at > now:
            stopped = any(overlaps((now, slot.end_at), window) for window in stops.get(slot.machine_id, []))
        else:
            stopped = await session.scalar(
                select(MaintenanceEvent.id)
                .where(
                    MaintenanceEvent.machine_id == slot.machine_id,
                    MaintenanceEvent.maintenance_type == "breakdown",
                    MaintenanceEvent.start_at < slot.end_at,
                    or_(MaintenanceEvent.end_at.is_(None), MaintenanceEvent.end_at > slot.start_at),
                )
                .limit(1)
            ) is not None
        if stopped:
            found.append(InterruptedJob(slot, codes[slot.machine_id], finished))
    return found


async def load_scenario(
    session: AsyncSession,
    items: list[tuple[UUID, Decimal]],
    ready: date,
    due: date | None,
    *,
    order: Order | None = None,
    approval_lead_minutes: int = 0,
    outage: ReplanForMachinePayload | None = None,
    extra_blocked: dict[UUID, list[Window]] | None = None,
) -> Scenario:
    # Round up to a minute so a result published at the current instant can still be locked.
    actual_now = datetime.now(UTC)
    now = actual_now.replace(second=0, microsecond=0) + timedelta(minutes=1)
    routes: dict[UUID, list[Routing]] = defaultdict(list)
    from app.orchestrator.design import design_for_order, design_routes

    design = await design_for_order(session, order.id) if order else None
    routing = design_routes(design) if design else await session.scalars(
        select(Routing).where(Routing.part_id.in_({item[0] for item in items})).order_by(Routing.step_number)
    )
    for row in routing:
        if row.setup_minutes < 0 or row.cycle_seconds_per_part < 0:
            raise ValueError("Routings require non-negative setup and cycle times")
        routes[row.part_id].append(row)
    machines = list(await session.scalars(select(Machine).order_by(Machine.code)))
    maintenance = await maintenance_windows(session, machines, now)
    if outage:
        maintenance.setdefault(outage.machine_id, []).append(
            (outage.unavailable_from, outage.unavailable_to or FAR_FUTURE)
        )
    locked = list(
        await session.scalars(
            select(ScheduleSlot).where(
                ScheduleSlot.status == "locked",
                ScheduleSlot.end_at > actual_now,
            )
        )
    )
    replaces, remaining, interrupted, late_until = [], None, [], None
    if order and outage and outage.late_order_id == order.id:
        # This order's running job is late: its next steps cannot start before that job ends.
        late_until = outage.unavailable_to
    if order:
        # Own future slots can be replaced by an approved replan. Active slots retain their capacity.
        replaces = [slot for slot in locked if slot.order_id == order.id and slot.start_at >= now]
        replace_ids = {slot.id for slot in replaces}
        locked = [slot for slot in locked if slot.id not in replace_ids]
        if outage is not None or replaces or order.status == "IN_PRODUCTION":
            history = await session.scalar(
                select(ScheduleSlot.id)
                .where(
                    ScheduleSlot.order_id == order.id,
                    or_(
                        ScheduleSlot.status == "done",
                        (ScheduleSlot.status == "locked") & (ScheduleSlot.start_at <= actual_now),
                    ),
                )
                .limit(1)
            )
            if history is not None or order.status == "IN_PRODUCTION":
                if late_until is None:  # a late job is still running, so nothing of it is planned again
                    interrupted = await interrupted_jobs(session, order.id, machines, maintenance, actual_now)
                interrupted_ids = {job.slot.id for job in interrupted}
                locked = [slot for slot in locked if slot.id not in interrupted_ids]
                remaining = [*(job.rest() for job in interrupted), *replaces]
    other_ids = {slot.order_id for slot in locked}
    other_orders = {
        row.id: row for row in await session.scalars(select(Order).where(Order.id.in_(other_ids)))
    }
    config = await effective_settings(session)
    part_ids = {part_id for part_id, _ in items}
    profiles = (
        await load_profiles(session, [machine.id for machine in machines], part_ids)
        if config.get("adaptive_scheduling_enabled", 1) >= 1
        else {}
    )
    return Scenario(
        zone=ZoneInfo(settings.app_timezone),
        # Delay proposed work only. Existing slots above are classified against real time.
        now=now + timedelta(minutes=approval_lead_minutes),
        ready_date=ready,
        due_date=due,
        machines=machines,
        shifts=list(await session.scalars(select(Shift))),
        holidays=set(await session.scalars(select(Holiday.holiday_date))),
        maintenance=maintenance,
        locked=locked,
        jobs=[Job(quantity, routes[part_id], part_id=part_id) for part_id, quantity in items],
        config=config,
        orders=other_orders,
        replaces=replaces,
        remaining=remaining,
        interrupted=interrupted,
        target=order,
        late_until=late_until,
        performance_profiles=profiles,
        extra_blocked=extra_blocked,
    )


def skipped_text(reasons: dict[str, str]) -> str:
    reasons = dict(reasons)
    past_due = " The due date has already passed, so no plan can be on time; overtime, a split or moving other " \
        "orders is offered only when it finishes at least a day sooner." if reasons.pop("past_due", None) else ""
    if not reasons:
        return past_due
    return past_due + (
        " Other options were skipped because "
        + "; ".join(f"{kind.replace('_', ' ')}: {reason}" for kind, reason in reasons.items())
        + "."
    )


ENERGY_NOT_CONFIRMED = (
    "The electricity rates and machine kW are not confirmed in Settings, "
    "so this plan is not recommended for its saving."
)


def explanation_parts(
    candidate: Candidate,
    margin: Decimal,
    missing_costs: list[str],
    reasons: dict[str, str],
    interrupted: list[InterruptedJob],
) -> tuple[str, str]:
    """The delivery sentence and the computed details that follow the option sentence."""
    ready = f"The full order can ship by {candidate.finish_date:%d %B %Y}."
    if candidate.first_finish and candidate.first_quantity is not None:
        ready = (
            f"The first {candidate.first_quantity.normalize():f} units can ship by "
            f"{candidate.first_finish:%d %B %Y} and the rest by {candidate.finish_date:%d %B %Y}."
        )
    detail = [job.sentence() for job in interrupted]
    if candidate.overtime_seconds:
        detail.append(
            f"Overtime is {candidate.overtime_seconds / HOUR:.2f} hours, costing "
            f"{candidate.extra_cost:.2f} {settings.currency}."
        )
    if candidate.energy_kwh is not None and candidate.energy_cost is not None:
        detail.append(
            f"Estimated electricity is {candidate.energy_kwh:.0f} kWh, costing {candidate.energy_cost:.2f} {settings.currency}."
        )
    if candidate.energy_saving:
        detail.append(
            f"That is an estimated {candidate.energy_saving:.2f} {settings.currency} less than the normal plan."
        )
        if not candidate.energy_confirmed:
            detail.append(ENERGY_NOT_CONFIRMED)
    if candidate.days_later > 0:
        later = f"It finishes {candidate.days_later} day(s) later than the normal plan"
        detail.append(f"{later}, so it is offered but not recommended."
                      if candidate.days_later > MAX_DAYS_LATER_TO_SAVE else f"{later}.")
    if candidate.impacted:
        detail.append(f"This option moves {len(candidate.impacted)} other order(s).")
    if candidate.adaptive_notes:
        detail.append("Adjusted from PLC telemetry: " + "; ".join(candidate.adaptive_notes) + ".")
    if missing_costs:
        detail.append("Material cost was estimated as zero for " + ", ".join(missing_costs) + ".")
    if not candidate.optimal:
        detail.append("The solver returned a feasible schedule before it could establish optimality.")
    tail = (" " + " ".join(detail) if detail else "") + skipped_text(reasons)
    return ready, tail


# One plain sentence per option type. These replaced an AI call per option: the AI was not allowed
# to use numbers or dates, so it only reworded what these sentences say, at a cost on every plan.
OPTION_SENTENCES = {
    "as_requested": "This plan meets the requested date with normal shifts.",
    "delay": "This is the earliest date the current machine time and material allow.",
    "split": "This plan ships part of the order early and the rest later.",
    "overtime": "This plan meets the date by adding overtime.",
    "move_other_order": "This plan meets the date by moving other orders later.",
    "cheaper_energy": "This plan still meets the date but keeps heavy machines out of peak tariff hours.",
}


def explanation_text(
    candidate: Candidate, margin: Decimal, missing_costs: list[str], reasons: dict[str, str],
    interrupted: list[InterruptedJob],
) -> str:
    ready, tail = explanation_parts(candidate, margin, missing_costs, reasons, interrupted)
    sentence = OPTION_SENTENCES.get(candidate.kind)
    return ready + (" " + sentence if sentence else "") + tail


async def clear_proposals(session: AsyncSession, order_id: UUID, option_id: UUID | None = None) -> None:
    query = select(PlanOption.id).where(PlanOption.order_id == order_id, PlanOption.status == "proposed")
    if option_id is not None:
        query = query.where(PlanOption.id == option_id)
    ids = list(await session.scalars(query))
    if ids:
        await session.execute(
            delete(ScheduleSlot).where(
                ScheduleSlot.plan_option_id.in_(ids),
                ScheduleSlot.status == "tentative",
            )
        )
        await session.execute(update(PlanOption).where(PlanOption.id.in_(ids)).values(status="discarded"))


async def plan_order(
    session: AsyncSession,
    order_id: UUID,
    material_ready_date: date | None,
    task_id: UUID | None = None,
    *,
    outage: ReplanForMachinePayload | None = None,
    extra_blocked: dict[UUID, list[Window]] | None = None,
    extra_time: bool = False,
) -> PlanOrderResult:
    await serialize_writes(session)
    if task_id is not None:
        audit = await cached_task(session, "plan_order", order_id, task_id)
        if audit:
            return PlanOrderResult.model_validate(audit.after["result"])

    order = await session.get(Order, order_id)
    if order is None:
        raise ValueError("Order not found")
    if order.status in CLOSED_ORDER_STATES:
        raise ValueError(f"Order is {order.status}; it is not planned")
    lines = list(
        await session.scalars(
            select(OrderLine)
            .where(OrderLine.order_id == order_id)
            .order_by(OrderLine.line_number, OrderLine.id)
        )
    )
    if not lines or any(line.part_id is None or line.quantity <= 0 for line in lines):
        raise ValueError("Order requires verified lines with parts and positive quantities")
    items = [(line.part_id, line.quantity) for line in lines]
    # The scheduler uses date.max for "material date unknown"; it then offers no promised option.
    scenario = await load_scenario(
        session,
        items,
        material_ready_date or date.max,
        order.due_date,
        order=order,
        approval_lead_minutes=settings.plan_approval_lead_minutes,
        outage=outage,
        extra_blocked=extra_blocked,
    )
    if extra_time:
        limit = scenario.config["planning_solver_time_limit_seconds"]
        scenario.config = scenario.config | {"planning_solver_time_limit_seconds": limit * 2}
    candidates, reasons = await asyncio.to_thread(propose, scenario)

    needed = await order_requirements(session, order_id)
    materials = list(
        await session.scalars(select(Material).where(Material.id.in_(needed)).order_by(Material.code))
    )
    material_cost = sum(needed[row.id] * (row.unit_cost or 0) for row in materials)
    missing_costs = [row.code for row in materials if row.unit_cost is None]
    revenue = sum(line.quantity * (line.unit_price or 0) for line in lines)
    ids, recommended_id = [], None
    await clear_proposals(session, order_id)
    for candidate in candidates:
        margin = (revenue - material_cost - candidate.total_cost).quantize(Decimal("0.01"))
        option = PlanOption(
            order_id=order_id,
            option_type=candidate.kind,
            finish_date=candidate.finish_date,
            split_quantity_first=candidate.first_quantity,
            split_finish_date_first=candidate.first_finish,
            overtime_hours=(candidate.overtime_seconds / HOUR).quantize(Decimal("0.01")),
            extra_cost=candidate.extra_cost,
            energy_kwh=candidate.energy_kwh,
            energy_cost=candidate.energy_cost,
            margin=margin,
            machine_load=candidate.load,
            impacted_orders=candidate.impacted,
            explanation=None,
            is_recommended=candidate.recommended,
            status="proposed",
        )
        option.explanation = explanation_text(candidate, margin, missing_costs, reasons, scenario.interrupted)
        session.add(option)
        await session.flush()
        displaced = {
            UUID(row["id"]): UUID(impact["order_id"])
            for impact in candidate.impacted
            for row in impact["source_slots"]
        }
        for slot in candidate.placements:
            session.add(
                ScheduleSlot(
                    plan_option_id=option.id,
                    order_id=displaced.get(slot.source_id, order_id),
                    machine_id=slot.machine_id,
                    routing_step=slot.step,
                    quantity=slot.quantity,
                    start_at=slot.start,
                    end_at=slot.end,
                    status="tentative",
                    is_overtime=slot.overtime,
                )
            )
        ids.append(option.id)
        if candidate.recommended:
            recommended_id = option.id
    result = PlanOrderResult(
        plan_option_ids=ids,
        recommended_option_id=recommended_id,
        can_meet_due_date=any(
            order.due_date and candidate.finish_date <= order.due_date for candidate in candidates
        ),
        timed_out=not candidates and any(OUT_OF_TIME in reason for reason in reasons.values()),
    )
    await write_audit(
        session,
        "planning",
        "plan_order",
        "orders",
        order_id,
        None,
        {
            "task_id": str(task_id) if task_id else None,
            "result": result.model_dump(mode="json"),
            "skipped": reasons,
            "material_prices": {str(m.id): str(m.unit_cost) if m.unit_cost is not None else None for m in materials},
            "replaced_slots": [slot_snapshot(slot) for slot in scenario.replaces],
            "interrupted_slots": [
                slot_snapshot(job.slot) | {"finished": job.finished or 0} for job in scenario.interrupted
            ],
        },
    )
    return result


async def cached_task(session: AsyncSession, action: str, entity_id: UUID, task_id: UUID) -> AuditLog | None:
    return await session.scalar(
        select(AuditLog)
        .where(
            AuditLog.agent == "planning",
            AuditLog.action == action,
            AuditLog.entity_id == str(entity_id),
            AuditLog.after["task_id"].as_string() == str(task_id),
        )
        .limit(1)
    )


async def option_slots(session: AsyncSession, option_id: UUID) -> list[ScheduleSlot]:
    return list(
        await session.scalars(
            select(ScheduleSlot)
            .where(ScheduleSlot.plan_option_id == option_id)
            .order_by(ScheduleSlot.start_at, ScheduleSlot.id)
        )
    )


class StalePlan(ValueError):
    """The plan was valid when it was made, but the schedule has changed since. A new plan is needed."""

    def __init__(self, changes: list[str]):
        super().__init__("; ".join(changes))
        self.changes = changes


async def validate_plan(
    session: AsyncSession,
    order_id: UUID,
    option: PlanOption,
    slots: list[ScheduleSlot],
) -> tuple[list[str], list[ScheduleSlot], dict[UUID, int]]:
    """What changed since the plan was made, the slots it replaces, and the finished pieces per interrupted slot."""
    if option.status != "proposed" or not slots or any(slot.status != "tentative" for slot in slots):
        return ["The selected plan has no active tentative schedule."], [], {}
    now = datetime.now(UTC)
    changes = []
    if any(slot.start_at < now for slot in slots):
        changes.append("The tentative schedule starts in the past.")
    start, end = min(slot.start_at for slot in slots), max(slot.end_at for slot in slots)
    machine_ids = {slot.machine_id for slot in slots}
    machines = list(
        await session.scalars(select(Machine).where(Machine.id.in_(machine_ids)).order_by(Machine.id))
    )
    codes = {machine.id: machine.code for machine in machines}
    maintenance = await maintenance_windows(session, machines, min(start, now), end)
    locked = list(
        await session.scalars(
            select(ScheduleSlot).where(
                ScheduleSlot.status == "locked",
                or_(ScheduleSlot.machine_id.in_(machine_ids), ScheduleSlot.order_id == order_id),
                ScheduleSlot.end_at > min(start, now),
            )
        )
    )
    saved = {
        UUID(row["id"]): row for impact in option.impacted_orders for row in impact.get("source_slots", [])
    }
    audit = await session.scalar(
        select(AuditLog)
        .where(
            AuditLog.agent == "planning",
            AuditLog.action == "plan_order",
            AuditLog.entity_id == str(order_id),
            AuditLog.after["result"]["plan_option_ids"].contains([str(option.id)]),
        )
        .limit(1)
    )
    interrupted = {}
    if audit is not None:
        interrupted = {UUID(row["id"]): row for row in audit.after.get("interrupted_slots", [])}
        saved.update({UUID(row["id"]): row for row in audit.after.get("replaced_slots", [])})
        prices = audit.after.get("material_prices")
        if prices:
            # Read scalar values from the database even if older Material objects
            # remain in this session. Hold prices stable through the lock decision.
            current = await session.execute(
                select(Material.id, Material.unit_cost)
                .where(Material.id.in_([UUID(key) for key in prices]))
                .order_by(Material.id)
                .with_for_update(read=True)
            )
            expected = {key: Decimal(cost) if cost is not None else None for key, cost in prices.items()}
            if {str(mid): cost for mid, cost in current} != expected:
                changes.append("Material prices changed. Recalculate the margin before approval.")
    actual = {slot.id: slot for slot in locked}
    for slot_id, snapshot in saved.items():
        found = actual.get(slot_id)
        if found is None or found.start_at <= now or slot_snapshot(found) != snapshot:
            changes.append(f"Schedule slot {slot_id} changed before it could be replaced.")
    if any(slot.order_id == order_id and slot.start_at > now and slot.id not in saved for slot in locked):
        changes.append("This order acquired new locked work after this plan was prepared.")
    for slot_id, snapshot in interrupted.items():
        found = await session.get(ScheduleSlot, slot_id)
        if found is None or slot_snapshot(found) | {"finished": snapshot["finished"]} != snapshot:
            changes.append(f"Schedule slot {slot_id} changed before it could be replaced.")
    replace = [slot for slot in locked if slot.id in saved]
    replaced_ids = {slot.id for slot in replace} | set(interrupted)
    retained: dict[UUID, list[Window]] = defaultdict(list)
    for slot in locked:
        if slot.id not in replaced_ids:
            retained[slot.machine_id].append((slot.start_at, slot.end_at))

    shifts = list(await session.scalars(select(Shift)))
    holidays = set(await session.scalars(select(Holiday.holiday_date)))
    regular, extra = calendar(start, end, ZoneInfo(settings.app_timezone), shifts, holidays)
    for slot in slots:
        slot_window = (slot.start_at, slot.end_at)
        if not any(
            left <= slot.start_at and slot.end_at <= right
            for left, right in (extra if slot.is_overtime else regular)
        ):
            changes.append(f"Calendar changed for machine {codes[slot.machine_id]}.")
        if any(overlaps(slot_window, window) for window in maintenance.get(slot.machine_id, [])):
            changes.append(f"Machine {codes[slot.machine_id]} is unavailable during a proposed slot.")
        if any(overlaps(slot_window, window) for window in retained[slot.machine_id]):
            changes.append(f"Another order took a proposed slot on machine {codes[slot.machine_id]}.")
    return list(dict.fromkeys(changes)), replace, {key: row["finished"] for key, row in interrupted.items()}


async def recheck_plan(session: AsyncSession, order_id: UUID, option_id: UUID) -> RecheckResult:
    option = await session.get(PlanOption, option_id)
    if option is None or option.order_id != order_id:
        changes = ["The selected plan option was not found."]
    else:
        changes, _, _ = await validate_plan(session, order_id, option, await option_slots(session, option_id))
    result = RecheckResult(valid=not changes, changes=changes)
    await write_audit(
        session,
        "planning",
        "recheck_plan",
        "orders",
        order_id,
        None,
        {"plan_option_id": str(option_id), **result.model_dump(mode="json")},
    )
    return result


async def lock_plan(
    session: AsyncSession, order_id: UUID, option_id: UUID | None = None, *, approved_promise: date | None = None
) -> None:
    await serialize_writes(session)
    if option_id is None:
        option_id = await session.scalar(
            select(PlanOption.id)
            .where(
                PlanOption.order_id == order_id,
                PlanOption.is_recommended.is_(True),
                PlanOption.status.in_(["proposed", "chosen"]),
            )
            .order_by(PlanOption.created_at.desc(), PlanOption.id)
            .limit(1)
        )
    option = await session.get(PlanOption, option_id) if option_id else None
    if option is None or option.order_id != order_id:
        raise ValueError("Selected plan option was not found")
    target = await session.get(Order, order_id)
    if target is None or target.status in CLOSED_ORDER_STATES:
        raise ValueError("The order is closed; its plan cannot be locked")
    if option.status == "chosen":
        return
    slots = await option_slots(session, option.id)
    changes, replace, interrupted = await validate_plan(session, order_id, option, slots)
    if changes:
        raise StalePlan(changes)
    for slot in replace:
        await session.delete(slot)
    for slot_id, finished in interrupted.items():
        # The new plan makes the rest, so the stopped job ends here with what it really made.
        stopped = await session.get(ScheduleSlot, slot_id)
        stopped.quantity = Decimal(finished)
        stopped.end_at = min(stopped.end_at, datetime.now(UTC))
    for slot in slots:
        slot.status = "locked"
    await session.execute(
        update(PlanOption)
        .where(
            PlanOption.order_id == order_id,
            PlanOption.status == "chosen",
        )
        .values(status="discarded")
    )
    option.status = "chosen"
    await session.flush()
    await clear_proposals(session, order_id)
    order = await session.get(Order, order_id, with_for_update={"key_share": True})
    old_finish = order.promised_date
    order.promised_date = approved_promise or await promise_date(session, option, order, datetime.now(UTC))
    await write_audit(
        session,
        "planning",
        "lock_plan",
        "orders",
        order_id,
        {"promised_date": str(old_finish) if old_finish is not None else None},
        {
            "plan_option_id": str(option.id),
            "promised_date": str(order.promised_date),
            "replaced_slots": [str(slot.id) for slot in replace],
        },
    )
    for impact in option.impacted_orders:
        moved = await session.get(Order, UUID(impact["order_id"]), with_for_update={"key_share": True})
        if moved:
            old_finish = moved.promised_date
            moved.promised_date = date.fromisoformat(impact["new_finish"])
            await write_audit(
                session,
                "planning",
                "move_locked_order",
                "orders",
                moved.id,
                {"promised_date": str(old_finish) if old_finish is not None else None},
                {"promised_date": impact["new_finish"], "plan_option_id": str(option.id)},
            )


async def release_plan(session: AsyncSession, order_id: UUID, option_id: UUID | None = None) -> None:
    await serialize_writes(session)
    await clear_proposals(session, order_id, option_id)
    await write_audit(
        session,
        "planning",
        "release_plan",
        "orders",
        order_id,
        None,
        {"plan_option_id": str(option_id) if option_id else None},
    )


async def late_job_needs_decision(session: AsyncSession, option_ids: list[UUID]) -> bool:
    """A late job only needs the manager when the order can no longer meet its due date with normal shifts.

    No options means there is no unstarted work to move, so there is nothing to decide either.
    """
    if not option_ids:
        return False
    kinds = set(await session.scalars(select(PlanOption.option_type).where(PlanOption.id.in_(option_ids))))
    return "as_requested" not in kinds


async def _as_requested_option(session: AsyncSession, option_ids: list[UUID]) -> PlanOption | None:
    if not option_ids:
        return None
    return await session.scalar(
        select(PlanOption)
        .where(
            PlanOption.id.in_(option_ids),
            PlanOption.option_type == "as_requested",
            PlanOption.overtime_hours == 0,
        )
        .limit(1)
    )


async def replan_for_machine(
    session: AsyncSession,
    payload: ReplanForMachinePayload,
    task_id: UUID | None = None,
) -> ReplanForMachineResult:
    await serialize_writes(session)
    machine_id = payload.machine_id
    if task_id is not None:
        audit = await cached_task(session, "replan_for_machine", machine_id, task_id)
        if audit:
            return ReplanForMachineResult.model_validate(audit.after["result"])
    order_ids = list(
        await session.scalars(
            select(ScheduleSlot.order_id)
            .where(
                ScheduleSlot.machine_id == machine_id,
                ScheduleSlot.status.in_(["locked", "tentative"]),
                ScheduleSlot.end_at > payload.unavailable_from,
                ScheduleSlot.start_at < (payload.unavailable_to or FAR_FUTURE),
            )
            .distinct()
            .order_by(ScheduleSlot.order_id)
        )
    )
    late_order_id = payload.late_order_id
    if late_order_id is not None:
        if late_order_id not in order_ids:
            order_ids.append(late_order_id)
        # A late job must not touch a plan that someone is deciding on: planning again would discard its options
        # (leaving an approval with nothing to approve) or book it without approval. Approving rechecks the plan.
        undecided = set(await session.scalars(
            select(PlanOption.order_id).where(PlanOption.order_id.in_(order_ids), PlanOption.status == "proposed")
        ))
        order_ids = [order_id for order_id in order_ids if order_id not in undecided]

    # Sort impacted orders by priority then due date so joint reservations respect urgency.
    order_map = {
        row.id: row
        for row in await session.scalars(select(Order).where(Order.id.in_(order_ids)))
    } if order_ids else {}
    order_ids.sort(
        key=lambda oid: (
            order_map[oid].priority if oid in order_map else 99,
            order_map[oid].due_date or date.max if oid in order_map else date.max,
            oid,
        )
    )

    config = await effective_settings(session)
    overrun_minutes = (
        (payload.unavailable_to - payload.unavailable_from).total_seconds() / 60.0
        if payload.unavailable_to is not None
        else None
    )
    tier1_eligible = (
        late_order_id is not None
        and config.get("auto_ripple_enabled", 1) >= 1
        and overrun_minutes is not None
        and 0 < overrun_minutes <= float(config.get("auto_ripple_max_minutes", 180))
    )

    # Plan sequentially while carrying forward tentative machine reservations to avoid self-collisions.
    reserved_windows: dict[UUID, list[Window]] = defaultdict(list)
    # Two outages can be processed before either replacement is approved. Respect
    # the recommended replacement for other locked jobs, not every alternative
    # or a speculative new order. Current jobs will replace their own proposals.
    if order_ids:
        locked_orders = select(ScheduleSlot.order_id).where(ScheduleSlot.status == "locked")
        pending = await session.execute(
            select(ScheduleSlot.machine_id, ScheduleSlot.start_at, ScheduleSlot.end_at)
            .join(PlanOption, ScheduleSlot.plan_option_id == PlanOption.id)
            .where(
                ScheduleSlot.status == "tentative",
                ScheduleSlot.end_at > datetime.now(UTC),
                PlanOption.status == "proposed",
                PlanOption.is_recommended.is_(True),
                PlanOption.order_id.in_(locked_orders),
                PlanOption.order_id.not_in(order_ids),
            )
        )
        for mid, start, end in pending:
            reserved_windows[mid].append((start, end))
    planned_results: dict[UUID, PlanOrderResult] = {}
    tier1_options: dict[UUID, PlanOption] = {}
    all_safe_for_auto_ripple = tier1_eligible

    for order_id in order_ids:
        needed = await order_requirements(session, order_id)
        report = await forecast(session, needed, order_id=order_id)
        res = await plan_order(
            session,
            order_id,
            report.start_date,
            outage=payload,
            extra_blocked=dict(reserved_windows) if reserved_windows else None,
        )
        planned_results[order_id] = res
        chosen_for_reserve: UUID | None = None
        if tier1_eligible:
            safe_opt = await _as_requested_option(session, res.plan_option_ids)
            if safe_opt is not None and not safe_opt.impacted_orders:
                tier1_options[order_id] = safe_opt
                chosen_for_reserve = safe_opt.id
            elif res.plan_option_ids:
                all_safe_for_auto_ripple = False
                chosen_for_reserve = res.recommended_option_id or res.plan_option_ids[0]
        elif res.plan_option_ids:
            chosen_for_reserve = res.recommended_option_id or res.plan_option_ids[0]

        if chosen_for_reserve is not None:
            for slot in await option_slots(session, chosen_for_reserve):
                reserved_windows[slot.machine_id].append((slot.start_at, slot.end_at))

    # Tier-1 Autonomous Auto-Ripple: atomically shift downstream locked slots when all due dates hold at $0 OT.
    auto_shifted: list[str] = []
    if tier1_eligible and all_safe_for_auto_ripple and tier1_options:
        machine = await session.get(Machine, machine_id)
        code = machine.code if machine else str(machine_id)
        for order_id, safe_opt in tier1_options.items():
            try:
                await lock_plan(session, order_id, safe_opt.id)
                order_obj = order_map.get(order_id)
                auto_shifted.append(order_obj.order_number if order_obj else str(order_id))
            except ValueError as err:
                logger.warning("Auto-ripple lock skipped for %s: %s", order_id, err)
                all_safe_for_auto_ripple = False
                break
        if all_safe_for_auto_ripple and auto_shifted:
            await write_audit(
                session,
                "planning",
                "auto_ripple_shift",
                "machines",
                machine_id,
                None,
                {
                    "orders": auto_shifted,
                    "overrun_minutes": round(overrun_minutes or 0, 1),
                    "late_order_id": str(late_order_id),
                },
            )
            emit(
                session,
                "event.factory_action.applied",
                {"kind": "auto_ripple_shift"},
                actor="planning",
            )
            notify(
                session,
                await alert_users(session, "schedule.view"),
                "auto_ripple_shift",
                f"Auto-shifted {len(auto_shifted)} order(s) on {code}",
                f"Downstream jobs ({', '.join(auto_shifted)}) shifted to absorb a {overrun_minutes:.0f}-minute overrun; all due dates remain on time with zero overtime.",
                "/schedule",
            )
            result = ReplanForMachineResult(affected_order_ids=[], plan_option_ids_by_order={})
            await write_audit(
                session,
                "planning",
                "replan_for_machine",
                "machines",
                machine_id,
                None,
                {
                    "task_id": str(task_id) if task_id else None,
                    "auto_shifted": auto_shifted,
                    "result": result.model_dump(mode="json"),
                },
            )
            return result

    by_order = {}
    for order_id in order_ids:
        res = planned_results[order_id]
        if late_order_id is not None and not await late_job_needs_decision(session, res.plan_option_ids):
            await clear_proposals(session, order_id)
            continue
        by_order[str(order_id)] = res.plan_option_ids
    affected = [order_id for order_id in order_ids if str(order_id) in by_order]
    result = ReplanForMachineResult(affected_order_ids=affected, plan_option_ids_by_order=by_order)
    await write_audit(
        session,
        "planning",
        "replan_for_machine",
        "machines",
        machine_id,
        None,
        {
            "task_id": str(task_id) if task_id else None,
            "result": result.model_dump(mode="json"),
        },
    )
    return result


async def propose_unsaved(session: AsyncSession, scenario: Scenario, **limits) -> tuple[list[Candidate], dict[str, str]]:
    """Plan for a read-only check. A plan can take half a minute, so give the database connection back first."""
    await session.commit()
    return await asyncio.get_running_loop().run_in_executor(CHECKS, partial(propose, scenario, **limits))


async def predicted_finish(session: AsyncSession, order_id: UUID, ready: date) -> date | None:
    """Read-only estimate of when a waiting order would finish once its material arrives. Saves nothing."""
    order = await session.get(Order, order_id)
    if order is None or order.status in CLOSED_ORDER_STATES:
        return None
    lines = list(await session.scalars(select(OrderLine).where(OrderLine.order_id == order_id)))
    if not lines or any(line.part_id is None or line.quantity <= 0 for line in lines):
        return None
    items = [(line.part_id, line.quantity) for line in lines]
    try:
        scenario = await load_scenario(session, items, ready, order.due_date, order=order)
        options, _ = await propose_unsaved(session, scenario, what_if=True)
    except ValueError:
        return None
    return options[0].finish_date if options else None


async def estimate_finish(session: AsyncSession, order_id: UUID, ready: date) -> EstimateFinishResult:
    """A confirmed order lost material that is back on `ready`: does its booked plan still hold? Saves nothing."""
    zone = ZoneInfo(settings.app_timezone)
    first_start, last_end = (await session.execute(
        select(func.min(ScheduleSlot.start_at), func.max(ScheduleSlot.end_at))
        .where(ScheduleSlot.order_id == order_id, ScheduleSlot.status == "locked")
    )).one()
    if first_start is not None and first_start >= utc(ready, time.min, zone):
        config = await effective_settings(session)
        finish = (last_end + timedelta(hours=config["qc_buffer_hours"])).astimezone(zone).date()
        return EstimateFinishResult(
            finish_date=finish + timedelta(days=config["shipping_buffer_days"]), plan_holds=True)
    return EstimateFinishResult(finish_date=await predicted_finish(session, order_id, ready), plan_holds=False)


async def what_if(session: AsyncSession, request: WhatIfRequest) -> WhatIfResult:
    quantity = request.quantity
    if (
        quantity <= 0
        or quantity >= Decimal("100000000000")
        or quantity != quantity.quantize(Decimal("0.001"))
    ):
        raise ValueError("Quantity must be positive with at most three decimal places")
    items = [(request.part_id, quantity)]
    report = await forecast(session, await requirements(session, items))
    if report.ready_date == UNKNOWN_READY_DATE:
        raise ValueError("A material shortage has no supplier lead time")
    scenario = await load_scenario(session, items, report.ready_date, request.due_date)
    options, reasons = await propose_unsaved(session, scenario, what_if=True)
    if not options:
        raise ValueError(next(iter(reasons.values()), "No schedule could be found"))
    candidate = options[0]
    prefix = (
        "Earliest delivery"
        if candidate.optimal
        else "Best feasible delivery found within the solver time limit"
    )
    confidence = await confidence_for(
        session,
        [SimJob(row.machine_id, row.step, row.start, row.end, True) for row in candidate.placements],
        request.due_date,
        f"{request.part_id}-{quantity}-{request.due_date}",
    )
    return WhatIfResult(
        can_meet_due_date=candidate.finish_date <= request.due_date,
        earliest_finish_date=candidate.finish_date,
        material_ready_date=report.ready_date,
        explanation=f"{prefix} is {candidate.finish_date:%d %B %Y}.",
        confidence=as_dict(confidence),
    )
