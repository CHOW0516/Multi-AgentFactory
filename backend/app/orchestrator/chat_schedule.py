"""Build and apply an exact schedule for an existing, unstarted order."""

import asyncio
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi.encoders import jsonable_encoder
from sqlalchemy import select

from app.agents.material.service import UNKNOWN_READY_DATE, confirm_holds, forecast, order_requirements
from app.agents.planning.options import HOUR, propose, slot_snapshot
from app.agents.planning.service import load_scenario, lock_plan, serialize_writes
from app.core.audit import write_audit
from app.core.config import settings
from app.models import Approval, Machine, OrderLine, PlanOption, Routing, ScheduleSlot
from app.orchestrator import workflow
from app.orchestrator.design import approved_design

BOOKED_STATES = {"CONFIRMED", "REPLY_DRAFTED", "CUSTOMER_REPLIED"}


async def inputs_for_schedule(session, order):
    now = datetime.now(UTC)
    run = await workflow.find_run(session, order.id)
    metadata = run.attempts if run else {}
    if metadata.get("task") or order.status not in BOOKED_STATES | {"WAITING_APPROVAL"}:
        raise ValueError("Only unstarted orders awaiting approval or with a stable booking can be scheduled.")
    slots = list(
        await session.scalars(
            select(ScheduleSlot)
            .where(ScheduleSlot.order_id == order.id, ScheduleSlot.status.in_(("locked", "done")))
            .order_by(ScheduleSlot.start_at, ScheduleSlot.id)
        )
    )
    if any(slot.status == "done" or slot.start_at <= now + timedelta(minutes=1) for slot in slots):
        raise ValueError("This order has started or is about to start.")
    approval = None
    if order.status == "WAITING_APPROVAL" and metadata.get("approval_id"):
        approval = await session.get(Approval, UUID(metadata["approval_id"]))
    if order.status == "WAITING_APPROVAL" and (not approval or approval.status != "waiting" or slots):
        raise ValueError("This order already has a separate replan or no open intake approval.")
    if order.status in BOOKED_STATES and not slots:
        raise ValueError("The order has no future bookings to move.")

    lines = (
        await session.execute(
            select(OrderLine.part_id, OrderLine.quantity)
            .where(OrderLine.order_id == order.id)
            .order_by(OrderLine.line_number, OrderLine.id)
        )
    ).all()
    requirements = await order_requirements(session, order.id)
    materials = await forecast(session, requirements, order_id=order.id, now=now)
    design = approved_design(run)
    if design and any(row.short or row.held < row.needed for row in materials.needs):
        raise ValueError("Required materials must be available and allocated before revising the schedule.")
    routes = [
        [row["part_id"], row["step_number"], row["machine_type"], row["setup_minutes"], row["cycle_seconds_per_part"]]
        for row in design["routes"]
    ] if design else (
        await session.execute(
            select(
                Routing.part_id,
                Routing.step_number,
                Routing.machine_type,
                Routing.setup_minutes,
                Routing.cycle_seconds_per_part,
            )
            .where(Routing.part_id.in_([line.part_id for line in lines]))
            .order_by(Routing.part_id, Routing.step_number)
        )
    ).all()
    baseline = jsonable_encoder(
        {
            "status": order.status,
            "due_date": order.due_date,
            "promised_date": order.promised_date,
            "approval_id": approval.id if approval else None,
            "slots": [
                slot_snapshot(slot) | {"step": slot.routing_step, "overtime": slot.is_overtime}
                for slot in slots
            ],
            "lines": [list(line) for line in lines],
            "routes": [list(route) for route in routes],
            "material_ready_date": materials.ready_date,
            "shortages": [shortage.model_dump(mode="json") for shortage in materials.shortages],
        }
    )
    return baseline, slots, lines, materials.ready_date, run, approval


async def preview_schedule(session, order, request):
    baseline, current, lines, ready, _, _ = await inputs_for_schedule(session, order)
    if ready == UNKNOWN_READY_DATE:
        raise ValueError("A material shortage has no known arrival date.")
    zone = ZoneInfo(settings.app_timezone)
    today = datetime.now(zone).date()
    for day in (request.not_before, request.finish_by):
        if day and not today <= day <= today + timedelta(days=729):
            raise ValueError("Requested dates must fall in the current planning horizon.")
    earliest = max(ready, request.not_before) if request.not_before else ready
    due = request.finish_by or order.promised_date or order.due_date
    scenario = await load_scenario(session, lines, earliest, due, order=order)
    machines = {machine.id: machine for machine in scenario.machines}
    if request.avoid_machine:
        excluded = next(
            (
                machine
                for machine in scenario.machines
                if machine.code.casefold() == request.avoid_machine.casefold()
            ),
            None,
        )
        if excluded is None:
            raise ValueError("The machine to avoid was not found.")
        scenario.machines = [machine for machine in scenario.machines if machine.id != excluded.id]
    if request.use_machine:
        selected = next(
            (
                machine
                for machine in scenario.machines
                if machine.code.casefold() == request.use_machine.casefold()
            ),
            None,
        )
        if selected is None:
            raise ValueError("The requested machine was not found or is excluded.")
        scenario.machines = [
            machine
            for machine in scenario.machines
            if machine.machine_type != selected.machine_type or machine.id == selected.id
        ]
    candidates, reasons = await asyncio.to_thread(
        propose, scenario, what_if=request.regular_only, allow_moves=False
    )
    candidates = [option for option in candidates if option.kind != "split"]
    if request.use_machine:
        candidates = [
            option
            for option in candidates
            if any(slot.machine_id == selected.id for slot in option.placements)
        ]
    if not candidates:
        raise ValueError(
            f"No feasible schedule. {reasons.get('all', next(iter(reasons.values()), 'Check the routing and machine constraints.'))}"
        )
    winner = min(
        candidates,
        key=lambda option: (
            bool(due and option.finish_date > due),
            option.finish if request.prefer_earliest else option.ranking_cost,
            option.finish,
        ),
    )
    proposed = [
        {
            "machine_id": str(slot.machine_id),
            "machine": machines[slot.machine_id].code,
            "machine_type": machines[slot.machine_id].machine_type,
            "machine_status": machines[slot.machine_id].status,
            "step": slot.step,
            "quantity": str(slot.quantity),
            "start": slot.start.isoformat(),
            "end": slot.end.isoformat(),
            "overtime": slot.overtime,
        }
        for slot in sorted(winner.placements, key=lambda slot: (slot.start, slot.step))
    ]
    return baseline, jsonable_encoder(
        {
            "current": [
                value | {"machine": machines[slot.machine_id].code}
                for value, slot in zip(baseline["slots"], current, strict=True)
            ],
            "slots": proposed,
            "finish_date": winner.finish_date,
            "target_date": due,
            "meets_target": due is None or winner.finish_date <= due,
            "promise_date": max(order.promised_date or winner.finish_date, winner.finish_date),
            "previous_promise_date": order.promised_date,
            "overtime_hours": str((winner.overtime_seconds / HOUR).quantize(Decimal("0.01"))),
            "extra_cost": str(winner.extra_cost),
            "energy_kwh": str(winner.energy_kwh) if winner.energy_kwh is not None else None,
            "energy_cost": str(winner.energy_cost) if winner.energy_cost is not None else None,
            "machine_load": winner.load,
            "currency": settings.currency,
            "timezone": settings.app_timezone,
            "request": request.model_dump(mode="json", exclude_none=True),
        }
    )


async def apply_schedule(session, proposal, user):
    await serialize_writes(session)
    order = await workflow.lock_order(session, proposal.target_id)
    if order is None:
        raise ValueError("The order no longer exists.")
    baseline, _, _, _, run, approval = await inputs_for_schedule(session, order)
    if baseline != proposal.baseline:
        raise ValueError("The order, routing, bookings or material forecast changed.")
    change = proposal.change
    machines = {
        str(machine.id): machine
        for machine in await session.scalars(
            select(Machine)
            .where(Machine.id.in_({UUID(slot["machine_id"]) for slot in change["slots"]}))
            .order_by(Machine.id)
            .with_for_update()
        )
    }
    if any(
        slot["machine_id"] not in machines
        or (
            machines[slot["machine_id"]].code,
            machines[slot["machine_id"]].machine_type,
            machines[slot["machine_id"]].status,
        )
        != (slot["machine"], slot["machine_type"], slot["machine_status"])
        for slot in change["slots"]
    ):
        raise ValueError("A proposed machine changed or no longer exists.")
    if approval:
        await confirm_holds(session, order.id)
    option = PlanOption(
        order_id=order.id,
        option_type="delay" if not change["meets_target"] else "as_requested",
        finish_date=date.fromisoformat(change["finish_date"]),
        is_recommended=True,
        overtime_hours=Decimal(change["overtime_hours"]),
        extra_cost=Decimal(change["extra_cost"]),
        energy_kwh=Decimal(change["energy_kwh"]) if change["energy_kwh"] is not None else None,
        energy_cost=Decimal(change["energy_cost"]) if change["energy_cost"] is not None else None,
        machine_load=change["machine_load"],
        explanation="Manager-approved chat schedule.",
    )
    session.add(option)
    await session.flush()
    for slot in change["slots"]:
        session.add(
            ScheduleSlot(
                order_id=order.id,
                plan_option_id=option.id,
                machine_id=UUID(slot["machine_id"]),
                routing_step=slot["step"],
                quantity=Decimal(slot["quantity"]),
                start_at=datetime.fromisoformat(slot["start"]),
                end_at=datetime.fromisoformat(slot["end"]),
                status="tentative",
                is_overtime=slot["overtime"],
            )
        )
    # Locking validates and replaces the exact old slots recorded by this planner.
    await write_audit(
        session,
        "planning",
        "plan_order",
        "orders",
        order.id,
        after={
            "result": {
                "plan_option_ids": [str(option.id)],
                "recommended_option_id": str(option.id),
                "can_meet_due_date": change["meets_target"],
            },
            "replaced_slots": [
                {key: value for key, value in slot.items() if key not in {"step", "overtime"}}
                for slot in baseline["slots"]
            ],
        },
    )
    await session.flush()
    await lock_plan(session, order.id, option.id, approved_promise=date.fromisoformat(change["promise_date"]))
    if approval:
        approval.status, approval.decision = "decided", "approve"
        approval.decided_at, approval.approver_id = datetime.now(UTC), user.id
        approval.chosen_option_id = option.id
        workflow.update(run, selected_option=option.id, option_ids=[option.id], counter_offer=False)
        await workflow.transition(session, order, run, "RECHECKING")
        await workflow.apply_result(session, order, run, "lock_plan", {})
    return {"order_id": str(order.id), "option_id": str(option.id)}
