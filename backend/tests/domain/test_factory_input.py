"""Wrong or repeated input for stock, master data, machines and layouts must be refused, never saved."""

import asyncio
import time
from datetime import time as clock
from datetime import timedelta
from decimal import Decimal
from uuid import uuid4

import pytest
from sqlalchemy import delete, func, select

from app.agents.planning import service as planner
from app.api.materials import local_today
from app.floor import validate_layout
from app.models import (
    AuditLog,
    FactoryMemory,
    Holiday,
    Machine,
    MachineEvent,
    MaintenanceEvent,
    Shift,
    StockMovement,
)
from app.orchestrator.memory import relevant_memories_for, search_memories
from app.schemas.contracts import MachineRaw
from app.schemas.floor import LayoutIn


async def stock_of(session, material):
    return await session.scalar(select(func.sum(StockMovement.quantity)).where(StockMovement.material_id == material.id))


async def test_an_adjustment_cannot_take_stock_below_zero(catalog, make_stock, db_session, client, auth_headers):
    await make_stock(10)
    body = {"material_id": str(catalog.material.id), "movement_type": "adjust", "reason": "count"}
    refused = await client.post("/api/stock-movements", headers=auth_headers("store"), json=body | {"quantity": -11})
    assert refused.status_code == 409 and "below zero" in refused.json()["detail"]
    both = await asyncio.gather(*[
        client.post("/api/stock-movements", headers=auth_headers("store"), json=body | {"quantity": -10}) for _ in range(2)])
    assert sorted(response.status_code for response in both) == [201, 409]
    assert await stock_of(db_session, catalog.material) == 0


async def test_an_order_returns_only_what_it_took(catalog, make_order, make_stock, db_session, client, auth_headers):
    await make_stock(10)
    order = await make_order(status="IN_PRODUCTION")
    body = {"material_id": str(catalog.material.id), "order_id": str(order.id)}

    async def move(kind, quantity):
        return (await client.post("/api/stock-movements", headers=auth_headers("store"),
                                  json=body | {"movement_type": kind, "quantity": quantity})).status_code

    assert await move("return", 1) == 409
    assert await move("issue", 6) == 201
    assert await move("return", 4) == 201
    assert await move("return", 3) == 409
    assert await move("return", 2) == 201
    assert await stock_of(db_session, catalog.material) == 10


async def test_a_new_arrival_date_cannot_be_in_the_past(catalog, client, auth_headers):
    headers = auth_headers("store")
    supplier = (await client.post("/api/suppliers", headers=auth_headers("admin"), json={"name": "Metal Co"})).json()
    order = {"material_id": str(catalog.material.id), "supplier_id": supplier["id"], "quantity": 5, "send": True}
    yesterday = (local_today() - timedelta(days=1)).isoformat()
    assert (await client.post("/api/purchase-requests", headers=headers, json=order | {"expected_on": yesterday})).status_code == 422
    sent = await client.post("/api/purchase-requests", headers=headers, json=order | {"expected_on": local_today().isoformat()})
    assert sent.status_code == 201, sent.text
    late = await client.post(f"/api/purchase-requests/{sent.json()['id']}/send", headers=headers, json={"expected_on": yesterday})
    assert late.status_code == 422 and "has passed" in late.json()["detail"]


@pytest.mark.parametrize(("path", "good", "bad"), [
    ("/api/customers", {"code": "NEW", "name": "New Co"},
     [{"name": "  "}, {"code": ""}, {"name": "a\x07b"}, {"email": "not an email"}, {"name": "x" * 201}]),
    ("/api/suppliers", {"name": "Steel Co"}, [{"name": " "}, {"email": "x"}]),
    ("/api/parts", {"part_number": "P-1", "revision": "A"}, [{"part_number": " "}, {"qc_sample_every": 0}]),
    ("/api/holidays", {"holiday_date": "2027-01-01", "name": "New Year"}, [{"holiday_date": "0001-01-01"}, {"holiday_date": 0}, {"name": ""}]),
    ("/api/shifts", {"name": "Day", "weekday": 0, "start_time": "08:00", "end_time": "17:00"},
     [{"start_time": "08:00+05:00"}, {"end_time": "24:00"}, {"end_time": "20260101"}, {"weekday": 7}, {"end_time": "08:00"}]),
])
async def test_master_data_refuses_nonsense_and_twins(catalog, client, auth_headers, path, good, bad):
    headers = auth_headers("admin")
    for change in bad:
        assert (await client.post(path, headers=headers, json=good | change)).status_code == 422, change
    created = await client.post(path, headers=headers, json=good)
    assert created.status_code == 201, created.text
    twin = {key: f" {value.lower()} " if key in ("name", "code", "part_number") else value for key, value in good.items()}
    assert (await client.post(path, headers=headers, json=twin)).status_code == 409
    # The row itself is not its own twin.
    assert (await client.patch(f"{path}/{created.json()['id']}", headers=headers, json=good)).status_code == 200


async def test_bom_and_routing_refuse_impossible_lines_and_survive_two_editors(catalog, client, auth_headers):
    headers, part = auth_headers("admin"), f"/api/parts/{catalog.part.id}"
    line = {"material_id": str(catalog.material.id), "quantity_per_part": "1.5", "scrap_rate": "0.05"}
    step = {"step_number": 1, "machine_type": "cnc_mill", "setup_minutes": 5, "cycle_seconds_per_part": 10}
    for lines in ([line | {"quantity_per_part": -1}], [line | {"quantity_per_part": 0}], [line | {"quantity_per_part": "0.00001"}],
                  [line | {"scrap_rate": -1}], [line | {"scrap_rate": 5}], [line, line]):
        assert (await client.post(f"{part}/bom", headers=headers, json=lines)).status_code == 422, lines
    for steps in ([step | {"setup_minutes": -1}], [step | {"cycle_seconds_per_part": -1}], [step | {"step_number": 0}],
                  [step | {"machine_type": " "}], [step | {"setup_minutes": 0, "cycle_seconds_per_part": 0}],
                  [step | {"step_number": number} for number in range(1, 60)]):
        assert (await client.post(f"{part}/routing", headers=headers, json=steps)).status_code == 422
    assert (await client.post(f"/api/parts/{uuid4()}/bom", headers=headers, json=[line])).status_code == 404
    for name, rows in (("bom", [line]), ("routing", [step])):
        saves = await asyncio.gather(*[client.post(f"{part}/{name}", headers=headers, json=rows) for _ in range(6)])
        assert {save.status_code for save in saves} == {200}
        assert len((await client.get(f"{part}/{name}", headers=headers)).json()) == 1


async def test_a_name_cannot_be_cleared(client, auth_headers):
    headers = auth_headers("admin")
    user = next(row for row in (await client.get("/api/users", headers=headers)).json() if row["role"] == "store")
    kept = await client.patch(f"/api/users/{user['id']}", headers=headers, json={"name": None})
    assert kept.status_code == 200 and kept.json()["name"] == user["name"]
    assert (await client.patch(f"/api/users/{user['id']}", headers=headers, json={"name": " "})).status_code == 422


async def test_a_breakdown_reported_twice_is_one_breakdown(db_session, client, auth_headers):
    from app.agents.monitoring import apply_reading

    machine = Machine(code="M1", name="Mill", machine_type="cnc_mill", status="running")
    db_session.add(machine)
    await db_session.commit()
    url, headers = f"/api/machines/{machine.id}/breakdown", auth_headers("planner")
    reports = await asyncio.gather(*[client.post(url, headers=headers, json={"note": "belt"}) for _ in range(5)])
    assert {report.status_code for report in reports} == {202}
    assert (await client.post(url, headers=headers, json={"expected_hours": 3})).status_code == 202
    event = (await db_session.scalars(select(MaintenanceEvent))).one()
    assert event.note == "belt" and event.end_at is not None

    # The status reading of a later report belongs to the breakdown that is already open.
    now = event.start_at + timedelta(minutes=1)
    await apply_reading(db_session, MachineRaw(machine_id=machine.id, kind="status", value="down", at=now), uuid4())
    await db_session.commit()
    assert machine.status == "down"
    assert await db_session.scalar(select(func.count()).select_from(MaintenanceEvent)) == 1
    assert await db_session.scalar(select(func.count()).select_from(MachineEvent)) == 1


async def test_bulk_source_refuses_an_endless_list(client, auth_headers):
    response = await client.post("/api/admin/plc/bulk-source", headers=auth_headers("admin"),
                                 json={"data_source": "manual", "machine_ids": [str(uuid4())] * 40_000})
    assert response.status_code == 422


async def test_a_saved_line_has_a_name_and_no_loose_links(client, auth_headers):
    headers = auth_headers("planner")
    block = {"id": "a", "kind": "machine", "name": "Mill", "machineType": "cnc_mill", "x": 0, "y": 0, "cycleSeconds": 1,
             "setupMinutes": 0, "scrapPercent": 0, "breakdownsPerDay": 0, "repairMinutes": 0}
    design = {"blocks": [block], "links": [], "jobs": []}
    for body in ({"name": "  ", "design": design}, {"name": "L", "design": design | {"blocks": [block, block]}},
                 {"name": "L", "design": design | {"links": [{"id": "l", "from": "a", "to": "gone"}]}}):
        assert (await client.post("/api/sim-lines", headers=headers, json=body)).status_code == 422
    assert (await client.post("/api/sim-lines", headers=headers, json={"name": " L ", "design": design})).json()["name"] == "L"


def test_machine_codes_differ_by_more_than_case_and_overlaps_stop_early():
    def machine(code, x):
        return {"id": uuid4(), "code": code, "name": "m", "machine_type": "cnc_mill", "x": x, "y": 0}

    layout = {"revision": 0, "origin_x": 0, "origin_y": 0, "columns": 100, "rows": 100, "decor": []}
    assert validate_layout(LayoutIn(**layout, machines=[machine("m1", 0), machine("M1", 20)])) == ["Duplicate machine code: M1"]
    pile = LayoutIn(**layout, machines=[machine(f"m{number}", 0) for number in range(2000)])
    assert len(validate_layout(pile)) < 30


async def test_plan_checks_hold_no_database_connection_while_solving(catalog, db_session, monkeypatch):
    held = []

    def slow(scenario, **limits):
        held.append(db_session.in_transaction())
        time.sleep(0.05)
        return [], {"as_requested": "no plan"}

    monkeypatch.setattr(planner, "propose", slow)
    with pytest.raises(ValueError, match="no plan"):
        await planner.what_if(db_session, planner.WhatIfRequest(
            part_id=catalog.part.id, quantity=Decimal(1), due_date=local_today()))
    assert held == [False]


async def deletes_logged(session, entity):
    return await session.scalar(select(func.count()).select_from(AuditLog).where(
        AuditLog.action == "delete", AuditLog.entity == entity))


async def test_shifts_can_be_deleted_but_never_the_last_one(db_session, client, auth_headers):
    await db_session.execute(delete(Shift))
    shifts = [Shift(name="Day", weekday=day, start_time=clock(8), end_time=clock(17)) for day in range(3)]
    db_session.add_all(shifts)
    await db_session.commit()
    paths = [f"/api/shifts/{shift.id}" for shift in shifts]
    for role in ("store", "sales"):
        assert (await client.delete(paths[0], headers=auth_headers(role))).status_code == 403
    headers = auth_headers("planner")
    assert (await client.delete(paths[0], headers=headers)).status_code == 204
    assert (await client.delete(paths[0], headers=headers)).status_code == 404
    both = await asyncio.gather(*[client.delete(path, headers=headers) for path in paths[1:]])
    assert sorted(answer.status_code for answer in both) == [204, 409]
    assert "Add another shift first" in next(answer for answer in both if answer.status_code == 409).json()["detail"]
    assert await db_session.scalar(select(func.count()).select_from(Shift)) == 1
    assert await deletes_logged(db_session, "shifts") == 2


async def test_a_holiday_can_be_deleted_once(db_session, client, auth_headers):
    holiday = Holiday(holiday_date=local_today(), name="Typed by mistake")
    db_session.add(holiday)
    await db_session.commit()
    path = f"/api/holidays/{holiday.id}"
    assert (await client.delete(path, headers=auth_headers("store"))).status_code == 403
    both = await asyncio.gather(*[client.delete(path, headers=auth_headers("planner")) for _ in range(2)])
    assert sorted(answer.status_code for answer in both) == [204, 404]
    assert await deletes_logged(db_session, "holidays") == 1


async def test_a_removed_memory_is_gone_for_people_and_ping_but_kept_on_record(db_session, client, auth_headers, users):
    memory = FactoryMemory(scope_type="policy", scope_key="factory", summary="Never run on Sunday", source_type="user_note",
                           created_by=users["planner"].id)
    db_session.add_all([memory, FactoryMemory(scope_type="policy", scope_key="factory", summary="From a machine",
                                              source_type="plc_drift")])
    await db_session.commit()
    admin, path = auth_headers("admin"), f"/api/memories/{memory.id}"
    listed = {row["summary"]: row for row in (await client.get("/api/memories", headers=admin)).json()}
    assert listed["Never run on Sunday"]["created_by_name"] == users["planner"].name
    assert listed["Never run on Sunday"]["created_at"] and listed["From a machine"]["created_by_name"] is None

    for role in ("planner", "manager", "sales", "store"):
        assert (await client.delete(path, headers=auth_headers(role))).status_code == 403
    assert (await client.delete(path, headers=admin)).status_code == 204
    assert (await client.delete(path, headers=admin)).status_code == 404
    assert (await client.delete(f"/api/memories/{uuid4()}", headers=admin)).status_code == 404

    assert [row["summary"] for row in (await client.get("/api/memories", headers=admin)).json()] == ["From a machine"]
    assert [row.summary for row in await search_memories(db_session)] == ["From a machine"]
    assert [row["summary"] for row in await relevant_memories_for(db_session)] == ["From a machine"]
    await db_session.refresh(memory)
    assert memory.active is False
    entry = await db_session.scalar(select(AuditLog).where(AuditLog.entity == "factory_memories"))
    assert entry.user_id == users["admin"].id and entry.after["active"] is False


async def test_movements_of_one_order_show_what_a_return_may_bring_back(
        catalog, make_order, make_stock, client, auth_headers):
    await make_stock(100)
    order, headers = await make_order(), auth_headers("store")
    keys = {"material_id": str(catalog.material.id), "order_id": str(order.id)}
    for kind, quantity in (("issue", 30), ("return", 12)):
        sent = await client.post("/api/stock-movements", headers=headers,
                                 json=keys | {"movement_type": kind, "quantity": quantity, "reason": "test"})
        assert sent.status_code == 201, sent.text
    rows = (await client.get("/api/stock-movements", headers=headers, params=keys)).json()
    left = -sum(Decimal(row["quantity"]) for row in rows if row["movement_type"] in ("issue", "return"))
    assert left == 18
    for quantity, status in ((19, 409), (18, 201)):
        assert (await client.post("/api/stock-movements", headers=headers, json=keys | {
            "movement_type": "return", "quantity": quantity, "reason": "test"})).status_code == status


@pytest.mark.parametrize("value", ["1e30", "-1", "NaN", "Infinity"])
async def test_a_setting_outside_its_range_is_refused(client, auth_headers, value):
    answer = await client.patch(
        "/api/settings", headers={**auth_headers("admin"), "Content-Type": "application/json"},
        content=f'{{"values": {{"energy_peak_rate": {value}}}}}',
    )
    assert answer.status_code in (400, 422) and "energy_peak_rate must" not in answer.text
