"""What if? checks on an order whose plan is waiting for approval. Read only: nothing is saved.

Each check plans the order again under one change and gives the new finish date. Other orders keep
the machine times they have booked.
"""

from collections import defaultdict
from datetime import date, timedelta
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.material.service import UNKNOWN_READY_DATE, forecast, order_requirements, requirements
from app.agents.planning.calendar import Window
from app.agents.planning.options import HOUR, OUT_OF_TIME, Candidate, Scenario
from app.agents.planning.service import load_scenario, option_slots, propose_unsaved
from app.core.config import settings
from app.models import Order, OrderLine, PlanOption
from app.schemas.api import (
    MachineStopCheck,
    OrderWhatIfRequest,
    OrderWhatIfResult,
    OvertimeCheck,
    RushOrderCheck,
)
from app.schemas.contracts import ReplanForMachinePayload

# Plans made in normal shifts that move nothing: planning one again takes a single fast solver run.
NORMAL_PLANS = {"as_requested", "delay"}


async def order_what_if(session: AsyncSession, order: Order, request: OrderWhatIfRequest) -> OrderWhatIfResult:
    plan = await session.scalar(
        select(PlanOption).where(
            PlanOption.order_id == order.id,
            PlanOption.status == "proposed",
            PlanOption.is_recommended.is_(True),
        )
    )
    if plan is None:
        raise ValueError("This order has no plan to check.")
    lines = await session.scalars(
        select(OrderLine).where(OrderLine.order_id == order.id).order_by(OrderLine.line_number, OrderLine.id)
    )
    items = [(line.part_id, line.quantity) for line in lines]
    material = await forecast(session, await order_requirements(session, order.id), order_id=order.id)
    if material.ready_date == UNKNOWN_READY_DATE:
        raise ValueError("A short material has no known arrival date, so the finish date cannot be worked out.")

    async def scenario_for(due: date | None, outage: ReplanForMachinePayload | None = None) -> Scenario:
        scenario = await load_scenario(
            session, items, material.start_date, due, order=order,
            approval_lead_minutes=settings.plan_approval_lead_minutes, outage=outage,
        )
        # Someone is waiting on the screen. With one worker an overtime search often runs out of time.
        scenario.solver_workers = 2
        return scenario

    if isinstance(request, OvertimeCheck):
        target = plan.finish_date - timedelta(days=request.days_sooner)
        scenario = await scenario_for(target)
        candidates, reasons = [], {}
        # propose() aims for a later date when the target has already passed, which is not what was asked.
        if scenario.due_cutoff() > scenario.now:
            candidates, reasons = await propose_unsaved(session, scenario, allow_moves=False, allow_split=False)
        in_time = [option for option in candidates if option.finish_date <= target]
        chosen = min(in_time, key=lambda option: (option.overtime_seconds, option.finish), default=None)
    else:
        if isinstance(request, MachineStopCheck):
            scenario = await scenario_for(order.due_date, await planned_stop(session, order, plan, request))
        else:
            scenario = await scenario_for(order.due_date)
            scenario.extra_blocked = await rush_windows(session, scenario, request)
        chosen, reasons = await plan_again(session, scenario, plan.option_type)

    return OrderWhatIfResult(
        plan_finish_date=plan.finish_date,
        due_date=order.due_date,
        new_finish_date=chosen.finish_date if chosen else None,
        overtime_hours=(chosen.overtime_seconds / HOUR).quantize(plan.overtime_hours) if chosen else None,
        overtime_cost=(
            chosen.extra_cost if chosen and scenario.config["overtime_rate_per_hour"] > 0 else None
        ),
        out_of_time=chosen is None and any(reason.startswith(OUT_OF_TIME) for reason in reasons.values()),
    )


async def planned_stop(
    session: AsyncSession, order: Order, plan: PlanOption, request: MachineStopCheck
) -> ReplanForMachinePayload:
    """The stop begins when this order's first job on the machine should begin: the worst moment for it."""
    starts = [
        slot.start_at
        for slot in await option_slots(session, plan.id)
        if slot.order_id == order.id and slot.machine_id == request.machine_id
    ]
    if not starts:
        raise ValueError("This plan does not use that machine.")
    return ReplanForMachinePayload(
        machine_id=request.machine_id,
        unavailable_from=min(starts),
        unavailable_to=min(starts) + timedelta(days=request.days),
    )


async def rush_windows(
    session: AsyncSession, scenario: Scenario, request: RushOrderCheck
) -> dict[UUID, list[Window]]:
    """The machine times a rush order would take if it were planned before this order."""
    items = [(request.part_id, request.quantity)]
    material = await forecast(session, await requirements(session, items))
    if material.ready_date == UNKNOWN_READY_DATE:
        raise ValueError("The rush order needs a material with no known arrival date.")
    rush = await load_scenario(
        session, items, material.start_date, None, approval_lead_minutes=settings.plan_approval_lead_minutes
    )
    rush.locked = scenario.locked  # leaves out this order's own bookings, which the rush order goes ahead of
    candidates, reasons = await propose_unsaved(session, rush, what_if=True)
    if not candidates:
        raise ValueError(f"The rush order could not be planned: {next(iter(reasons.values()), 'no schedule was found')}.")
    windows = defaultdict(list)
    for slot in candidates[0].placements:
        windows[slot.machine_id].append((slot.start, slot.end))
    return dict(windows)


async def plan_again(session: AsyncSession, scenario: Scenario, kind: str) -> tuple[Candidate | None, dict[str, str]]:
    """The same kind of plan as the one waiting, or the normal plan when that kind no longer works."""
    if kind in NORMAL_PLANS:
        candidates, reasons = await propose_unsaved(session, scenario, what_if=True)
    else:
        candidates, reasons = await propose_unsaved(session, scenario)
    by_kind = {option.kind: option for option in candidates}
    return by_kind.get(kind) or by_kind.get("delay"), reasons
