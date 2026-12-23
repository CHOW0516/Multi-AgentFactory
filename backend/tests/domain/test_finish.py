"""Machines done: the planned material leaves stock, the order completes, and the store can correct the amount."""

import asyncio
from datetime import UTC, datetime, timedelta
from decimal import Decimal

import pytest
from sqlalchemy import func, select

from app.models import (
    BomLine,
    FinalCheck,
    Machine,
    Notification,
    OrderLine,
    ScheduleSlot,
    StockHold,
    StockMovement,
    WorkflowRun,
)
from app.orchestrator.workflow import tick


@pytest.fixture
async def job(db_session, catalog, make_order, make_stock, users):
    """Ten parts, 2 kg each: 80 kg in stock, 20 kg held, and the machine step is done but not noticed yet."""
    db_session.add(BomLine(part_id=catalog.part.id, material_id=catalog.material.id, quantity_per_part=2, scrap_rate=0))
    await make_stock(80)
    order = await make_order(10, status="IN_PRODUCTION")
    machine = Machine(code="CNC-1", machine_type="cnc_mill", name="Mill")
    db_session.add(machine)
    await db_session.flush()
    now = datetime.now(UTC)
    db_session.add_all([
        WorkflowRun(order_id=order.id, state="IN_PRODUCTION", attempts={}),
        StockHold(order_id=order.id, material_id=catalog.material.id, quantity=20, hold_type="firm"),
        ScheduleSlot(order_id=order.id, machine_id=machine.id, routing_step=1, quantity=10, status="done",
                     start_at=now - timedelta(hours=2), end_at=now - timedelta(hours=1)),
    ])
    await db_session.commit()
    return order


@pytest.fixture
def correct(client, auth_headers, job, catalog):
    async def post(quantity, role="store", material_id=catalog.material.id):
        return await client.post(f"/api/orders/{job.id}/material-use", headers=auth_headers(role), json={
            "lines": [{"material_id": str(material_id), "quantity": quantity}]})

    return post


async def stock_and_holds(session):
    stock = await session.scalar(select(func.sum(StockMovement.quantity)))
    held = await session.scalar(select(func.coalesce(func.sum(StockHold.quantity), 0)))
    return stock, held


async def material_notices(session):
    return list(await session.scalars(select(Notification).where(Notification.kind == "material_use")))


async def test_machines_done_takes_the_plan_out_and_completes(job, db_session, client, auth_headers):
    await tick()
    await db_session.refresh(job)
    assert job.status == "COMPLETED" and job.completed_at is not None
    assert await stock_and_holds(db_session) == (60, 0)
    assert await material_notices(db_session) == []  # nobody has to do anything
    await tick()
    assert await stock_and_holds(db_session) == (60, 0)  # taken once only
    listed = (await client.get("/api/material-use", headers=auth_headers("manager"))).json()
    assert [(row["order_number"], Decimal(row["materials"][0]["planned"]), Decimal(row["materials"][0]["used"]))
            for row in listed] == [(job.order_number, 20, 20)]


async def test_low_stock_never_blocks_completion_and_tells_the_store(job, db_session, make_stock, users, catalog):
    await make_stock(-65)  # a cycle count found only 15 kg
    await tick()
    await db_session.refresh(job)
    assert job.status == "COMPLETED"
    assert await stock_and_holds(db_session) == (0, 0)
    notices = await material_notices(db_session)
    assert users["store"].id in {notice.user_id for notice in notices}
    assert catalog.material.code in notices[0].body


async def test_material_held_for_another_order_is_left_alone(job, db_session, make_order, catalog):
    other = await make_order(10, status="CONFIRMED")
    db_session.add(StockHold(order_id=other.id, material_id=catalog.material.id, quantity=70, hold_type="firm"))
    await db_session.commit()
    await tick()
    assert await stock_and_holds(db_session) == (70, 70)
    assert await material_notices(db_session)


async def test_material_issued_by_hand_before_is_not_taken_twice(job, db_session, client, auth_headers, catalog):
    issued = await client.post("/api/stock-movements", headers=auth_headers("store"), json={
        "material_id": str(catalog.material.id), "quantity": -8, "movement_type": "issue", "order_id": str(job.id)})
    assert issued.status_code == 201, issued.text
    await tick()
    assert await stock_and_holds(db_session) == (60, 0)


@pytest.mark.parametrize("state", ["FINAL_CHECK", "READY_TO_DELIVER"])
@pytest.mark.parametrize("recorded", [False, True])
async def test_order_waiting_at_a_removed_step_is_completed(job, db_session, state, recorded):
    run = await db_session.scalar(select(WorkflowRun).where(WorkflowRun.order_id == job.id))
    job.status = run.state = state
    if recorded:  # the store had already taken the real amount out
        job.material_recorded_at = datetime.now(UTC)
    line = await db_session.scalar(select(OrderLine).where(OrderLine.order_id == job.id))
    db_session.add(FinalCheck(order_id=job.id, order_line_id=line.id, good_quantity=8, rejected_quantity=2))
    await db_session.commit()
    await tick()
    await db_session.refresh(job)
    assert job.status == "COMPLETED"
    assert await stock_and_holds(db_session) == (80 if recorded else 60, 0)
    assert await db_session.scalar(select(func.count(FinalCheck.id))) == 1  # saved records stay


async def test_store_corrects_the_amount_up_and_down(job, correct, db_session, client, auth_headers):
    assert (await correct(20)).status_code == 409  # not completed yet
    await tick()
    assert (await correct("23.5")).status_code == 204
    assert (await stock_and_holds(db_session))[0] == Decimal("56.5")
    assert (await correct("23.5")).status_code == 204  # the same amount again changes nothing
    assert (await stock_and_holds(db_session))[0] == Decimal("56.5")
    assert (await correct(18)).status_code == 204
    assert (await stock_and_holds(db_session))[0] == 62
    listed = (await client.get("/api/material-use", headers=auth_headers("store"))).json()
    assert Decimal(listed[0]["materials"][0]["used"]) == 18


async def test_wrong_corrections_are_refused(job, correct, db_session):
    await tick()
    assert (await correct(81)).status_code == 409  # more than there is
    assert (await correct(-1)).status_code == 422
    assert (await correct(1, material_id=job.id)).status_code == 422  # not a material of this order
    assert (await correct(21, role="manager")).status_code == 403
    assert (await stock_and_holds(db_session))[0] == 60


async def test_double_click_corrects_once(job, correct, db_session):
    await tick()
    answers = await asyncio.gather(correct(25), correct(25))
    assert [answer.status_code for answer in answers] == [204, 204]
    assert (await stock_and_holds(db_session))[0] == 55


async def test_plc_machine_refuses_manual_output(db_session, client, auth_headers):
    machine = Machine(code="PLC-1", machine_type="cnc_mill", name="Mill", data_source="plc")
    db_session.add(machine)
    await db_session.commit()
    response = await client.post(f"/api/machines/{machine.id}/output", headers=auth_headers("manager"), json={"count": 1})
    assert response.status_code == 409 and "PLC" in response.json()["detail"]
