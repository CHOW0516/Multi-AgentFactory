"""The worker reads an order only when it changed or is due, and never misses a change."""

from datetime import UTC, datetime, timedelta
from decimal import Decimal

import pytest
from sqlalchemy import delete, func, select, update

from app.core.db import get_session_factory
from app.models import (
    Huddle,
    Machine,
    MachineEvent,
    Material,
    Order,
    PurchaseRequest,
    ScheduleSlot,
    StockHold,
    StockMovement,
    WorkflowRun,
)
from app.orchestrator import __main__ as worker
from app.orchestrator import quick_check, workflow
from app.orchestrator.outbox import emit

from .test_workflow import make_order


@pytest.fixture
async def check(db_session):
    # Other tests leave active orders behind; only this file's orders may be watched here.
    await db_session.execute(delete(WorkflowRun))
    await db_session.commit()
    return quick_check.QuickCheck()


async def running(session, state, **attempts):
    order = await make_order(session, status=state)
    session.add(WorkflowRun(order_id=order.id, state=state, attempts=attempts))
    await session.commit()
    return order


async def machine_and_material(session):
    code = datetime.now(UTC).strftime("%H%M%S%f")
    machine = Machine(code=f"QC-{code}", name="Mill", machine_type="mill", status="idle")
    material = Material(code=f"MAT-{code}", name="Bar", unit="kg", min_stock=0)
    session.add_all([machine, material])
    await session.commit()
    return machine, material


async def slot_for(session, order, machine):
    start = datetime.now(UTC) - timedelta(hours=1)
    slot = ScheduleSlot(order_id=order.id, machine_id=machine.id, start_at=start, end_at=start + timedelta(hours=4),
                        routing_step=1, quantity=10, status="locked")
    session.add(slot)
    await session.commit()
    return slot


async def settle(check):
    await check.look(datetime.now(UTC))
    check.finished()


async def changed(check):
    work = await check.look(datetime.now(UTC))
    check.finished()
    return work.order_ids


async def test_nothing_is_read_while_nothing_changes(db_session, check):
    for state in ("WAITING_APPROVAL", "REPLY_DRAFTED", "CUSTOMER_REPLIED", "IN_PRODUCTION"):
        await running(db_session, state)
    assert (await check.look(datetime.now(UTC))).order_ids is None  # the first round reads everything
    check.finished()
    assert await changed(check) == []


async def test_each_kind_of_change_is_seen_in_the_next_round(db_session, check):
    machine, material = await machine_and_material(db_session)
    replied = await running(db_session, "CUSTOMER_REPLIED")
    making = await running(db_session, "IN_PRODUCTION")
    waiting = await running(db_session, "WAITING_APPROVAL")
    slot = await slot_for(db_session, making, machine)
    await settle(check)

    await db_session.execute(update(Order).where(Order.id == waiting.id).values(priority=1))
    await db_session.commit()
    assert await changed(check) == [waiting.id]

    db_session.add(MachineEvent(machine_id=machine.id, order_id=making.id, event_type="count", value="4",
                                happened_at=datetime.now(UTC)))
    await db_session.commit()
    assert await changed(check) == [making.id]

    await db_session.execute(update(ScheduleSlot).where(ScheduleSlot.id == slot.id).values(status="done"))
    await db_session.commit()
    assert await changed(check) == [making.id]

    db_session.add(StockMovement(material_id=material.id, quantity=Decimal(5), movement_type="receive"))
    await db_session.commit()
    assert await changed(check) == [replied.id]

    hold = StockHold(material_id=material.id, order_id=waiting.id, quantity=Decimal(1), hold_type="firm")
    db_session.add(hold)
    await db_session.commit()
    assert await changed(check) == [replied.id]
    await db_session.delete(hold)
    await db_session.commit()
    assert await changed(check) == [replied.id]
    assert await changed(check) == []


async def test_a_slow_transaction_with_an_older_time_is_not_missed(db_session, check):
    first, second = await running(db_session, "WAITING_APPROVAL"), await running(db_session, "WAITING_APPROVAL")
    async with get_session_factory()() as slow:
        await slow.execute(update(Order).where(Order.id == first.id).values(priority=2))
        await db_session.execute(update(Order).where(Order.id == second.id).values(priority=2))
        await db_session.commit()
        await settle(check)
        await slow.commit()  # its updated_at is older than the one already seen
    assert await changed(check) == [first.id]


async def test_tasks_are_read_when_new_or_timed_out_but_not_while_running(db_session, check):
    task = {"agent": "planning", "action": "plan_order", "key": "x", "payload": {}, "attempt": 1}
    order = await running(db_session, "MATERIAL_CHECKED", task=task)
    await settle(check)
    assert await changed(check) == [order.id]  # not sent yet
    run = await db_session.scalar(select(WorkflowRun).where(WorkflowRun.order_id == order.id))
    run.pending_message_id, run.next_timeout_at = order.id, datetime.now(UTC) + timedelta(minutes=4)
    await db_session.commit()
    assert await changed(check) == [order.id]
    assert await changed(check) == []
    work = await check.look(datetime.now(UTC) + timedelta(minutes=5))
    assert work.order_ids == [order.id]


async def test_a_full_round_runs_now_and_then(db_session, check):
    await running(db_session, "WAITING_APPROVAL")
    await settle(check)
    assert await changed(check) == []
    check.last_full_round -= quick_check.FULL_ROUND_SECONDS
    assert await changed(check) is None
    assert await changed(check) == []


async def test_a_failed_round_is_tried_again(db_session, check, monkeypatch):
    order = await running(db_session, "WAITING_APPROVAL")
    await settle(check)
    await db_session.execute(update(Order).where(Order.id == order.id).values(priority=1))
    await db_session.commit()
    seen = []

    async def failing(now, order_ids):
        seen.append(order_ids)
        if len(seen) == 1:
            raise RuntimeError("database went away")

    failing.__name__ = "tick"
    monkeypatch.setattr(workflow, "tick", failing)
    for _ in range(3):
        await worker.fast_round(check)
    assert seen == [[order.id], [order.id]]


async def test_a_broken_quick_check_falls_back_to_reading_every_order(monkeypatch):
    seen = []

    class Broken:
        async def look(self, now):
            raise RuntimeError("no")

        def finished(self):
            pass

    async def record(now, order_ids):
        seen.append(order_ids)

    monkeypatch.setattr(workflow, "tick", record)
    await worker.fast_round(Broken())
    assert seen == [None]


async def test_production_finishes_through_the_quick_round(db_session, check):
    machine, _ = await machine_and_material(db_session)
    order = await running(db_session, "CUSTOMER_REPLIED")
    await slot_for(db_session, order, machine)
    await worker.fast_round(check)
    for value, status in (("4", "IN_PRODUCTION"), ("10", "COMPLETED")):
        db_session.add(MachineEvent(machine_id=machine.id, order_id=order.id, event_type="count", value=value,
                                    happened_at=datetime.now(UTC)))
        await db_session.commit()
        await worker.fast_round(check)
        await db_session.refresh(order)
        assert order.status == status


async def test_waiting_events_and_huddles_are_reported(db_session, check):
    await settle(check)
    await db_session.execute(delete(Huddle))
    emit(db_session, "event.order.state_changed", {"order_id": None})
    await db_session.commit()
    work = await check.look(datetime.now(UTC))
    assert work.events and not work.huddles
    from app.models import AuditLog
    from app.orchestrator.outbox import OUTBOX

    await db_session.execute(delete(AuditLog).where(AuditLog.entity == OUTBOX))
    await db_session.commit()
    assert not (await check.look(datetime.now(UTC))).events
    assert await db_session.scalar(select(func.count()).select_from(Huddle)) == 0


async def test_background_checks_run_only_after_a_change(db_session, check):
    runs = []

    async def look():
        runs.append(1)

    order = await running(db_session, "CONFIRMED")
    watch = quick_check.OnlyAfterChange(look, name="look", waiting_for=timedelta(minutes=30))
    await watch()
    await watch()
    assert len(runs) == 1
    _, material = await machine_and_material(db_session)
    db_session.add(PurchaseRequest(material_id=material.id, order_id=order.id, quantity=Decimal(1), status="draft"))
    await db_session.commit()
    await watch()
    await watch()
    assert len(runs) == 2
    # Time passing alone: the order has now waited long enough to be stuck.
    watch.waiting_for = timedelta(seconds=-60)
    await watch()
    assert len(runs) == 3
    watch.last_run -= quick_check.FULL_ROUND_SECONDS
    await watch()
    assert len(runs) == 4


async def test_a_background_check_that_failed_runs_again(db_session, check):
    runs = []

    async def look():
        runs.append(1)
        if len(runs) == 1:
            raise RuntimeError("no")

    watch = quick_check.OnlyAfterChange(look, name="look")
    for _ in range(3):
        await worker.attempt(watch)
    assert len(runs) == 2


async def test_a_background_check_keeps_its_own_pace(db_session, check):
    runs = []

    async def look():
        runs.append(1)

    watch = quick_check.OnlyAfterChange(look, name="look", at_most_every=60)
    await watch()
    await running(db_session, "CONFIRMED")
    await watch()
    assert len(runs) == 1
    watch.last_run -= 60
    await watch()
    assert len(runs) == 2
