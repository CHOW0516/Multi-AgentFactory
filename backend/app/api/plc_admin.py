"""Admin-only PLC control panel API: view status/mappings, run read-only Modbus probe, toggle machine sources."""

import asyncio
import uuid
from collections import Counter
from datetime import UTC, datetime
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from pymodbus.client import AsyncModbusTcpClient
from pymodbus.exceptions import ModbusException
from sqlalchemy import or_, select
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.monitoring.energy import READING_HOLD
from app.agents.plc import telemetry
from app.agents.plc.modbus import (
    CHANNEL_COUNT,
    ModbusReader,
    PlcSettings,
    fault_code_from_note,
    fault_label,
    load_mapping,
)
from app.api.plc_status import _adapter_summary, _iso
from app.core.audit import write_audit
from app.core.db import get_session
from app.core.permissions import require
from app.models import Machine, MachineEvent, MaintenanceEvent, User
from app.models.factory import MachineTelemetryHealth

router = APIRouter(tags=["plc admin"])


class MachineSourcePatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    data_source: Literal["plc", "simulator", "manual"]


class BulkSourcePatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    data_source: Literal["plc", "simulator", "manual"]
    machine_ids: list[uuid.UUID] | None = Field(default=None, max_length=10_000)


def _try_load_mapping(config: PlcSettings) -> tuple[dict[uuid.UUID, int], bool, str | None]:
    try:
        rows = load_mapping(config.mapping_file)
    except (OSError, ValueError) as error:
        return {}, False, str(error)
    return {row.machine_id: row.channel for row in rows}, True, None


async def _run_probe(
    config: PlcSettings, channels: list[tuple[int, str | None]]
) -> dict:
    """Active read-only FC03 probe against the configured OpenPLC Modbus endpoint."""
    checked_at = datetime.now(UTC)
    timeout = min(float(config.timeout_seconds), 3.0)
    client = AsyncModbusTcpClient(config.host, port=config.port, timeout=timeout, retries=0, reconnect_delay=0)
    results: list[dict] = []
    try:
        if not await client.connect():
            return {
                "ok": False,
                "host": config.host,
                "port": config.port,
                "unit_id": config.unit_id,
                "checked_at": _iso(checked_at),
                "error": f"Cannot reach OpenPLC at {config.host}:{config.port}.",
                "channels": [],
            }
        reader = ModbusReader(client, config.unit_id)
        first_pass: dict[int, object] = {}
        first_errors: dict[int, str] = {}
        for channel, _ in channels:
            try:
                first_pass[channel] = await reader.read(channel)
            except (OSError, TimeoutError, ModbusException, ValueError) as error:
                first_errors[channel] = str(error) or type(error).__name__

        if first_pass:
            await asyncio.sleep(1.1)

        any_failed = False
        for channel, machine_code in channels:
            initial = first_pass.get(channel)
            if initial is None:
                any_failed = True
                results.append(
                    {
                        "channel": channel,
                        "machine_code": machine_code,
                        "ok": False,
                        "protocol_version": None,
                        "status": None,
                        "fault_code": None,
                        "fault_label": None,
                        "heartbeat": None,
                        "heartbeat_advanced": False,
                        "counter": None,
                        "power_kw": None,
                        "error": first_errors.get(channel, "Read failed"),
                    }
                )
                continue
            try:
                second = await reader.read(channel)
            except (OSError, TimeoutError, ModbusException, ValueError) as error:
                any_failed = True
                results.append(
                    {
                        "channel": channel,
                        "machine_code": machine_code,
                        "ok": False,
                        "protocol_version": initial.protocol_version,
                        "status": initial.status,
                        "fault_code": initial.fault_code,
                        "fault_label": fault_label(initial.fault_code),
                        "heartbeat": initial.heartbeat,
                        "heartbeat_advanced": False,
                        "counter": initial.counter,
                        "power_kw": initial.power_kw,
                        "error": str(error) or type(error).__name__,
                    }
                )
                continue
            advanced = second.heartbeat != initial.heartbeat
            if not advanced:
                any_failed = True
            results.append(
                {
                    "channel": channel,
                    "machine_code": machine_code,
                    "ok": advanced,
                    "protocol_version": second.protocol_version,
                    "status": second.status,
                    "fault_code": second.fault_code,
                    "fault_label": fault_label(second.fault_code),
                    "heartbeat": second.heartbeat,
                    "heartbeat_advanced": advanced,
                    "counter": second.counter,
                    "power_kw": second.power_kw,
                    "error": None if advanced else "Heartbeat did not advance in 1.1 s",
                }
            )
        return {
            "ok": bool(results) and not any_failed,
            "host": config.host,
            "port": config.port,
            "unit_id": config.unit_id,
            "checked_at": _iso(datetime.now(UTC)),
            "error": None if (results and not any_failed) else "One or more PLC channels failed verification.",
            "channels": results,
        }
    except (OSError, TimeoutError, ModbusException) as error:
        return {
            "ok": False,
            "host": config.host,
            "port": config.port,
            "unit_id": config.unit_id,
            "checked_at": _iso(checked_at),
            "error": str(error) or type(error).__name__,
            "channels": [],
        }
    finally:
        client.close()


@router.get("/admin/plc")
async def get_admin_plc(
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("settings.manage")),
):
    """Complete PLC control panel snapshot for Admins (read-only against PostgreSQL + mapping file)."""
    now = datetime.now(UTC)
    config = PlcSettings()
    channel_by_machine, mapping_loaded, mapping_error = _try_load_mapping(config)

    machines = list(await session.scalars(select(Machine).order_by(Machine.code)))
    ids = [machine.id for machine in machines]
    health_map = (
        {
            row.machine_id: row
            for row in await session.scalars(
                select(MachineTelemetryHealth).where(MachineTelemetryHealth.machine_id.in_(ids))
            )
        }
        if ids
        else {}
    )
    power_map: dict[uuid.UUID, MachineEvent] = {}
    if ids:
        power_rows = await session.scalars(
            select(MachineEvent)
            .where(
                MachineEvent.machine_id.in_(ids),
                MachineEvent.event_type == "power",
                MachineEvent.happened_at >= now - READING_HOLD,
            )
            .ext(distinct_on(MachineEvent.machine_id))
            .order_by(MachineEvent.machine_id, MachineEvent.happened_at.desc(), MachineEvent.id.desc())
        )
        power_map = {row.machine_id: row for row in power_rows}

    open_breakdowns: dict[uuid.UUID, MaintenanceEvent] = {}
    if ids:
        for row in await session.scalars(
            select(MaintenanceEvent)
            .where(
                MaintenanceEvent.machine_id.in_(ids),
                MaintenanceEvent.maintenance_type == "breakdown",
                or_(MaintenanceEvent.end_at.is_(None), MaintenanceEvent.end_at > now),
            )
            .order_by(MaintenanceEvent.start_at.desc())
        ):
            open_breakdowns.setdefault(row.machine_id, row)

    by_source: Counter[str] = Counter()
    plc_states: Counter[str] = Counter()
    machine_rows: list[dict] = []
    for machine in machines:
        by_source[machine.data_source] += 1
        health = health_map.get(machine.id)
        info = telemetry(health, machine.data_source, now, config.heartbeat_seconds)
        state = info["state"]
        if machine.data_source == "plc":
            plc_states[state] += 1
        power_ev = power_map.get(machine.id)
        latest_power_kw = None
        if power_ev is not None:
            try:
                latest_power_kw = round(float(power_ev.value), 2)
            except ValueError:
                latest_power_kw = None
        breakdown = open_breakdowns.get(machine.id)
        bd_code = fault_code_from_note(breakdown.note) if breakdown else None
        machine_rows.append(
            {
                "id": str(machine.id),
                "code": machine.code,
                "name": machine.name,
                "machine_type": machine.machine_type,
                "status": machine.status,
                "data_source": machine.data_source,
                "channel": channel_by_machine.get(machine.id),
                "latest_power_kw": latest_power_kw,
                "power_at": _iso(power_ev.happened_at) if power_ev else None,
                "telemetry": {
                    "source": info["source"],
                    "state": state,
                    "connected": health.connected if health else False,
                    "last_ok_at": _iso(health.last_ok_at) if health else None,
                    "heartbeat_value": health.heartbeat_value if health else None,
                    "heartbeat_changed_at": _iso(health.heartbeat_changed_at) if health else None,
                    "consecutive_failures": health.consecutive_failures if health else 0,
                    "last_error": health.last_error if health else None,
                },
                "open_breakdown": (
                    {
                        "start_at": _iso(breakdown.start_at),
                        "note": breakdown.note,
                        "fault_code": bd_code,
                        "fault_label": fault_label(bd_code),
                    }
                    if breakdown
                    else None
                ),
            }
        )

    adapter = await _adapter_summary(session, now, None)
    return {
        "as_of": _iso(now),
        "config": {
            "host": config.host,
            "port": config.port,
            "unit_id": config.unit_id,
            "mapping_file": str(config.mapping_file),
            "poll_seconds": config.poll_seconds,
            "heartbeat_seconds": config.heartbeat_seconds,
            "power_refresh_seconds": config.power_refresh_seconds,
            "mapping_loaded": mapping_loaded,
            "mapping_error": mapping_error,
        },
        "summary": {
            "total_machines": len(machines),
            "plc_machines": by_source["plc"],
            "simulator_machines": by_source["simulator"],
            "manual_machines": by_source["manual"],
            "live": plc_states["live"],
            "stale": plc_states["stale"],
            "disconnected": plc_states["disconnected"],
            "uninitialized": plc_states["none"],
        },
        "machines": machine_rows,
        "adapter": adapter,
    }


@router.post("/admin/plc/probe")
async def probe_admin_plc(
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("settings.manage")),
):
    """Run an active, strictly read-only FC03 Modbus probe against the configured OpenPLC endpoint."""
    config = PlcSettings()
    channel_by_machine, mapping_loaded, _ = _try_load_mapping(config)
    machines = list(await session.scalars(select(Machine).order_by(Machine.code)))
    code_by_id = {machine.id: machine.code for machine in machines}
    if mapping_loaded and channel_by_machine:
        channels = sorted(
            ((channel, code_by_id.get(machine_id)) for machine_id, channel in channel_by_machine.items()),
            key=lambda item: item[0],
        )
    else:
        channels = [(channel, None) for channel in range(CHANNEL_COUNT)]
    return await _run_probe(config, channels)


@router.patch("/admin/plc/machines/{machine_id}/source")
async def update_machine_source(
    machine_id: uuid.UUID,
    body: MachineSourcePatch,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("settings.manage")),
):
    """Switch one machine's telemetry data_source between plc, simulator, and manual."""
    machine = await session.scalar(select(Machine).where(Machine.id == machine_id).with_for_update())
    if machine is None:
        raise HTTPException(404, "Machine not found")
    before = {"data_source": machine.data_source}
    machine.data_source = body.data_source
    await write_audit(
        session, user, "update_data_source", "machine", machine.id, before, {"data_source": body.data_source}
    )
    await session.commit()
    return {"id": str(machine.id), "code": machine.code, "data_source": machine.data_source}


@router.post("/admin/plc/bulk-source")
async def bulk_update_machine_source(
    body: BulkSourcePatch,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("settings.manage")),
):
    """Switch multiple (or mapped/all) machines between plc, simulator, and manual in one transaction."""
    config = PlcSettings()
    channel_by_machine, mapping_loaded, _ = _try_load_mapping(config)
    query = select(Machine).order_by(Machine.id).with_for_update()
    if body.machine_ids is not None:
        if not body.machine_ids:
            return {"updated": 0, "data_source": body.data_source, "machine_codes": []}
        query = query.where(Machine.id.in_(body.machine_ids))
    elif body.data_source == "plc" and mapping_loaded and channel_by_machine:
        query = query.where(Machine.id.in_(list(channel_by_machine)))
    machines = list(await session.scalars(query))
    updated_codes: list[str] = []
    for machine in machines:
        if machine.data_source == body.data_source:
            continue
        before = {"data_source": machine.data_source}
        machine.data_source = body.data_source
        await write_audit(
            session, user, "update_data_source", "machine", machine.id, before, {"data_source": body.data_source}
        )
        updated_codes.append(machine.code)
    await session.commit()
    return {"updated": len(updated_codes), "data_source": body.data_source, "machine_codes": sorted(updated_codes)}
