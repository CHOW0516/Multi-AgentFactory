"""Tests for PLC v2 power/fault-code protocol, Ping Guide PLC integration, and Admin PLC control API."""

import asyncio
import json
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from uuid import uuid4

import pytest
from sqlalchemy import select

from app.agents.maintenance import scan as maintenance_scan
from app.agents.monitoring import apply_reading
from app.agents.monitoring.energy import daily_energy
from app.agents.plc import Adapter
from app.agents.plc.modbus import (
    SIGNATURE_V1,
    SIGNATURE_V2,
    PlcSettings,
    decode,
    fault_code_from_note,
    fault_label,
    fault_reason,
    fault_repair_hours,
)
from app.api.plc_status import plc_status
from app.models import AuditLog, Machine, MachineEvent, MaintenanceEvent
from app.models.factory import MachineTelemetryHealth
from app.orchestrator.outbox import OUTBOX
from app.schemas.contracts import MachineRaw

from .fake_modbus import serving


def test_modbus_v2_decodes_power_and_structured_fault_codes():
    # v2 healthy running at 15.00 kW (1500 cW)
    reading = decode([1, 0, 42, SIGNATURE_V2, 0, 12, 1500, 0], 0)
    assert reading.protocol_version == 2
    assert reading.status == "running"
    assert reading.fault is False
    assert reading.fault_code == 0
    assert reading.fault_reason is None
    assert reading.power_kw == 15.0
    assert reading.counter == 12

    # v2 structured fault code #2 (Motor overload), 0.00 kW
    faulted = decode([0, 2, 43, SIGNATURE_V2, 0, 12, 0, 3], 3)
    assert faulted.status == "down"
    assert faulted.fault is True
    assert faulted.fault_code == 2
    assert faulted.fault_reason == "PLC fault #2: Motor overload"
    assert faulted.power_kw == 0.0

    # v2 small power 0.10 kW (PACK-01 idle) and unknown alarm code 42
    small = decode([0, 42, 7, SIGNATURE_V2, 0, 0, 10, 7], 7)
    assert small.fault is True
    assert small.fault_code == 42
    assert small.fault_reason == "PLC fault #42: Alarm code 42"
    assert small.power_kw == 0.1

    # v1 remains strictly backward-compatible (power_kw=None, fault in 0..1, reserved=0)
    v1 = decode([1, 0, 10, SIGNATURE_V1, 0, 5, 0, 0], 0)
    assert v1.protocol_version == 1
    assert v1.power_kw is None
    assert v1.fault_code == 0
    with pytest.raises(ValueError):
        decode([0, 2, 10, SIGNATURE_V1, 0, 5, 0, 0], 0)
    with pytest.raises(ValueError):
        decode([0, 100, 10, SIGNATURE_V2, 0, 5, 0, 0], 0)

    # Fault catalog helpers
    assert fault_label(2) == "Motor overload"
    assert fault_reason(5) == "PLC fault #5: Spindle or hydraulic overtemperature"
    assert fault_repair_hours(2) == 2.0
    assert fault_code_from_note("PLC fault #5: Spindle or hydraulic overtemperature") == 5
    assert fault_code_from_note("Machine reported down") is None


async def test_plc_adapter_emits_power_and_structured_fault_through_monitoring_and_maintenance(db_session):
    now = datetime(2026, 12, 11, 2, 0, 0, tzinfo=UTC)
    machine = Machine(
        code="PLC-V2-01",
        name="PLC v2 Lathe",
        machine_type="cnc_lathe",
        status="idle",
        data_source="plc",
        running_kw=Decimal("15.00"),
        idle_kw=Decimal("2.00"),
    )
    db_session.add(machine)
    await db_session.commit()

    adapter = Adapter(PlcSettings(heartbeat_seconds=5, poll_seconds=1, power_refresh_seconds=60))

    # Poll 1: reconnect (no heartbeat movement yet -> not live)
    await adapter.persist(machine.id, decode([1, 0, 1, SIGNATURE_V2, 0, 1, 1500, 0], 0), at=now)
    # Poll 2: heartbeat moves -> live, emits status=running + power=15.00
    await adapter.persist(machine.id, decode([1, 0, 2, SIGNATURE_V2, 0, 1, 1500, 0], 0), at=now + timedelta(seconds=1))
    # Poll 3: unchanged power 15.00 within 60s -> no extra power outbox row
    await adapter.persist(machine.id, decode([1, 0, 3, SIGNATURE_V2, 0, 1, 1500, 0], 0), at=now + timedelta(seconds=2))
    # Poll 4: power spike to 22.50 kW -> emits new power reading immediately
    await adapter.persist(machine.id, decode([1, 0, 4, SIGNATURE_V2, 0, 1, 2250, 0], 0), at=now + timedelta(seconds=3))
    # Poll 5: fault #2 (Motor overload) -> emits status=down with structured reason + power=0.00
    await adapter.persist(machine.id, decode([0, 2, 5, SIGNATURE_V2, 0, 1, 0, 0], 0), at=now + timedelta(seconds=4))
    # Poll 6: fault changes to #5 (Overtemperature) while down -> emits updated reason
    await adapter.persist(machine.id, decode([0, 5, 6, SIGNATURE_V2, 0, 1, 0, 0], 0), at=now + timedelta(seconds=5))

    rows = list(
        await db_session.scalars(
            select(AuditLog)
            .where(AuditLog.entity == OUTBOX, AuditLog.agent == "plc", AuditLog.action == "event.machine.raw")
            .order_by(AuditLog.created_at, AuditLog.id)
        )
    )
    power_vals = [row.after["value"] for row in rows if row.after["kind"] == "power"]
    assert power_vals == ["15.00", "22.50", "0.00"]

    status_rows = [row.after for row in rows if row.after["kind"] == "status"]
    assert status_rows[0]["value"] == "running"
    assert status_rows[1]["value"] == "down"
    assert status_rows[1]["fault_code"] == 2
    assert status_rows[1]["reason"] == "PLC fault #2: Motor overload"
    assert status_rows[2]["fault_code"] == 5
    assert status_rows[2]["reason"] == "PLC fault #5: Spindle or hydraulic overtemperature"

    # Replay through monitoring.apply_reading
    for row in rows:
        raw = MachineRaw.model_validate(row.after)
        await apply_reading(db_session, raw, uuid4(), sender="plc")
    await db_session.commit()

    # Open breakdown should carry the structured fault reason (#5)
    breakdown = await db_session.scalar(
        select(MaintenanceEvent)
        .where(MaintenanceEvent.machine_id == machine.id, MaintenanceEvent.maintenance_type == "breakdown")
        .order_by(MaintenanceEvent.start_at.desc())
    )
    assert breakdown is not None
    assert breakdown.note == "PLC fault #5: Spindle or hydraulic overtemperature"

    # Energy ledger sees the PLC power readings
    energy = await daily_energy(db_session, now - timedelta(hours=1), now + timedelta(hours=1))
    assert any(day.kwh > 0 for day in energy.values())

    # Maintenance scan estimates repair time using fault #5's catalog duration (3.0 h, not generic 1.5 h)
    await maintenance_scan(now=now + timedelta(minutes=30))
    maint_log = await db_session.scalar(
        select(AuditLog)
        .where(AuditLog.agent == "maintenance", AuditLog.action == "machine_unavailable")
        .order_by(AuditLog.created_at.desc())
    )
    assert maint_log is not None
    assert maint_log.after["reason"] == "PLC fault #5: Spindle or hydraulic overtemperature"
    expected_to = (breakdown.start_at + timedelta(hours=3)).isoformat()
    assert maint_log.after["to"] == expected_to


async def test_plc_guide_and_status_include_power_fault_and_show_me_links(client, auth_headers, db_session, users):
    now = datetime.now(UTC)
    machine = Machine(
        code="PLC-GUIDE-1",
        name="PLC Guide Lathe",
        machine_type="cnc_lathe",
        status="down",
        data_source="plc",
        running_kw=Decimal("15.00"),
        idle_kw=Decimal("2.00"),
    )
    db_session.add(machine)
    await db_session.flush()
    db_session.add(
        MachineTelemetryHealth(
            machine_id=machine.id,
            source="plc",
            connected=False,
            last_ok_at=now - timedelta(minutes=2),
            last_error="ConnectionRefusedError",
            heartbeat_value=19,
            heartbeat_changed_at=now - timedelta(minutes=2),
            consecutive_failures=4,
            updated_at=now,
        )
    )
    db_session.add(
        MachineEvent(
            machine_id=machine.id,
            event_type="power",
            value="14.80",
            happened_at=now - timedelta(seconds=15),
        )
    )
    db_session.add(
        MaintenanceEvent(
            machine_id=machine.id,
            maintenance_type="breakdown",
            start_at=now - timedelta(minutes=10),
            note="PLC fault #3: Tool or workpiece jam",
        )
    )
    await db_session.commit()

    # Ping's plc_status exposes power, structured fault fields, show_me_link, and admin settings_link
    snapshot = await plc_status(db_session, users["admin"], machine_code="PLC-GUIDE-1", now=now)
    entry = snapshot["machines"][0]
    assert entry["latest_power_kw"] == 14.8
    assert entry["show_me_link"] == "/?machine=PLC-GUIDE-1&guide=1"
    assert entry["open_breakdown"]["fault_code"] == 3
    assert entry["open_breakdown"]["fault_label"] == "Tool or workpiece jam"
    assert snapshot["settings_link"] == "/settings?tab=plc"

    # /api/guide/problems includes PLC disconnected guide with step 1 (floor machine) + step 2 (admin probe)
    problems = (await client.get("/api/guide/problems", headers=auth_headers("admin"))).json()
    plc_problem = next(item for item in problems if item["order_number"] == "PLC-GUIDE-1")
    assert plc_problem["code"] == "plc_disconnected"
    assert plc_problem["link"] == "/?machine=PLC-GUIDE-1&guide=1"
    assert [step["target"] for step in plc_problem["steps"]] == ["machine:PLC-GUIDE-1", "plc-probe"]

    # /api/machines/{code}/guide returns the same guide
    direct = (await client.get("/api/machines/PLC-GUIDE-1/guide", headers=auth_headers("admin"))).json()
    assert direct["code"] == "plc_disconnected"
    assert "not a machine breakdown" in direct["fix"]


async def test_admin_plc_control_panel_api_probe_and_source_switching(
    client, auth_headers, db_session, monkeypatch, tmp_path
):
    machine = Machine(
        code="PLC-CTRL-1",
        name="Controlled Lathe",
        machine_type="cnc_lathe",
        status="idle",
        data_source="simulator",
        running_kw=Decimal("15.00"),
        idle_kw=Decimal("2.00"),
    )
    db_session.add(machine)
    await db_session.commit()

    mapping_file = tmp_path / "machines.json"
    mapping_file.write_text(json.dumps([{"machine_id": str(machine.id), "channel": 0}]), encoding="utf-8")

    # Non-admins are denied
    assert (await client.get("/api/admin/plc", headers=auth_headers("planner"))).status_code == 403
    assert (await client.post("/api/admin/plc/probe", headers=auth_headers("planner"))).status_code == 403
    assert (
        await client.patch(
            f"/api/admin/plc/machines/{machine.id}/source",
            headers=auth_headers("planner"),
            json={"data_source": "plc"},
        )
    ).status_code == 403

    # Start a local fake Modbus server serving v2 blocks (19784) with advancing heartbeat!
    async with serving() as (fake, port):
        fake.blocks[0] = [1, 0, 10, SIGNATURE_V2, 0, 7, 1500, 0]
        monkeypatch.setenv("PLC_HOST", "127.0.0.1")
        monkeypatch.setenv("PLC_PORT", str(port))
        monkeypatch.setenv("PLC_MAPPING_FILE", str(mapping_file))

        # GET /api/admin/plc returns config, channel mapping, and machine row
        res = await client.get("/api/admin/plc", headers=auth_headers("admin"))
        assert res.status_code == 200
        body = res.json()
        assert body["config"]["port"] == port
        assert body["config"]["mapping_loaded"] is True
        row = next(m for m in body["machines"] if m["code"] == "PLC-CTRL-1")
        assert row["channel"] == 0
        assert row["data_source"] == "simulator"

        # Advance heartbeat mid-probe so heartbeat_advanced=True
        async def tick_heartbeat():
            await asyncio.sleep(0.4)
            fake.blocks[0][2] = 11

        ticker = asyncio.create_task(tick_heartbeat())
        probe_res = await client.post("/api/admin/plc/probe", headers=auth_headers("admin"))
        await ticker
        assert probe_res.status_code == 200
        probe_body = probe_res.json()
        assert probe_body["ok"] is True
        ch0 = probe_body["channels"][0]
        assert ch0["channel"] == 0
        assert ch0["machine_code"] == "PLC-CTRL-1"
        assert ch0["protocol_version"] == 2
        assert ch0["power_kw"] == 15.0
        assert ch0["heartbeat_advanced"] is True
        assert ch0["counter"] == 7

    # Single-machine source toggle
    patch_res = await client.patch(
        f"/api/admin/plc/machines/{machine.id}/source",
        headers=auth_headers("admin"),
        json={"data_source": "plc"},
    )
    assert patch_res.status_code == 200
    assert patch_res.json()["data_source"] == "plc"

    # Bulk toggle back to simulator
    bulk_res = await client.post(
        "/api/admin/plc/bulk-source",
        headers=auth_headers("admin"),
        json={"data_source": "simulator"},
    )
    assert bulk_res.status_code == 200
    assert "PLC-CTRL-1" in bulk_res.json()["machine_codes"]
