"""Two orders approved at the same moment, with plans that want the same machine time."""

from datetime import timedelta

import pytest
from sqlalchemy import select

from app.agents.material import service as stock
from app.agents.material.__main__ import handle as material
from app.agents.planning import service as planner
from app.agents.planning.__main__ import handle as planning
from app.models import Approval, BomLine, PlanOption, ScheduleSlot, WorkflowRun
from app.orchestrator import workflow
from app.schemas.envelope import Envelope

HANDLERS = {"material": material, "planning": planning}


@pytest.fixture
async def approved_pair(db_session, catalog, capacity, make_order, make_stock, planning_clock):
    """Both orders are approved and hold a plan for the only machine at the same time."""
    machine = await capacity(cycle_seconds=1800)
    db_session.add(BomLine(part_id=catalog.part.id, material_id=catalog.material.id, quantity_per_part=1, scrap_rate=0))
    await db_session.commit()
    await make_stock(10)
    pair = []
    for _ in range(2):
        order = await make_order(
            quantity=2, status="RECHECKING", due_date=planning_clock.date() + timedelta(days=2)
        )
        checked = await stock.check_and_hold(db_session, order.id)
        planned = await planner.plan_order(db_session, order.id, checked.material_ready_date)
        run = WorkflowRun(order_id=order.id, state=order.status, attempts={
            "selected_option": str(planned.recommended_option_id), "dfm_needed": False,
        })
        db_session.add(run)
        await db_session.flush()
        workflow.order_task(run, "material", "recheck_holds")
        pair.append((order, run))
    await db_session.commit()
    return machine, pair


async def perform(broker, session, action, *pair):
    """Send each order's current task, let the real agents do them, and hand the answers to the workflow."""
    await workflow.tick()
    for order, run in pair:
        await session.refresh(run)
        task = next(
            task for task in (Envelope.model_validate_json(item.body) for item in broker.published_to("task.*"))
            if task.message_id == run.pending_message_id
        )
        assert task.action == action
        await HANDLERS[task.to_agent](task)
        result = Envelope.model_validate_json(broker.published_to("result.orchestrator")[-1].body)
        await workflow.handle_order_message(result)
        await session.refresh(order)
        await session.refresh(run)


async def lock_both(broker, session, pair):
    for action in ("recheck_holds", "recheck_plan", "confirm_holds", "lock_plan"):
        await perform(broker, session, action, *pair)


async def test_second_order_gets_a_new_plan_instead_of_failing(db_session, fake_broker, approved_pair):
    machine, pair = approved_pair
    (first, _), (second, second_run) = pair
    await lock_both(fake_broker, db_session, pair)

    assert first.status == "CONFIRMED"
    assert second.status == "REPLAN_NEEDED" and second_run.attempts["auto_replans"] == 1
    assert second_run.attempts["changes"] == [f"Another order took a proposed slot on machine {machine.code}."]
    locked = list(await db_session.scalars(select(ScheduleSlot).where(ScheduleSlot.status == "locked")))
    assert {slot.order_id for slot in locked} == {first.id}

    for action in ("release_plan", "check_and_hold", "confirm_holds", "plan_order"):
        await perform(fake_broker, db_session, action, (second, second_run))
    assert second.status == "WAITING_APPROVAL"
    approval = await db_session.scalar(
        select(Approval).where(Approval.order_id == second.id, Approval.status == "waiting")
    )
    assert approval is not None
    option_id = await db_session.scalar(
        select(PlanOption.id).where(
            PlanOption.order_id == second.id, PlanOption.status == "proposed", PlanOption.is_recommended.is_(True)
        )
    )
    assert (await planner.recheck_plan(db_session, second.id, option_id)).valid


async def test_repeated_clash_stops_and_waits_for_a_manager(db_session, fake_broker, approved_pair):
    _, pair = approved_pair
    second, second_run = pair[1]
    workflow.update(second_run, auto_replans=workflow.AUTO_REPLANS)
    await db_session.commit()
    await lock_both(fake_broker, db_session, pair)
    assert second.status == "SCHEDULE_BLOCKED" and second_run.attempts["schedule_blockers"]


async def test_retry_rescues_an_order_that_failed_before_this_fix(db_session, fake_broker, approved_pair):
    _, pair = approved_pair
    second, second_run = pair[1]
    await lock_both(fake_broker, db_session, pair)
    # Put the order back to how the old version left it.
    second.status = second_run.state = "FAILED"
    option = second_run.attempts["selected_option"]
    workflow.update(second_run, task=None, auto_replans=0, failed_from="RECHECKING", failed_task={
        "agent": "planning", "action": "lock_plan",
        "payload": {"order_id": str(second.id), "plan_option_id": option},
    })
    second_run.pending_message_id = None
    await workflow.retry_failed(db_session, second, second_run)
    await db_session.commit()
    await perform(fake_broker, db_session, "lock_plan", (second, second_run))
    assert second.status == "REPLAN_NEEDED"
