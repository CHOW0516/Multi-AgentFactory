"""GET /api/floor reads a fixed number of statements however many machines are placed."""

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import event, select, text

from app.agents.monitoring import jobs_for, slot_for
from app.api import machine_ops
from app.api.machine_ops import local_start
from app.core.db import get_engine
from app.models import Machine, MachineEvent, ScheduleSlot

from .test_workflow import make_order

KINDS = ("idle", "active", "late", "done", "future")
LAYOUT_LOCK = 78301420


async def add_machines(session, order, start, count, now, kinds=KINDS):
    """Machines cycle through `kinds`: no job, active job, running late, finished job, only a future job."""
    midpoint = local_start(now) + (now - local_start(now)) / 2
    for index in range(start, count):
        kind = kinds[index % len(kinds)]
        machine = Machine(code=f"M-{index:03}", name=f"Machine {index}", machine_type="cnc_mill",
                          status="running" if kind in ("active", "late") else "idle")
        session.add(machine)
        await session.flush()
        if kind == "idle":
            continue
        slot = dict(order_id=order.id, machine_id=machine.id, status="locked", quantity=10)
        if kind == "future":
            session.add(ScheduleSlot(**slot, routing_step=1, start_at=now + timedelta(hours=1), end_at=now + timedelta(hours=2)))
            continue
        begin, end = (now - timedelta(hours=1), now + timedelta(hours=1)) if kind == "active" else (now - timedelta(hours=3), now - timedelta(hours=1))
        session.add_all([
            ScheduleSlot(**slot, routing_step=1, start_at=begin - timedelta(hours=5), end_at=begin - timedelta(hours=4)),  # older job loses
            ScheduleSlot(**slot, routing_step=2, start_at=begin, end_at=end),
            ScheduleSlot(**{**slot, "status": "tentative"}, routing_step=3, start_at=begin + timedelta(minutes=1), end_at=end),  # not locked
        ])
        reported = "10" if kind == "done" else "7"
        for value, at in (("99", begin - timedelta(minutes=5)), ("3", begin + timedelta(minutes=5)), (reported, begin + timedelta(minutes=30))):
            session.add(MachineEvent(machine_id=machine.id, event_type="count", value=value, order_id=order.id, happened_at=at))
        session.add(MachineEvent(machine_id=machine.id, event_type="status", value="running", happened_at=midpoint))
    await session.commit()


async def test_production_waits_for_reply_even_with_locked_slot(db_session):
    from app.orchestrator import workflow

    now = datetime.now(UTC)
    order = await make_order(db_session, status="REPLY_DRAFTED")
    run = workflow.WorkflowRun(order_id=order.id, state=order.status, attempts={})
    db_session.add(run)
    await add_machines(db_session, order, 0, 1, now, ("active",))
    machine_id = await db_session.scalar(select(Machine.id).where(Machine.code == "M-000"))
    assert await slot_for(db_session, machine_id, now) is None
    assert not await jobs_for(db_session, [machine_id], now)
    await workflow.production_progress(db_session, order, run, now)
    assert order.status == "REPLY_DRAFTED"
    order.status = run.state = "CUSTOMER_REPLIED"
    await db_session.flush()
    assert (await slot_for(db_session, machine_id, now)).order_id == order.id
    assert machine_id in await jobs_for(db_session, [machine_id], now)


async def test_interrupted_operation_needs_only_the_actual_output_counts(db_session):
    from app.orchestrator import workflow

    now = datetime.now(UTC)
    order = await make_order(db_session, status="IN_PRODUCTION")
    run = workflow.WorkflowRun(order_id=order.id, state=order.status, attempts={})
    machine = Machine(code="M-SETUP", name="Mill", machine_type="cnc_mill")
    db_session.add_all([machine, run])
    await db_session.flush()
    common = dict(order_id=order.id, machine_id=machine.id)
    for i, quantity in enumerate((0, 13, 7)):
        begin = now - timedelta(hours=6 - 2 * i)
        db_session.add(ScheduleSlot(**common, status="locked", routing_step=1, quantity=quantity,
                                    start_at=begin, end_at=begin + timedelta(hours=1)))
    await db_session.flush()
    after_setup = now - timedelta(hours=4, minutes=30)
    assert await slot_for(db_session, machine.id, after_setup) is None
    assert not await jobs_for(db_session, [machine.id], after_setup)
    for minutes, count in ((181, 13), (65, 6), (61, 7)):
        db_session.add(MachineEvent(**common, event_type="count", value=str(count),
                                    happened_at=now - timedelta(minutes=minutes)))
        await db_session.flush()
        await workflow.production_progress(db_session, order, run, now)
        if count != 7:
            assert not run.attempts.get("task")
    assert run.attempts["task"]["action"] == "close_order"


async def statements(client, headers):
    seen = []
    engine = get_engine().sync_engine

    def record(connection, cursor, statement, *args):
        seen.append(statement)

    event.listen(engine, "before_cursor_execute", record)
    try:
        response = await client.get("/api/floor", headers=headers)
    finally:
        event.remove(engine, "before_cursor_execute", record)
    assert response.status_code == 200, response.text
    return response.json(), len(seen)


@pytest.mark.parametrize("kinds", [("idle",), ("active",), ("late",), KINDS], ids=["no-job", "active", "running-late", "mixed"])
async def test_floor_statement_count_is_independent_of_machine_count(client, auth_headers, db_session, kinds):
    now = datetime.now(UTC)
    order = await make_order(db_session, status="IN_PRODUCTION")
    counts, added = {}, 0
    for total in (len(kinds) if kinds is KINDS else 2, 20, 50):  # the mixed set needs one of each kind
        await add_machines(db_session, order, added, total, now, kinds)
        added = total
        body, counts[total] = await statements(client, auth_headers("planner"))
        assert len(body["machines"]) == total
    assert len(set(counts.values())) == 1 and max(counts.values()) <= 16, counts


async def test_floor_matches_job_rules(client, auth_headers, db_session):
    now = datetime.now(UTC)
    order = await make_order(db_session, status="IN_PRODUCTION")
    await add_machines(db_session, order, 0, 10, now)
    body, _ = await statements(client, auth_headers("planner"))
    by_code = {machine["code"]: machine for machine in body["machines"]}
    assert list(by_code) == sorted(by_code)
    for index in range(10):
        kind = KINDS[index % len(KINDS)]
        machine = by_code[f"M-{index:03}"]
        has_job = kind in ("active", "late")  # done and future jobs show no order
        assert machine["current_order_number"] == (order.order_number if has_job else None), kind
        assert machine["part_count"] == (7 if has_job else 0), kind
        assert machine["utilisation_today"] == pytest.approx(0.0 if kind in ("idle", "future") else 50.0, abs=0.5), kind
    # The batched lookup applies the same job rules as the per-machine one.
    machines = list(await db_session.scalars(select(Machine)))
    jobs = await jobs_for(db_session, [machine.id for machine in machines], now)
    for machine in machines:
        single = await slot_for(db_session, machine.id, now)
        assert (jobs[machine.id][0].id if machine.id in jobs else None) == (single.id if single else None), machine.code


async def test_floor_releases_layout_lock_before_job_queries(client, auth_headers, db_session, monkeypatch):
    await add_machines(db_session, await make_order(db_session, status="IN_PRODUCTION"), 0, 3, datetime.now(UTC))
    seen = []
    real = machine_ops.jobs_for

    async def probe(session, ids, at):
        # An admin layout save takes the exclusive lock; it must not wait for the rest of this request.
        seen.append(await db_session.scalar(text(f"SELECT pg_try_advisory_xact_lock({LAYOUT_LOCK})")))
        await db_session.rollback()
        return await real(session, ids, at)

    monkeypatch.setattr(machine_ops, "jobs_for", probe)
    assert (await client.get("/api/floor", headers=auth_headers("planner"))).status_code == 200
    assert seen == [True]
