"""Final check, material used and delivery between the last machine count and COMPLETED."""

import asyncio
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import pytest
from sqlalchemy import func, select

from app.models import (
    BomLine,
    Machine,
    Notification,
    Order,
    OrderLine,
    ScheduleSlot,
    StockHold,
    StockMovement,
    WorkflowRun,
)
from app.orchestrator.workflow import tick


@pytest.fixture
async def finished_job(db_session, catalog, make_order, make_stock, users):
    """Ten parts, 2 kg each: 80 kg in stock, 20 kg held, and the machine step is done."""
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
    await tick()
    await db_session.refresh(order)
    return order


class Steps:
    def __init__(self, client, auth_headers, order, line, material):
        self.client, self.headers = client, auth_headers
        self.path = f"/api/orders/{order.id}"
        self.line, self.material = str(line.id), str(material.id)

    async def check(self, good, rejected=0, role="planner"):
        return await self.client.post(f"{self.path}/checks", headers=self.headers(role), json={
            "lines": [{"order_line_id": self.line, "good_quantity": good, "rejected_quantity": rejected}]})

    async def deliver(self, quantity, role="sales", day=None):
        return await self.client.post(f"{self.path}/deliveries", headers=self.headers(role), json={
            "delivered_on": (day or date(2026, 1, 5)).isoformat(),
            "lines": [{"order_line_id": self.line, "quantity": quantity}]})

    async def use_material(self, quantity, role="store"):
        return await self.client.post(f"{self.path}/material-use", headers=self.headers(role), json={
            "lines": [{"material_id": self.material, "quantity": quantity}]})

    async def close_short(self, role="manager"):
        return await self.client.post(f"{self.path}/close-short", headers=self.headers(role),
                                      json={"reason": "Customer accepts 8"})


@pytest.fixture
async def steps(client, auth_headers, finished_job, catalog, db_session):
    line = await db_session.scalar(select(OrderLine).where(OrderLine.order_id == finished_job.id))
    return Steps(client, auth_headers, finished_job, line, catalog.material)


async def stock_and_holds(session):
    stock = await session.scalar(select(func.sum(StockMovement.quantity)))
    held = await session.scalar(select(func.coalesce(func.sum(StockHold.quantity), 0)))
    return stock, held


async def test_machines_done_asks_people_and_keeps_the_stock_held(finished_job, db_session, users):
    assert finished_job.status == "FINAL_CHECK" and finished_job.completed_at is None
    assert await stock_and_holds(db_session) == (80, 20)
    kinds = {(row.kind, row.user_id) for row in await db_session.scalars(select(Notification))}
    assert ("final_check", users["planner"].id) in kinds
    assert ("material_use", users["store"].id) in kinds
    assert ("final_check", users["store"].id) not in kinds


async def test_full_path_takes_real_material_out_and_completes(steps, finished_job, db_session, client, auth_headers):
    listed = await client.get("/api/material-use", headers=auth_headers("store"))
    assert [(row["order_number"], Decimal(row["materials"][0]["needed"])) for row in listed.json()] == [
        (finished_job.order_number, 20)]
    assert (await steps.use_material("23.5")).status_code == 204  # more than planned: real scrap
    assert await stock_and_holds(db_session) == (Decimal("56.5"), 0)
    assert (await client.get("/api/material-use", headers=auth_headers("store"))).json() == []
    assert (await steps.use_material("23.5")).status_code == 409  # a second click never takes it twice

    checked = await steps.check(8, 2)
    assert checked.status_code == 201 and checked.json()["status"] == "FINAL_CHECK"
    checked = await steps.check(2)
    assert checked.json()["status"] == "READY_TO_DELIVER"
    first = await steps.deliver(6)
    assert first.json()["status"] == "READY_TO_DELIVER"
    second = await steps.deliver(4)
    assert second.json()["status"] == "COMPLETED"
    assert [row["delivery_number"] for row in second.json()["deliveries"]] == [
        f"{finished_job.order_number}-D1", f"{finished_job.order_number}-D2"]
    await db_session.refresh(finished_job)
    assert finished_job.completed_at is not None


async def test_delivered_order_waits_for_the_material_record(steps, finished_job, db_session, client, auth_headers):
    await steps.check(10)
    assert (await steps.deliver(10)).json()["status"] == "READY_TO_DELIVER"
    detail = (await client.get(f"/api/orders/{finished_job.id}", headers=auth_headers("manager"))).json()
    codes = {row["code"] for row in detail["progress"]["blockers"]}
    assert "material_use_unrecorded" in codes and "delivery_waiting" not in codes
    assert (await steps.use_material(18)).status_code == 204  # less than planned
    await db_session.refresh(finished_job)
    assert finished_job.status == "COMPLETED"
    assert await stock_and_holds(db_session) == (62, 0)


async def test_only_checked_parts_leave(steps):
    assert (await steps.deliver(1)).status_code == 409
    await steps.check(8, 2)
    assert (await steps.deliver(9)).status_code == 409
    assert (await steps.deliver(8)).status_code == 201  # a part delivery before the rework is done
    assert (await steps.check(3)).status_code == 422  # more good parts than ordered
    tomorrow = datetime.now(UTC).date() + timedelta(days=2)
    assert (await steps.deliver(1, day=tomorrow)).status_code == 422


async def test_mistakes_can_be_taken_back(steps, client, auth_headers):
    check = (await steps.check(10)).json()["checks"][0]["id"]
    delivery = (await steps.deliver(4)).json()["deliveries"][0]["id"]
    remove = f"{steps.path}/checks/{check}"
    assert (await client.delete(remove, headers=auth_headers("planner"))).status_code == 409
    cancel = f"{steps.path}/deliveries/{delivery}/cancel"
    assert (await client.post(cancel, headers=auth_headers("sales"))).status_code == 200
    assert (await client.post(cancel, headers=auth_headers("sales"))).status_code == 409
    removed = await client.delete(remove, headers=auth_headers("planner"))
    assert removed.json()["status"] == "FINAL_CHECK" and removed.json()["checks"] == []
    await steps.check(10)
    again = (await steps.deliver(4)).json()
    assert again["deliveries"][-1]["delivery_number"].endswith("-D2")  # a printed number is never reused


async def test_close_short(steps, finished_job, db_session):
    await steps.check(8, 2)
    assert (await steps.close_short()).status_code == 409  # nothing delivered
    await steps.deliver(8)
    assert (await steps.close_short()).status_code == 409  # material not recorded
    await steps.use_material(20)
    assert (await steps.close_short("sales")).status_code == 403
    assert (await steps.close_short()).json()["status"] == "COMPLETED"


async def test_material_must_be_in_stock_and_complete(steps, client, auth_headers, db_session):
    assert (await steps.use_material(81)).status_code == 409
    assert await stock_and_holds(db_session) == (80, 20)
    empty = await client.post(f"{steps.path}/material-use", headers=auth_headers("store"),
                              json={"lines": [{"material_id": steps.line, "quantity": 1}]})
    assert empty.status_code == 409


async def test_two_clerks_record_the_material_once(steps, db_session):
    answers = await asyncio.gather(steps.use_material(20), steps.use_material(20))
    assert sorted(answer.status_code for answer in answers) == [204, 409]
    assert await stock_and_holds(db_session) == (60, 0)


async def test_who_may_do_what(steps, finished_job, client, auth_headers):
    assert (await steps.check(1, role="sales")).status_code == 403
    assert (await steps.deliver(1, role="planner")).status_code == 403
    assert (await steps.use_material(1, role="manager")).status_code == 403
    assert (await client.post(f"{steps.path}/cancel", headers=auth_headers("sales"),
                              json={"reason": "x"})).status_code == 403


async def test_material_can_be_recorded_before_the_machines_start(db_session, catalog, make_order, make_stock,
                                                                  client, auth_headers):
    db_session.add(BomLine(part_id=catalog.part.id, material_id=catalog.material.id, quantity_per_part=2, scrap_rate=0))
    await make_stock(80)
    order = await make_order(10, status="CUSTOMER_REPLIED")
    early = await make_order(10, status="PLANNED")
    path = "/api/orders/{}/material-use"
    body = {"lines": [{"material_id": str(catalog.material.id), "quantity": 20}]}
    assert (await client.post(path.format(order.id), headers=auth_headers("store"), json=body)).status_code == 204
    assert (await client.post(path.format(early.id), headers=auth_headers("store"), json=body)).status_code == 409
    fresh = await db_session.get(Order, order.id, populate_existing=True)
    assert fresh.status == "CUSTOMER_REPLIED"


async def test_plc_machine_refuses_manual_output(db_session, client, auth_headers):
    machine = Machine(code="PLC-1", machine_type="cnc_mill", name="Mill", data_source="plc")
    db_session.add(machine)
    await db_session.commit()
    response = await client.post(f"/api/machines/{machine.id}/output", headers=auth_headers("manager"), json={"count": 1})
    assert response.status_code == 409 and "PLC" in response.json()["detail"]


async def test_progress_shows_final_check_and_delivery_as_steps(steps, finished_job, client, auth_headers):
    async def stages():
        detail = await client.get(f"/api/orders/{finished_job.id}", headers=auth_headers("manager"))
        progress = detail.json()["progress"]
        return progress["current_stage"], [row["state"] for row in progress["stages"][-3:]]

    assert await stages() == ("final_check", ["done", "waiting", "pending"])
    await steps.check(6)
    await steps.deliver(4)  # a part delivery can leave before the check is finished
    assert await stages() == ("final_check", ["done", "waiting", "active"])
    await steps.check(4)
    assert await stages() == ("delivery", ["done", "done", "waiting"])
    await steps.deliver(6)
    assert await stages() == ("delivery", ["done", "done", "waiting"])  # the store still has to record material
    await steps.use_material(20)
    assert await stages() == (None, ["done", "done", "done"])

    timeline = (await client.get(f"/api/orders/{finished_job.id}/timeline", headers=auth_headers("manager"))).json()
    assert {"final_check", "delivery"} <= {row["stage"] for row in timeline}


async def test_order_completed_without_a_check_does_not_claim_one(make_order, db_session):
    from app.orchestrator.progress import order_progress

    order = await make_order(10, status="COMPLETED")
    stages = {row.key: row for row in (await order_progress(db_session, [order]))[order.id].stages}
    assert stages["production"].state == "done"
    assert stages["final_check"].state == stages["delivery"].state == "not_required"
