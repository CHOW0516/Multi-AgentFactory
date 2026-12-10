"""PLC telemetry visibility in Ping chat tools, MachineOverview, and Attention."""

import json
import uuid
from datetime import UTC, datetime, timedelta

from app.agents.plc import Adapter
from app.agents.plc.modbus import PlcSettings, Reading
from app.api import chat
from app.api.chat import read_tool
from app.models import (
    AgentMessage,
    AuditLog,
    Machine,
    MachineEvent,
    MaintenanceEvent,
    ScheduleSlot,
)
from app.models.factory import MachineTelemetryHealth, PlcJobCounter
from app.orchestrator.attention import attention_items, briefing_text
from app.orchestrator.outbox import OUTBOX, REJECTED
from app.schemas.api import ChatRequest

from ..orchestrator.test_workflow import make_order


async def _add_machine(session, code: str, *, source: str = "plc", status: str = "idle") -> Machine:
    row = Machine(code=code, name=f"Machine {code}", machine_type="cnc_mill", data_source=source, status=status)
    session.add(row)
    await session.flush()
    return row


async def test_get_plc_status_returns_complete_admin_snapshot(db_session, users):
    now = datetime.now(UTC)
    live = await _add_machine(db_session, "PLC-LIVE", source="plc", status="running")
    stale = await _add_machine(db_session, "PLC-STALE", source="plc", status="running")
    disc = await _add_machine(db_session, "PLC-DISC", source="plc", status="idle")
    await _add_machine(db_session, "PLC-UNINIT", source="plc", status="idle")
    await _add_machine(db_session, "SIM-01", source="simulator", status="idle")

    order = await make_order(db_session, status="IN_PRODUCTION")
    slot = ScheduleSlot(
        machine_id=live.id,
        order_id=order.id,
        status="locked",
        routing_step=1,
        start_at=now - timedelta(minutes=10),
        end_at=now + timedelta(hours=1),
        quantity=50,
    )
    db_session.add(slot)
    await db_session.flush()

    db_session.add_all(
        [
            MachineTelemetryHealth(
                machine_id=live.id,
                source="plc",
                connected=True,
                last_ok_at=now - timedelta(seconds=1),
                heartbeat_value=42,
                heartbeat_changed_at=now - timedelta(seconds=1),
                consecutive_failures=0,
                updated_at=now - timedelta(seconds=1),
            ),
            MachineTelemetryHealth(
                machine_id=stale.id,
                source="plc",
                connected=True,
                last_ok_at=now - timedelta(seconds=1),
                heartbeat_value=99,
                heartbeat_changed_at=now - timedelta(seconds=30),
                consecutive_failures=0,
                updated_at=now - timedelta(seconds=1),
            ),
            MachineTelemetryHealth(
                machine_id=disc.id,
                source="plc",
                connected=False,
                last_ok_at=now - timedelta(minutes=2),
                last_error="ConnectionError",
                heartbeat_value=12,
                heartbeat_changed_at=now - timedelta(minutes=2),
                consecutive_failures=4,
                updated_at=now - timedelta(seconds=1),
            ),
            PlcJobCounter(
                slot_id=slot.id,
                machine_id=live.id,
                last_raw=1025,
                accumulated=25,
                anomalies=1,
                updated_at=now - timedelta(seconds=1),
            ),
            MachineEvent(
                machine_id=live.id,
                event_type="count",
                value="25",
                order_id=order.id,
                happened_at=now - timedelta(seconds=1),
            ),
            AgentMessage(
                message_id=uuid.uuid4(),
                message_type="event",
                from_agent="plc",
                action="event.machine.raw",
                payload={"machine_id": str(live.id), "kind": "count", "value": "25"},
                sent_at=now - timedelta(seconds=1),
            ),
            AuditLog(
                agent="plc",
                entity=OUTBOX,
                action="event.machine.raw",
                after={"machine_id": str(live.id), "kind": "status", "value": "running"},
                created_at=now,
            ),
            AuditLog(
                agent="plc",
                entity=REJECTED,
                action="event.machine.raw",
                after={"machine_id": str(live.id), "kind": "status", "value": "bad"},
                created_at=now,
            ),
        ]
    )
    await db_session.commit()

    data = await read_tool("get_plc_status", {}, None, users["admin"], None)
    summary = data["summary"]
    assert summary["total_machines"] == 5
    assert summary["total_plc_machines"] == 4
    assert summary["by_source"] == {"plc": 4, "simulator": 1}
    assert (summary["live"], summary["stale"], summary["disconnected"], summary["uninitialized"]) == (1, 1, 1, 1)
    assert summary["machines_with_anomalies"] == 1

    by_code = {row["code"]: row for row in data["machines"]}
    assert set(by_code) == {"PLC-LIVE", "PLC-STALE", "PLC-DISC", "PLC-UNINIT"}
    assert by_code["PLC-LIVE"]["telemetry"]["state"] == "live"
    assert by_code["PLC-LIVE"]["telemetry"]["heartbeat_value"] == 42
    assert by_code["PLC-LIVE"]["active_job"]["plc_accumulated"] == 25
    assert by_code["PLC-LIVE"]["active_job"]["last_raw"] == 1025
    assert by_code["PLC-LIVE"]["active_job"]["anomalies"] == 1
    assert by_code["PLC-LIVE"]["last_event"]["value"] == "25"
    assert by_code["PLC-STALE"]["telemetry"]["state"] == "stale"
    assert by_code["PLC-DISC"]["telemetry"]["state"] == "disconnected"
    assert by_code["PLC-DISC"]["telemetry"]["last_error"] == "ConnectionError"
    assert by_code["PLC-DISC"]["telemetry"]["consecutive_failures"] == 4
    assert by_code["PLC-UNINIT"]["telemetry"]["state"] == "none"

    adapter = data["adapter"]
    assert adapter["last_seen"] is not None
    assert adapter["events_today"] == 1
    assert adapter["pending_outbox"] == 1
    assert adapter["rejected_outbox"] == 1
    assert adapter["recent_messages"][0]["machine_code"] == "PLC-LIVE"
    assert adapter["recent_messages"][0]["summary"] == "PLC-LIVE count is 25"

    problems = "\n".join(data["problems"])
    assert "PLC-DISC: PLC disconnected (not a breakdown" in problems
    assert "ConnectionError" in problems
    assert "PLC-STALE: PLC telemetry is stale" in problems
    assert "PLC-UNINIT: configured for PLC telemetry" in problems
    assert "implausible PLC counter step" in problems
    assert "1 unsent event(s) waiting in the outbox" in problems
    assert "1 contract-rejected event(s)" in problems

    # Store has floor.view (so per-machine PLC data is allowed) but no agent_map.view (no adapter section).
    store_data = await read_tool("get_plc_status", {}, None, users["store"], None)
    assert "adapter" not in store_data
    assert len(store_data["machines"]) == 4

    # Removing floor.view denies get_plc_status.
    users["store"].capabilities = frozenset({"materials.view", "assistant.use"})
    denied = await read_tool("get_plc_status", {}, None, users["store"], None)
    assert denied == {"error": "Your department cannot see this information."}


async def test_get_plc_status_single_machine_and_non_plc_lookup(db_session, users):
    now = datetime.now(UTC)
    plc = await _add_machine(db_session, "LASER-01", source="plc", status="down")
    sim = await _add_machine(db_session, "SIM-02", source="simulator", status="idle")
    db_session.add_all(
        [
            MachineTelemetryHealth(
                machine_id=plc.id,
                source="plc",
                connected=True,
                last_ok_at=now,
                heartbeat_value=7,
                heartbeat_changed_at=now,
                consecutive_failures=0,
                updated_at=now,
            ),
            MachineEvent(machine_id=plc.id, event_type="status", value="down", happened_at=now),
            MaintenanceEvent(
                machine_id=plc.id,
                maintenance_type="breakdown",
                start_at=now - timedelta(minutes=2),
                note="Machine reported down",
            ),
        ]
    )
    await db_session.commit()

    single = await read_tool("get_plc_status", {"machine_code": "laser-01"}, None, users["admin"], None)
    assert len(single["machines"]) == 1
    entry = single["machines"][0]
    assert entry["code"] == "LASER-01"
    assert entry["telemetry"]["state"] == "live"
    assert entry["open_breakdown"]["note"] == "Machine reported down"
    assert entry["recent_events"][0]["value"] == "down"
    assert entry["recent_maintenance"][0]["maintenance_type"] == "breakdown"

    non_plc = await read_tool("get_plc_status", {"machine_id": str(sim.id)}, None, users["admin"], None)
    assert non_plc["machines"][0]["data_source"] == "simulator"
    assert non_plc["machines"][0]["telemetry"]["state"] == "none"
    assert any("uses 'simulator' telemetry, not 'plc'" in p for p in non_plc["problems"])

    missing = await read_tool("get_plc_status", {"machine_code": "NOPE-99"}, None, users["admin"], None)
    assert "error" in missing


async def test_list_machines_and_overview_expose_plc_telemetry(client, auth_headers, db_session, users):
    now = datetime.now(UTC)
    plc = await _add_machine(db_session, "LATHE-01", source="plc", status="running")
    await _add_machine(db_session, "MILL-01", source="simulator", status="idle")
    await db_session.commit()

    adapter = Adapter(PlcSettings())
    await adapter.persist(plc.id, Reading(True, False, 1, 10), at=now - timedelta(seconds=2))
    await adapter.persist(plc.id, Reading(True, False, 2, 11), at=now - timedelta(seconds=1))

    listed = await read_tool("list_machines", {}, None, users["admin"], None)
    by_code = {row["code"]: row for row in listed}
    assert by_code["LATHE-01"]["data_source"] == "plc"
    assert by_code["LATHE-01"]["telemetry"]["state"] == "live"
    assert by_code["MILL-01"]["data_source"] == "simulator"
    assert by_code["MILL-01"]["telemetry"]["state"] == "none"

    response = await client.get(f"/api/machines/{plc.id}/overview", headers=auth_headers("admin"))
    assert response.status_code == 200, response.text
    assert response.json()["telemetry"]["source"] == "plc"
    assert response.json()["telemetry"]["state"] == "live"

    ping_overview = await read_tool("get_machine_overview", {"machine_code": "LATHE-01"}, None, users["admin"], None)
    assert ping_overview.telemetry.source == "plc"
    assert ping_overview.telemetry.state == "live"


async def test_attention_and_briefing_flag_stale_and_disconnected_plc_feeds(client, auth_headers, db_session, users):
    now = datetime.now(UTC)
    live = await _add_machine(db_session, "PLC-OK", source="plc", status="running")
    stale = await _add_machine(db_session, "PLC-STALE", source="plc", status="running")
    disc = await _add_machine(db_session, "PLC-DISC", source="plc", status="idle")
    await _add_machine(db_session, "SIM-OK", source="simulator", status="idle")
    db_session.add_all(
        [
            MachineTelemetryHealth(
                machine_id=live.id,
                source="plc",
                connected=True,
                last_ok_at=now - timedelta(seconds=1),
                heartbeat_value=10,
                heartbeat_changed_at=now - timedelta(seconds=1),
                consecutive_failures=0,
                updated_at=now - timedelta(seconds=1),
            ),
            MachineTelemetryHealth(
                machine_id=stale.id,
                source="plc",
                connected=True,
                last_ok_at=now - timedelta(seconds=1),
                heartbeat_value=20,
                heartbeat_changed_at=now - timedelta(seconds=30),
                consecutive_failures=0,
                updated_at=now - timedelta(seconds=1),
            ),
            MachineTelemetryHealth(
                machine_id=disc.id,
                source="plc",
                connected=False,
                last_ok_at=now - timedelta(minutes=1),
                last_error="TimeoutError",
                heartbeat_value=5,
                heartbeat_changed_at=now - timedelta(minutes=1),
                consecutive_failures=3,
                updated_at=now - timedelta(seconds=1),
            ),
        ]
    )
    await db_session.commit()

    response = await client.get("/api/attention", headers=auth_headers("admin"))
    assert response.status_code == 200, response.text
    items = response.json()
    plc_items = {row["title"]: row for row in items if row["kind"] == "plc_telemetry"}
    assert set(plc_items) == {"PLC-DISC: telemetry disconnected", "PLC-STALE: telemetry stale"}
    assert plc_items["PLC-DISC: telemetry disconnected"]["severity"] == "high"
    assert plc_items["PLC-DISC: telemetry disconnected"]["agent"] == "plc"
    assert "TimeoutError" in plc_items["PLC-DISC: telemetry disconnected"]["detail"]
    assert "not a breakdown" in plc_items["PLC-DISC: telemetry disconnected"]["detail"]
    assert plc_items["PLC-DISC: telemetry disconnected"]["message_template"] == {
        "key": "{machine}: telemetry {state}",
        "values": {"machine": "PLC-DISC", "state": "disconnected"},
    }
    assert plc_items["PLC-STALE: telemetry stale"]["severity"] == "medium"
    assert plc_items["PLC-STALE: telemetry stale"]["agent"] == "plc"
    assert "not a breakdown" in plc_items["PLC-STALE: telemetry stale"]["detail"]
    assert not any(row["kind"] == "machine_down" for row in items)

    summary_text = briefing_text(await attention_items(db_session, now))
    assert "2 machine(s) with PLC telemetry issues" in summary_text

    ping_attention = await read_tool("list_attention", {}, None, users["admin"], None)
    assert any(row["title"] == "PLC-DISC: telemetry disconnected" for row in ping_attention)


async def test_ping_respond_loop_executes_get_plc_status_for_admin(db_session, fake_ai, users):
    now = datetime.now(UTC)
    plc = await _add_machine(db_session, "LATHE-01", source="plc", status="running")
    db_session.add(
        MachineTelemetryHealth(
            machine_id=plc.id,
            source="plc",
            connected=True,
            last_ok_at=now,
            heartbeat_value=123,
            heartbeat_changed_at=now,
            consecutive_failures=0,
            updated_at=now,
        )
    )
    await db_session.commit()

    fake_ai.add_response(
        tool_uses=[{"id": "plc1", "name": "get_plc_status", "input": {}}],
        stop_reason="tool_use",
    )
    fake_ai.add_response(text="LATHE-01 PLC is live (heartbeat 123).", stop_reason="end_turn")

    body = ChatRequest(message="Give me the full PLC status")
    frames = [frame async for frame in chat.respond(body, users["admin"], None, [], False, None)]
    assert any(kind == "tool" and data == "get_plc_status" for kind, data in frames)
    tool_result_msg = next(
        msg["content"]
        for msg in fake_ai.requests[1]["messages"]
        if msg.get("role") == "tool" and msg.get("tool_call_id") == "plc1"
    )
    parsed = json.loads(tool_result_msg)
    assert parsed["summary"]["live"] == 1
    assert parsed["machines"][0]["code"] == "LATHE-01"
    assert parsed["machines"][0]["telemetry"]["heartbeat_value"] == 123
