"""Why an order has no plan to approve, and what fixes it. Plain checks on the records, no AI calls."""

from collections import defaultdict
from dataclasses import dataclass
from datetime import UTC, datetime
from difflib import get_close_matches

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.planning.options import NO_LEAD_TIME, NO_WORK_LEFT, OUT_OF_TIME, STEP_INTERRUPTED
from app.agents.planning.service import FAR_FUTURE, maintenance_windows
from app.models import AuditLog, Machine, MaintenanceEvent, Order, OrderLine, Part, Routing, Shift
from app.orchestrator.design import design_for_order, design_routes


@dataclass
class NoPlanCause:
    reason: str
    fix: str
    ping_prompt: str | None = None  # what to ask Ping, when a card of Ping's can do the fix
    replan_helps: bool = False  # False: Re-plan fails again until the fix is done
    path: str | None = None  # where the fix is done, when that is not the order page
    target: str | None = None


async def last_planning(session: AsyncSession, order_id) -> dict:
    return await session.scalar(
        select(AuditLog.after)
        .where(AuditLog.agent == "planning", AuditLog.action == "plan_order", AuditLog.entity_id == str(order_id))
        .order_by(AuditLog.created_at.desc())
        .limit(1)
    ) or {}


async def machine_steps(session: AsyncSession, order: Order) -> tuple[list[str], list[str]]:
    """The machine types this order needs, in step order, and its parts that have no steps at all."""
    parts = dict((await session.execute(
        select(OrderLine.part_id, Part.part_number).join(Part, Part.id == OrderLine.part_id)
        .where(OrderLine.order_id == order.id).order_by(OrderLine.line_number)
    )).all())
    design = await design_for_order(session, order.id)
    steps = design_routes(design) if design else list(await session.scalars(
        select(Routing).where(Routing.part_id.in_(parts)).order_by(Routing.step_number)
    ))
    with_steps = {step.part_id for step in steps}
    types = list(dict.fromkeys(step.machine_type for step in steps))
    return types, [number for part_id, number in parts.items() if part_id not in with_steps]


async def no_plan_cause(session: AsyncSession, order: Order) -> NoPlanCause:
    replan = f"Re-plan {order.order_number}"
    planning = await last_planning(session, order.id)
    skipped = planning.get("skipped") or {}
    stopped_early = skipped.get("all")
    if stopped_early == STEP_INTERRUPTED:
        return NoPlanCause(
            "A job of this order was stopped part-way, so the planner does not know how many pieces are left.",
            "Do not re-plan yet: that would plan the full quantity again. Check with the factory floor how many "
            "pieces are finished, and ask your admin to correct the order.",
        )
    if stopped_early == NO_WORK_LEFT:
        return NoPlanCause(
            "All the machine work of this order has already started, so there is nothing left to move.",
            "Do not re-plan: that would plan the full quantity again. Check with the factory floor whether the "
            "running job can finish, and ask your admin to correct the order.",
        )

    types, without_steps = await machine_steps(session, order)
    if without_steps:
        return NoPlanCause(
            f"Part {', '.join(without_steps)} has no machine steps, so the planner does not know how to make it.",
            "Ask your admin to add the machine steps for this part, then press Re-plan.",
        )
    if await session.scalar(select(Shift.id).limit(1)) is None:
        return NoPlanCause("No working shifts are set, so there is no machine time to plan.",
                           "Ask your admin to add the factory's shifts, then press Re-plan.")

    machines = list(await session.scalars(select(Machine).order_by(Machine.code)))
    by_type: dict[str, list[Machine]] = defaultdict(list)
    for machine in machines:
        by_type[machine.machine_type].append(machine)
    now = datetime.now(UTC)
    windows = await maintenance_windows(session, machines, now)
    stopped = {machine.id for machine in machines
               if any(start <= now and end == FAR_FUTURE for start, end in windows.get(machine.id, []))}
    for machine_type in types:
        group = by_type.get(machine_type)
        if not group:
            alike = get_close_matches(machine_type, by_type, n=1)
            hint = f" The closest is {by_type[alike[0]][0].code}, which has type “{alike[0]}”." if alike else ""
            return NoPlanCause(
                f"A step needs a machine of type “{machine_type}”, but no machine has that type.{hint}",
                f"On the Factory floor, edit the right machine and set its type to “{machine_type}”, then press Re-plan.",
                path="/",
            )
        if all(machine.id in stopped for machine in group):
            codes = " and ".join(machine.code for machine in group)
            reason = (f"This order needs {codes}, which {'is' if len(group) == 1 else 'are'} in maintenance with no "
                      "end date, and no other machine can do that step.")
            # A planned maintenance record keeps blocking after the status changes; only the status has a card.
            planned = set(await session.scalars(select(MaintenanceEvent.machine_id).where(
                MaintenanceEvent.machine_id.in_([machine.id for machine in group]),
                MaintenanceEvent.maintenance_type != "breakdown",
                MaintenanceEvent.start_at <= now, MaintenanceEvent.end_at.is_(None),
            )))
            fixable = next((machine for machine in group
                            if machine.status == "maintenance" and machine.id not in planned), None)
            if fixable is None:
                return NoPlanCause(reason, "Ask your admin to set an end date for the maintenance, then press Re-plan.")
            return NoPlanCause(
                reason,
                f"If {fixable.code} is working again, set it back to Idle. Then press Re-plan.",
                f"{fixable.code} is working again. Set it to idle.",
                path=f"/?machine={fixable.code}", target=f"machine:{fixable.code}",
            )

    if stopped_early == NO_LEAD_TIME:
        return NoPlanCause(
            "A material was short and its supplier has no delivery time, so the planner had no start date.",
            "Check that the material has arrived or is on order under Materials, then press Re-plan.", replan,
            replan_helps=True,
        )
    if any(OUT_OF_TIME in reason for reason in skipped.values()):
        return NoPlanCause("The planner ran out of time before it found a plan. The order itself may be fine.",
                           "Press Re-plan to try again. It gets a second, longer try by itself.", replan,
                           replan_helps=True)
    if (planning.get("result") or {}).get("plan_option_ids"):
        return NoPlanCause("This order had a plan, but it was removed when other jobs on the machine changed.",
                           "Press Re-plan to make a new one.", replan, replan_helps=True)
    return NoPlanCause("The planner found no free machine time for this order last time.",
                       "Press Re-plan to try again with today's schedule. If it fails again, free some machine time "
                       "under Schedule first.", replan, replan_helps=True)
