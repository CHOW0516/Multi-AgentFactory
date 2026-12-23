from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from time import monotonic
from uuid import uuid4

import pytest
from sqlalchemy import func, select

from app.agents.planning import service
from app.agents.planning.options import propose
from app.models import Holiday, Machine, MachineEvent, MaintenanceEvent, PlanOption, ScheduleSlot, StockHold
from app.schemas.contracts import ReplanForMachinePayload

MONDAY = date(2027, 1, 4)
TUESDAY = date(2027, 1, 5)


def at(day, hour):
    return datetime.combine(day, time(hour), tzinfo=UTC)


async def options(db_session, result):
    rows = await db_session.scalars(select(PlanOption).where(PlanOption.id.in_(result.plan_option_ids)))
    return {row.option_type: row for row in rows}


async def test_mid_shift_plan_allows_review_but_still_expires(capacity, make_order, db_session, monkeypatch):
    await capacity(cycle_seconds=60)
    order = await make_order(due_date=MONDAY)
    now = at(MONDAY, 9) + timedelta(seconds=41)

    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return now.astimezone(tz)

    monkeypatch.setattr(service, "datetime", Clock)
    monkeypatch.setattr(service.settings, "plan_approval_lead_minutes", 15)
    result = await service.plan_order(db_session, order.id, MONDAY)
    await db_session.flush()
    option_id = result.recommended_option_id
    (slot,) = await service.option_slots(db_session, option_id)
    assert slot.start_at == at(MONDAY, 9) + timedelta(minutes=16)
    now += timedelta(minutes=5)
    assert (await service.recheck_plan(db_session, order.id, option_id)).valid
    now = slot.start_at + timedelta(seconds=1)
    assert not (await service.recheck_plan(db_session, order.id, option_id)).valid


async def test_as_requested_then_recheck_detects_a_conflict(capacity, make_order, db_session):
    machine = await capacity(cycle_seconds=60)
    order, other = await make_order(due_date=MONDAY), await make_order()
    task_id = uuid4()
    result = await service.plan_order(db_session, order.id, MONDAY, task_id)
    assert result == await service.plan_order(db_session, order.id, MONDAY, task_id)
    await db_session.flush()
    proposed = await options(db_session, result)
    chosen = proposed["as_requested"]
    assert "overtime" not in proposed
    assert result.can_meet_due_date and result.recommended_option_id == chosen.id
    assert (await service.recheck_plan(db_session, order.id, chosen.id)).valid
    (slot,) = await service.option_slots(db_session, chosen.id)
    db_session.add(
        ScheduleSlot(
            order_id=other.id,
            machine_id=machine.id,
            routing_step=1,
            quantity=3,
            start_at=slot.start_at,
            end_at=slot.end_at,
            status="locked",
        )
    )
    await db_session.flush()
    stale = await service.recheck_plan(db_session, order.id, chosen.id)
    assert not stale.valid and "Another order took" in stale.changes[0]
    with pytest.raises(ValueError, match="Another order took"):
        await service.lock_plan(db_session, order.id, chosen.id)


async def test_delay_split_and_overtime(capacity, make_order, db_session):
    await capacity(cycle_seconds=1800)
    order = await make_order(quantity=10, due_date=MONDAY)
    result = await service.plan_order(db_session, order.id, MONDAY)
    proposed = await options(db_session, result)
    assert "as_requested" not in proposed
    delay, split, extra = proposed["delay"], proposed["split"], proposed["overtime"]
    assert delay.finish_date == TUESDAY
    for option in (delay, split, extra):
        slots = await service.option_slots(db_session, option.id)
        assert sum(slot.quantity for slot in slots) == 10
    assert split.split_quantity_first == 8 and split.split_finish_date_first == MONDAY
    assert split.finish_date == TUESDAY
    assert extra.finish_date == MONDAY and extra.overtime_hours == Decimal("1")
    assert extra.extra_cost == Decimal("60") and extra.margin == Decimal("190")
    assert result.recommended_option_id == extra.id


def test_interrupted_setup_and_partial_cycles_do_not_duplicate_output():
    from app.agents.planning.solver import machine_time

    start = at(MONDAY, 8)
    windows = [(start + timedelta(seconds=a), start + timedelta(seconds=b))
               for a, b in [(0, 1), (60, 125), (200, 255), (300, 360)]]
    clock = machine_time(Machine(id=uuid4()), start, windows, [], [])
    slots = clock.place(start, 0, 181, 1, Decimal(20), None, setup=61)
    assert [s.quantity for s in slots] == [0, 0, 10, 10]
    fractional = clock.place(start, 0, 181, 1, Decimal("2.555"), None)
    assert sum(s.quantity for s in fractional) == Decimal("2.555")


async def test_move_lower_priority_order_and_lock_atomically(capacity, make_order, db_session):
    machine = await capacity()
    order = await make_order(quantity=4, due_date=MONDAY, priority=1)
    other = await make_order(quantity=4, status="CONFIRMED", due_date=TUESDAY, priority=6)
    old = ScheduleSlot(
        order_id=other.id,
        machine_id=machine.id,
        routing_step=1,
        quantity=4,
        start_at=at(MONDAY, 8),
        end_at=at(MONDAY, 12),
        status="locked",
    )
    db_session.add(old)
    await db_session.commit()

    result = await service.plan_order(db_session, order.id, MONDAY)
    move = (await options(db_session, result))["move_other_order"]
    (impact,) = move.impacted_orders
    assert impact["order_id"] == str(other.id)
    assert impact["old_finish"] == MONDAY.isoformat()
    assert impact["new_finish"] == TUESDAY.isoformat()
    assert impact["still_meets_due_date"]
    await service.lock_plan(db_session, order.id, move.id)
    await service.lock_plan(db_session, order.id, move.id)
    await db_session.flush()
    locked = list(await db_session.scalars(select(ScheduleSlot).order_by(ScheduleSlot.start_at)))
    assert all(slot.status == "locked" for slot in locked)
    assert [(slot.order_id, slot.start_at.date()) for slot in locked] == [
        (order.id, MONDAY),
        (other.id, TUESDAY),
    ]
    assert await db_session.get(ScheduleSlot, old.id) is None
    assert other.promised_date == TUESDAY


async def test_holiday_and_maintenance_exclude_production(capacity, make_order, db_session):
    machine = await capacity()
    order = await make_order(quantity=2, due_date=MONDAY)
    db_session.add_all(
        [
            Holiday(holiday_date=MONDAY, name="Closure"),
            MaintenanceEvent(
                machine_id=machine.id,
                maintenance_type="planned",
                start_at=at(TUESDAY, 8),
                end_at=at(TUESDAY, 12),
            ),
        ]
    )
    await db_session.commit()
    result = await service.plan_order(db_session, order.id, MONDAY)
    assert not result.can_meet_due_date
    delay = (await options(db_session, result))["delay"]
    assert delay.finish_date == date(2027, 1, 6)
    assert result.recommended_option_id == delay.id


async def test_solver_budget(capacity, catalog, db_session):
    await capacity()
    scenario = await service.load_scenario(db_session, [(catalog.part.id, Decimal(250))], MONDAY, TUESDAY)
    scenario.config["planning_solver_time_limit_seconds"] = 0.005
    start = monotonic()
    candidates, reasons = propose(scenario)
    assert monotonic() - start < 1
    assert candidates or any("time limit" in reason for reason in reasons.values())
    scenario.config["planning_solver_time_limit_seconds"] = 0
    assert propose(scenario) == ([], {"all": "the configured solver time limit is zero"})


async def test_replan_affected_machine(capacity, make_order, db_session):
    down = await capacity()
    alternate = Machine(code="MILL-02", name="Mill 2", machine_type="milling")
    db_session.add(alternate)
    order = await make_order(quantity=2, due_date=MONDAY)
    db_session.add(
        ScheduleSlot(
            order_id=order.id,
            machine_id=down.id,
            routing_step=1,
            quantity=2,
            start_at=at(MONDAY, 8),
            end_at=at(MONDAY, 10),
            status="locked",
        )
    )
    await db_session.commit()
    result = await service.replan_for_machine(
        db_session,
        ReplanForMachinePayload(
            machine_id=down.id, unavailable_from=at(MONDAY, 8), unavailable_to=at(MONDAY, 12)
        ),
    )
    assert result.affected_order_ids == [order.id]
    ids = result.plan_option_ids_by_order[str(order.id)]
    assert ids
    slots = list(await db_session.scalars(select(ScheduleSlot).where(ScheduleSlot.plan_option_id.in_(ids))))
    regular = [slot for slot in slots if not slot.is_overtime and slot.start_at.date() == MONDAY]
    assert regular and {slot.machine_id for slot in regular} == {alternate.id}


async def test_two_outages_do_not_double_book_the_only_spare(capacity, make_order, db_session):
    first = await capacity()
    second = Machine(code="MILL-02", name="Mill 2", machine_type="milling")
    spare = Machine(code="MILL-03", name="Mill 3", machine_type="milling")
    db_session.add_all([second, spare])
    await db_session.flush()
    start, end = at(MONDAY, 8), at(MONDAY, 12)
    for machine in (first, second):
        order = await make_order(quantity=2, due_date=MONDAY)
        db_session.add(MaintenanceEvent(machine_id=machine.id, maintenance_type="breakdown",
                                        start_at=start, end_at=end))
        db_session.add(ScheduleSlot(order_id=order.id, machine_id=machine.id, routing_step=1,
                                    quantity=2, start_at=start, end_at=at(MONDAY, 10), status="locked"))
    await db_session.commit()
    picks = []
    for machine in (first, second):
        report = await service.replan_for_machine(db_session, ReplanForMachinePayload(
            machine_id=machine.id, unavailable_from=start, unavailable_to=end
        ))
        (oid,) = report.affected_order_ids
        option_id = await db_session.scalar(select(PlanOption.id).where(
            PlanOption.order_id == oid, PlanOption.is_recommended.is_(True)
        ))
        (slot,) = await service.option_slots(db_session, option_id)
        assert slot.machine_id == spare.id
        picks.append((oid, option_id))
        await db_session.commit()
    for oid, option_id in picks:
        assert (await service.recheck_plan(db_session, oid, option_id)).valid
        await service.lock_plan(db_session, oid, option_id)


async def test_what_if_is_read_only(capacity, catalog, client, auth_headers, db_session):
    await capacity(cycle_seconds=1800)
    sales = auth_headers("sales")
    quote = await client.post(
        "/api/quotations",
        headers=sales,
        json={
            "customer_id": str(catalog.customer.id),
            "part_id": str(catalog.part.id),
            "quantity": 8,
            "unit_price": "25.00",
            "quoted_due_date": MONDAY.isoformat(),
        },
    )
    assert quote.status_code == 201, quote.text
    body = {"part_id": str(catalog.part.id), "quantity": 8, "due_date": MONDAY.isoformat()}
    result = await client.post("/api/plan/what-if", headers=sales, json=body)
    by_quote = await client.post(f"/api/quotations/{quote.json()['id']}/check-date", headers=sales)
    assert result.status_code == 200, result.text
    assert result.json() == by_quote.json()
    assert result.json()["earliest_finish_date"] == MONDAY.isoformat()
    for table in (StockHold, ScheduleSlot, PlanOption):
        assert await db_session.scalar(select(func.count()).select_from(table)) == 0


async def test_started_order_replans_only_unstarted_slots(capacity, make_order, db_session):
    down = await capacity()
    alternate = Machine(code="MILL-02", name="Mill 2", machine_type="milling")
    db_session.add(alternate)
    order = await make_order(quantity=10, due_date=MONDAY, status="IN_PRODUCTION")
    friday = date(2027, 1, 1)
    done = ScheduleSlot(
        order_id=order.id,
        machine_id=down.id,
        routing_step=1,
        quantity=8,
        start_at=at(friday, 8),
        end_at=at(friday, 12),
        status="done",
    )
    future = ScheduleSlot(
        order_id=order.id,
        machine_id=down.id,
        routing_step=1,
        quantity=2,
        start_at=at(MONDAY, 8),
        end_at=at(MONDAY, 10),
        status="locked",
    )
    db_session.add_all([done, future])
    await db_session.commit()
    report = await service.replan_for_machine(
        db_session,
        ReplanForMachinePayload(
            machine_id=down.id, unavailable_from=at(MONDAY, 8), unavailable_to=at(MONDAY, 12)
        ),
    )
    chosen = await db_session.scalar(
        select(PlanOption).where(
            PlanOption.id.in_(report.plan_option_ids_by_order[str(order.id)]),
            PlanOption.is_recommended.is_(True),
        )
    )
    await service.lock_plan(db_session, order.id, chosen.id)
    await db_session.flush()
    (slot,) = await service.option_slots(db_session, chosen.id)
    assert slot.machine_id == alternate.id and slot.quantity == 2 and slot.end_at == at(MONDAY, 10)
    assert await db_session.get(ScheduleSlot, future.id) is None
    assert await db_session.get(ScheduleSlot, done.id) is not None


async def test_schedule_includes_overlap_and_maintenance(
    capacity, make_order, client, auth_headers, db_session
):
    machine = await capacity()
    order = await make_order(due_date=TUESDAY)
    db_session.add_all(
        [
            ScheduleSlot(
                order_id=order.id,
                machine_id=machine.id,
                routing_step=1,
                quantity=3,
                status="locked",
                start_at=at(MONDAY, 10),
                end_at=at(MONDAY, 12),
            ),
            MaintenanceEvent(
                machine_id=machine.id,
                maintenance_type="planned",
                start_at=at(MONDAY, 12),
                end_at=at(MONDAY, 12) + timedelta(hours=2),
            ),
        ]
    )
    await db_session.commit()
    result = await client.get(
        "/api/schedule",
        headers=auth_headers("planner"),
        params={
            "from": at(MONDAY, 11).isoformat(),
            "to": at(TUESDAY, 0).isoformat(),
            "machine_id": str(machine.id),
        },
    )
    assert result.status_code == 200, result.text
    assert len(result.json()["slots"]) == len(result.json()["maintenance"]) == 1


async def test_unknown_material_date_gives_no_promised_option(capacity, make_order, db_session):
    await capacity(cycle_seconds=1800)
    order = await make_order(quantity=10, due_date=MONDAY)
    result = await service.plan_order(db_session, order.id, None)
    assert result.recommended_option_id is None


async def late_job_setup(capacity, make_order, db_session, late_due):
    """LATE runs on MILL-01 06:00-08:00 Monday with 2 more parts at 08:00-10:00. NEXT follows at 10:00-12:00."""
    machine = await capacity()
    late = await make_order(quantity=4, due_date=late_due, status="IN_PRODUCTION")
    after = await make_order(quantity=2, due_date=MONDAY, status="CONFIRMED")
    for order, start, end in ((late, 6, 8), (late, 8, 10), (after, 10, 12)):
        db_session.add(
            ScheduleSlot(
                order_id=order.id,
                machine_id=machine.id,
                routing_step=1,
                quantity=2,
                start_at=at(MONDAY, start),
                end_at=at(MONDAY, end),
                status="locked",
            )
        )
    await db_session.commit()
    # At the current pace the running job ends at 12:00 instead of 08:00.
    payload = ReplanForMachinePayload(
        machine_id=machine.id,
        unavailable_from=at(MONDAY, 8),
        unavailable_to=at(MONDAY, 12),
        late_order_id=late.id,
    )
    return late, after, payload


async def test_late_job_only_returns_orders_that_miss_their_date(capacity, make_order, db_session):
    late, after, payload = await late_job_setup(capacity, make_order, db_session, late_due=TUESDAY)
    result = await service.replan_for_machine(db_session, payload)
    # LATE still ships Tuesday with normal shifts, so only NEXT needs a decision.
    assert result.affected_order_ids == [after.id]
    assert set(result.plan_option_ids_by_order) == {str(after.id)}
    proposed = await db_session.scalar(
        select(func.count())
        .select_from(PlanOption)
        .where(PlanOption.order_id == late.id, PlanOption.status == "proposed")
    )
    assert proposed == 0


async def test_late_job_pushes_the_late_orders_own_next_steps(capacity, make_order, db_session):
    late, _, payload = await late_job_setup(capacity, make_order, db_session, late_due=MONDAY)
    result = await service.replan_for_machine(db_session, payload)
    assert late.id in result.affected_order_ids
    option_ids = result.plan_option_ids_by_order[str(late.id)]
    kinds = set(await db_session.scalars(select(PlanOption.option_type).where(PlanOption.id.in_(option_ids))))
    assert option_ids and "as_requested" not in kinds
    slots = await db_session.scalars(select(ScheduleSlot).where(ScheduleSlot.plan_option_id.in_(option_ids)))
    assert all(slot.start_at >= at(MONDAY, 12) for slot in slots if slot.order_id == late.id)


@pytest.mark.parametrize("hours_late", [1, 6])  # 1 hour is shifted automatically, 6 hours is replanned
async def test_late_job_keeps_the_plan_of_an_order_waiting_for_approval(capacity, make_order, db_session, hours_late):
    """Regression: the waiting order lost its options ("no plan options") or was booked without approval."""
    late, _, payload = await late_job_setup(capacity, make_order, db_session, late_due=TUESDAY)
    waiting = await make_order(quantity=2, due_date=TUESDAY + timedelta(days=7), status="WAITING_APPROVAL")
    plan = await service.plan_order(db_session, waiting.id, MONDAY)
    await db_session.commit()
    slot = await db_session.scalar(select(ScheduleSlot).where(ScheduleSlot.plan_option_id == plan.recommended_option_id))
    late_job = payload.model_copy(update={
        "unavailable_from": slot.start_at, "unavailable_to": slot.start_at + timedelta(hours=hours_late),
    })
    result = await service.replan_for_machine(db_session, late_job)
    assert waiting.id not in result.affected_order_ids
    kept = set(await db_session.scalars(
        select(PlanOption.id).where(PlanOption.order_id == waiting.id, PlanOption.status == "proposed")
    ))
    assert plan.plan_option_ids and kept == set(plan.plan_option_ids)
    booked = await db_session.scalar(
        select(func.count()).select_from(ScheduleSlot)
        .where(ScheduleSlot.order_id == waiting.id, ScheduleSlot.status == "locked")
    )
    assert booked == 0


async def test_past_due_order_is_offered_a_sooner_finish(capacity, make_order, db_session):
    await capacity(cycle_seconds=1800)
    order = await make_order(quantity=10, due_date=date(2027, 1, 1))  # due before planning starts
    result = await service.plan_order(db_session, order.id, MONDAY)
    proposed = await options(db_session, result)
    assert not result.can_meet_due_date
    assert proposed["delay"].finish_date == TUESDAY
    assert proposed["overtime"].finish_date == MONDAY  # a day sooner than the normal plan
    assert "The due date has already passed" in proposed["delay"].explanation


async def stopped_job(db_session, order, machine, *, made=None, start=(4, 6), end=(4, 10), quantity=4):
    """A job that runs on Monday from 06:00 to 10:00; the test clock says 07:00."""
    day = date(2027, 1, start[0])
    slot = ScheduleSlot(order_id=order.id, machine_id=machine.id, routing_step=1, quantity=Decimal(quantity),
                        start_at=at(day, start[1]), end_at=at(day, end[1]), status="locked")
    db_session.add(slot)
    await db_session.flush()
    if made is not None:
        db_session.add(MachineEvent(id=uuid4(), machine_id=machine.id, order_id=order.id, event_type="count",
                                    value=str(made), happened_at=slot.start_at + timedelta(minutes=30)))
    await db_session.commit()
    return slot


@pytest.mark.parametrize("made, rest, sentence", [
    (1, 3, "with 1 of 4 pieces finished, so this plan makes the other 3."),
    (0, 4, "with 0 of 4 pieces finished, so this plan makes the other 4."),
    (None, 4, "no count was reported, so this plan makes all 4 pieces of that job again."),
])
async def test_breakdown_during_a_running_job_plans_the_unfinished_pieces(
    capacity, make_order, db_session, made, rest, sentence
):
    machine = await capacity()
    order = await make_order(quantity=4, due_date=TUESDAY, status="IN_PRODUCTION")
    running = await stopped_job(db_session, order, machine, made=made)
    db_session.add(MaintenanceEvent(machine_id=machine.id, maintenance_type="breakdown",
                                    start_at=at(MONDAY, 6), end_at=at(TUESDAY, 8)))
    await db_session.commit()

    report = await service.replan_for_machine(db_session, ReplanForMachinePayload(
        machine_id=machine.id, unavailable_from=at(MONDAY, 6), unavailable_to=at(TUESDAY, 8)))
    ids = report.plan_option_ids_by_order[str(order.id)]
    option = await db_session.scalar(select(PlanOption).where(
        PlanOption.id.in_(ids), PlanOption.is_recommended.is_(True)))
    assert sentence in option.explanation
    slots = await service.option_slots(db_session, option.id)
    assert sum(slot.quantity for slot in slots) == rest
    assert min(slot.start_at for slot in slots) == at(TUESDAY, 8)  # not before the repair
    assert option.finish_date == TUESDAY

    assert (await service.recheck_plan(db_session, order.id, option.id)).valid
    await service.lock_plan(db_session, order.id, option.id)
    await db_session.flush()
    assert running.quantity == (made or 0) and running.end_at == at(MONDAY, 7)
    locked = await db_session.scalars(select(ScheduleSlot).where(
        ScheduleSlot.order_id == order.id, ScheduleSlot.status == "locked"))
    assert sum(slot.quantity for slot in locked) == 4


async def test_replan_after_a_breakdown_counts_the_job_whose_time_is_over(capacity, make_order, db_session):
    machine = await capacity()
    order = await make_order(quantity=4, due_date=TUESDAY, status="IN_PRODUCTION")
    friday = date(2027, 1, 1)
    await stopped_job(db_session, order, machine, made=1, start=(1, 8), end=(1, 12))
    # Without a breakdown the job is only late: it is still running, so nothing is planned again.
    assert not (await service.plan_order(db_session, order.id, MONDAY)).plan_option_ids

    db_session.add(MaintenanceEvent(machine_id=machine.id, maintenance_type="breakdown",
                                    start_at=at(friday, 9), end_at=at(friday, 23)))
    await db_session.commit()
    result = await service.plan_order(db_session, order.id, MONDAY)
    slots = await service.option_slots(db_session, result.recommended_option_id)
    assert sum(slot.quantity for slot in slots) == 3


async def test_finished_job_is_not_planned_again_after_a_breakdown(capacity, make_order, db_session):
    machine = await capacity()
    order = await make_order(quantity=4, due_date=TUESDAY, status="IN_PRODUCTION")
    await stopped_job(db_session, order, machine, made=4)
    db_session.add(MaintenanceEvent(machine_id=machine.id, maintenance_type="breakdown",
                                    start_at=at(MONDAY, 6), end_at=at(TUESDAY, 8)))
    await db_session.commit()
    assert not (await service.plan_order(db_session, order.id, MONDAY)).plan_option_ids


async def test_later_step_waits_for_the_stopped_step(capacity, catalog, make_order, db_session):
    machine = await capacity()
    lathe = Machine(code="LATHE-01", name="Lathe", machine_type="lathe")
    db_session.add(lathe)
    order = await make_order(quantity=4, due_date=TUESDAY, status="IN_PRODUCTION")
    await stopped_job(db_session, order, machine, made=1)
    db_session.add_all([
        ScheduleSlot(order_id=order.id, machine_id=lathe.id, routing_step=2, quantity=Decimal(4),
                     start_at=at(MONDAY, 10), end_at=at(MONDAY, 11), status="locked"),
        MaintenanceEvent(machine_id=machine.id, maintenance_type="breakdown",
                         start_at=at(MONDAY, 6), end_at=at(TUESDAY, 8)),
    ])
    await db_session.commit()
    result = await service.plan_order(db_session, order.id, MONDAY)
    slots = await service.option_slots(db_session, result.recommended_option_id)
    first = [slot for slot in slots if slot.routing_step == 1]
    second = [slot for slot in slots if slot.routing_step == 2]
    assert min(slot.start_at for slot in second) >= max(slot.end_at for slot in first)
