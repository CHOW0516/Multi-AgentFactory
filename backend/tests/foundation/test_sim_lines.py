"""Saved lines for the machine line simulator."""

DESIGN = {
    "blocks": [
        {"id": "in", "kind": "source", "name": "Material in", "machineType": "", "x": 40, "y": 200,
         "cycleSeconds": 0, "setupMinutes": 0, "scrapPercent": 0, "breakdownsPerDay": 0, "repairMinutes": 0},
        {"id": "m1", "kind": "machine", "name": "Lathe 1", "machineType": "cnc_lathe", "x": 240, "y": 200,
         "cycleSeconds": 90, "setupMinutes": 30, "scrapPercent": 1, "breakdownsPerDay": 0.5, "repairMinutes": 60},
        {"id": "out", "kind": "sink", "name": "Ship out", "machineType": "", "x": 440, "y": 200,
         "cycleSeconds": 0, "setupMinutes": 0, "scrapPercent": 0, "breakdownsPerDay": 0, "repairMinutes": 0},
    ],
    "links": [{"id": "l1", "from": "in", "to": "m1"}, {"id": "l2", "from": "m1", "to": "out"}],
    "jobs": [{"id": "j1", "name": "Job 1", "quantity": 100, "startHour": 0, "dueHour": 24}],
}


async def test_line_create_read_update_delete(client, auth_headers):
    headers = auth_headers("planner")
    created = await client.post("/api/sim-lines", json={"name": " Line A ", "design": DESIGN}, headers=headers)
    assert created.status_code == 201
    line = created.json()
    assert line["name"] == "Line A"
    assert line["design"] == DESIGN  # "from" keeps its name in and out

    listing = (await client.get("/api/sim-lines", headers=auth_headers("manager"))).json()
    assert [row["name"] for row in listing] == ["Line A"]
    assert "design" not in listing[0]

    changed = {**DESIGN, "jobs": [{**DESIGN["jobs"][0], "quantity": 5}]}
    updated = await client.put(f"/api/sim-lines/{line['id']}", json={"name": "Line B", "design": changed}, headers=headers)
    assert updated.status_code == 200
    read = (await client.get(f"/api/sim-lines/{line['id']}", headers=headers)).json()
    assert read["name"] == "Line B"
    assert read["design"]["jobs"][0]["quantity"] == 5

    assert (await client.delete(f"/api/sim-lines/{line['id']}", headers=headers)).status_code == 204
    assert (await client.get(f"/api/sim-lines/{line['id']}", headers=headers)).status_code == 404


async def test_line_roles(client, auth_headers):
    body = {"name": "Line", "design": DESIGN}
    for role in ("sales", "store", "qc"):
        assert (await client.get("/api/sim-lines", headers=auth_headers(role))).status_code == 403
        assert (await client.post("/api/sim-lines", json=body, headers=auth_headers(role))).status_code == 403
    assert (await client.post("/api/sim-lines", json=body, headers=auth_headers("admin"))).status_code == 201


async def test_line_design_is_checked(client, auth_headers):
    headers = auth_headers("manager")
    bad_kind = {**DESIGN, "blocks": [{**DESIGN["blocks"][0], "kind": "robot"}]}
    assert (await client.post("/api/sim-lines", json={"name": "X", "design": bad_kind}, headers=headers)).status_code == 422
    bad_quantity = {**DESIGN, "jobs": [{**DESIGN["jobs"][0], "quantity": 0}]}
    assert (await client.post("/api/sim-lines", json={"name": "X", "design": bad_quantity}, headers=headers)).status_code == 422
    assert (await client.post("/api/sim-lines", json={"name": "", "design": DESIGN}, headers=headers)).status_code == 422
    missing = "/api/sim-lines/00000000-0000-0000-0000-000000000000"
    assert (await client.put(missing, json={"name": "X", "design": DESIGN}, headers=headers)).status_code == 404


async def test_assistant_prepares_a_scenario_copy_without_touching_live_data(client, auth_headers, users, db_session):
    from sqlalchemy import func, select

    from app.api.chat import read_tool, tool_allowed
    from app.models import ScheduleSlot, SimLine

    original = (
        await client.post("/api/sim-lines", json={"name": "Line A", "design": DESIGN}, headers=auth_headers("planner"))
    ).json()
    slots_before = await db_session.scalar(select(func.count()).select_from(ScheduleSlot))
    planner = users["planner"]
    result = await read_tool(
        "prepare_line_simulation",
        {"line": "line a", "jobs": [{"job": "Job 1", "quantity": 250}], "machines": [{"machine": "Lathe 1", "cycle_seconds": 60}]},
        None,
        planner,
        None,
    )
    assert "error" not in result, result
    # An identical repeat (same turn or a replay after worker recovery) reuses the scenario.
    lines_before_repeat = await db_session.scalar(select(func.count()).select_from(SimLine))
    repeat = await read_tool(
        "prepare_line_simulation",
        {"line": "line a", "jobs": [{"job": "Job 1", "quantity": 250}], "machines": [{"machine": "Lathe 1", "cycle_seconds": 60}]},
        None,
        planner,
        None,
    )
    assert repeat["scenario_line_id"] == result["scenario_line_id"]
    assert await db_session.scalar(select(func.count()).select_from(SimLine)) == lines_before_repeat
    assert result["open"] == f"/line-simulator?line={result['scenario_line_id']}&autorun=1"
    assert "Simulated only" in result["note"]
    scenario = (await client.get(f"/api/sim-lines/{result['scenario_line_id']}", headers=auth_headers("planner"))).json()
    assert scenario["design"]["jobs"][0]["quantity"] == 250
    assert scenario["design"]["blocks"][1]["cycleSeconds"] == 60
    unchanged = (await client.get(f"/api/sim-lines/{original['id']}", headers=auth_headers("planner"))).json()
    assert unchanged["design"] == DESIGN
    assert await db_session.scalar(select(func.count()).select_from(ScheduleSlot)) == slots_before

    # The simulator's own validation applies, and unknown names are refused.
    invalid = await read_tool("prepare_line_simulation", {"line": "Line A", "jobs": [{"job": "Job 1", "quantity": 0}]}, None, planner, None)
    assert "error" in invalid
    unknown = await read_tool("prepare_line_simulation", {"line": "Line A", "machines": [{"machine": "Nope", "cycle_seconds": 5}]}, None, planner, None)
    assert "error" in unknown
    # Departments without simulator.use cannot use the tool (even if called directly).
    from app.api.sim_lines import prepare_scenario
    assert not tool_allowed(users["sales"], "prepare_line_simulation")
    denied = await read_tool("prepare_line_simulation", {"line": "Line A"}, None, users["sales"], None)
    assert denied == {"error": "Your department cannot see this information."}
    direct_denied = await prepare_scenario(db_session, users["sales"], {"line": "Line A", "jobs": [{"job": "Job 1", "quantity": 250}]})
    assert "error" in direct_denied
