"""Read-only PLC telemetry, job counter, and adapter diagnostics for Ping."""

import uuid
from collections import Counter
from datetime import UTC, datetime

from sqlalchemy import func, or_, select
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.monitoring import jobs_for
from app.agents.monitoring.energy import READING_HOLD
from app.agents.plc import telemetry
from app.agents.plc.modbus import PlcSettings, fault_code_from_note, fault_label
from app.api.machine_ops import local_start
from app.core.permissions import has
from app.messaging.describe import describe_message, lookup_names
from app.models import (
    AgentMessage,
    AuditLog,
    Machine,
    MachineEvent,
    MaintenanceEvent,
    Order,
)
from app.models.factory import MachineTelemetryHealth, PlcJobCounter
from app.orchestrator.outbox import OUTBOX, REJECTED


def _iso(stamp: datetime | None) -> str | None:
    return stamp.isoformat() if stamp is not None else None


async def _adapter_summary(
    session: AsyncSession, now: datetime, target_machine_id: uuid.UUID | None
) -> dict:
    last_seen = await session.scalar(
        select(func.max(AgentMessage.sent_at)).where(AgentMessage.from_agent == "plc")
    )
    events_today = (
        await session.scalar(
            select(func.count())
            .select_from(AgentMessage)
            .where(AgentMessage.from_agent == "plc", AgentMessage.sent_at >= local_start(now))
        )
        or 0
    )
    pending_outbox = (
        await session.scalar(
            select(func.count())
            .select_from(AuditLog)
            .where(AuditLog.entity == OUTBOX, AuditLog.agent == "plc")
        )
        or 0
    )
    rejected_outbox = (
        await session.scalar(
            select(func.count())
            .select_from(AuditLog)
            .where(AuditLog.entity == REJECTED, AuditLog.agent == "plc")
        )
        or 0
    )
    scan_limit = 50 if target_machine_id else 8
    raw_messages = list(
        await session.scalars(
            select(AgentMessage)
            .where(AgentMessage.from_agent == "plc")
            .order_by(AgentMessage.sent_at.desc(), AgentMessage.id.desc())
            .limit(scan_limit)
        )
    )
    if target_machine_id is not None:
        wanted = str(target_machine_id)
        raw_messages = [
            msg for msg in raw_messages if str((msg.payload or {}).get("machine_id")) == wanted
        ][:8]
    orders_map, machines_map = await lookup_names(session, raw_messages)
    recent_messages = []
    for msg in raw_messages:
        payload = msg.payload or {}
        machine_key = str(payload.get("machine_id")) if payload.get("machine_id") else None
        recent_messages.append(
            {
                "sent_at": _iso(msg.sent_at),
                "action": msg.action,
                "machine_code": machines_map.get(machine_key) if machine_key else None,
                "kind": payload.get("kind"),
                "value": payload.get("value"),
                "summary": describe_message(msg, orders_map, machines_map),
            }
        )
    return {
        "last_seen": _iso(last_seen),
        "events_today": int(events_today),
        "pending_outbox": int(pending_outbox),
        "rejected_outbox": int(rejected_outbox),
        "recent_messages": recent_messages,
    }


async def plc_status(
    session: AsyncSession,
    user,
    *,
    machine_code: str | None = None,
    machine_id: uuid.UUID | str | None = None,
    now: datetime | None = None,
) -> dict:
    """Collect persisted PLC telemetry health, job counters, faults, and adapter diagnostics.

    Strictly read-only against PostgreSQL; never opens Modbus connections.
    """
    now = now or datetime.now(UTC)
    stale_seconds = PlcSettings().heartbeat_seconds
    single_target = machine_id is not None or machine_code is not None

    if machine_id is not None:
        target = await session.get(Machine, uuid.UUID(str(machine_id)))
        if target is None:
            return {"error": "Machine not found. Use list_machines to see available machines."}
        machines = [target]
    elif machine_code is not None:
        code = str(machine_code).strip().upper()
        target = await session.scalar(select(Machine).where(func.upper(Machine.code) == code))
        if target is None:
            return {
                "error": f"No machine with code {code or '(none)'}. Use list_machines to see the codes."
            }
        machines = [target]
    else:
        machines = list(
            await session.scalars(
                select(Machine).where(Machine.data_source == "plc").order_by(Machine.code)
            )
        )

    source_rows = (
        await session.execute(select(Machine.data_source, func.count()).group_by(Machine.data_source))
    ).all()
    by_source = {source: int(count) for source, count in source_rows}
    total_machines = sum(by_source.values())
    total_plc_machines = by_source.get("plc", 0)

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
    jobs = await jobs_for(session, ids, now) if ids else {}
    slot_ids = [slot.id for slot, _ in jobs.values()]
    counters = (
        {
            row.slot_id: row
            for row in await session.scalars(
                select(PlcJobCounter).where(PlcJobCounter.slot_id.in_(slot_ids))
            )
        }
        if slot_ids
        else {}
    )
    order_ids = {slot.order_id for slot, _ in jobs.values()}
    order_numbers = (
        dict(
            (
                await session.execute(
                    select(Order.id, Order.order_number).where(Order.id.in_(order_ids))
                )
            ).all()
        )
        if order_ids
        else {}
    )

    open_breakdowns: dict[uuid.UUID, MaintenanceEvent] = {}
    if ids:
        breakdown_rows = await session.scalars(
            select(MaintenanceEvent)
            .where(
                MaintenanceEvent.machine_id.in_(ids),
                MaintenanceEvent.maintenance_type == "breakdown",
                or_(MaintenanceEvent.end_at.is_(None), MaintenanceEvent.end_at > now),
            )
            .order_by(MaintenanceEvent.start_at.desc())
        )
        for row in breakdown_rows:
            open_breakdowns.setdefault(row.machine_id, row)

    latest_events: dict[uuid.UUID, MachineEvent] = {}
    recent_events_single: list[dict] = []
    recent_maintenance_single: list[dict] = []
    if single_target and ids:
        target_id = ids[0]
        event_rows = list(
            await session.scalars(
                select(MachineEvent)
                .where(MachineEvent.machine_id == target_id, MachineEvent.event_type != "power")
                .order_by(MachineEvent.happened_at.desc(), MachineEvent.id.desc())
                .limit(10)
            )
        )
        if event_rows:
            latest_events[target_id] = event_rows[0]
        recent_events_single = [
            {
                "event_type": ev.event_type,
                "value": ev.value,
                "happened_at": _iso(ev.happened_at),
                "order_id": str(ev.order_id) if ev.order_id else None,
            }
            for ev in event_rows
        ]
        maint_rows = list(
            await session.scalars(
                select(MaintenanceEvent)
                .where(MaintenanceEvent.machine_id == target_id)
                .order_by(MaintenanceEvent.start_at.desc())
                .limit(5)
            )
        )
        recent_maintenance_single = [
            {
                "maintenance_type": row.maintenance_type,
                "start_at": _iso(row.start_at),
                "end_at": _iso(row.end_at),
                "note": row.note,
            }
            for row in maint_rows
        ]
    elif ids:
        rows = await session.scalars(
            select(MachineEvent)
            .where(MachineEvent.machine_id.in_(ids), MachineEvent.event_type != "power")
            .ext(distinct_on(MachineEvent.machine_id))
            .order_by(MachineEvent.machine_id, MachineEvent.happened_at.desc(), MachineEvent.id.desc())
        )
        latest_events = {row.machine_id: row for row in rows}

    latest_power: dict[uuid.UUID, MachineEvent] = {}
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
        latest_power = {row.machine_id: row for row in power_rows}

    state_counts: Counter[str] = Counter()
    machines_with_anomalies = 0
    problems: list[str] = []
    machine_entries: list[dict] = []

    for machine in machines:
        health = health_map.get(machine.id)
        info = telemetry(health, machine.data_source, now, stale_seconds)
        state = info["state"]
        if machine.data_source == "plc":
            state_counts[state] += 1

        slot_pair = jobs.get(machine.id)
        active_job = None
        counter = None
        if slot_pair is not None:
            slot, latest_count = slot_pair
            counter = counters.get(slot.id)
            order_number = order_numbers.get(slot.order_id)
            active_job = {
                "order_id": str(slot.order_id),
                "order_number": order_number,
                "slot_id": str(slot.id),
                "routing_step": slot.routing_step,
                "planned_quantity": float(slot.quantity),
                "slot_start_at": _iso(slot.start_at),
                "slot_end_at": _iso(slot.end_at),
                "latest_reported_count": int(latest_count) if latest_count is not None else 0,
                "plc_accumulated": counter.accumulated if counter else None,
                "last_raw": counter.last_raw if counter else None,
                "anomalies": counter.anomalies if counter else 0,
                "counter_updated_at": _iso(counter.updated_at) if counter else None,
            }
            if counter and counter.anomalies > 0:
                machines_with_anomalies += 1
                problems.append(
                    f"{machine.code}: {counter.anomalies} implausible PLC counter step(s) on job "
                    f"{order_number or slot.order_id}."
                )

        breakdown = open_breakdowns.get(machine.id)
        if breakdown is not None:
            problems.append(
                f"{machine.code}: active breakdown since {_iso(breakdown.start_at)} "
                f"({breakdown.note or 'breakdown'})."
            )

        if machine.data_source != "plc":
            problems.append(
                f"{machine.code} currently uses '{machine.data_source}' telemetry, not 'plc'."
            )
        elif state == "disconnected":
            detail = f"{machine.code}: PLC disconnected (not a breakdown; status '{machine.status}' is last known)."
            if health and health.last_error:
                detail += f" Last error: {health.last_error}."
            if health and health.consecutive_failures:
                detail += f" Consecutive failures: {health.consecutive_failures}."
            problems.append(detail)
        elif state == "stale":
            problems.append(
                f"{machine.code}: PLC telemetry is stale (heartbeat unchanged for more than "
                f"{stale_seconds:g}s; not a breakdown; status '{machine.status}' may be outdated)."
            )
        elif state == "none":
            problems.append(
                f"{machine.code}: configured for PLC telemetry, but no PLC readings have been recorded yet. "
                "Check that plc-adapter is running and mapped."
            )

        last_ev = latest_events.get(machine.id)
        power_ev = latest_power.get(machine.id)
        latest_power_kw = None
        if power_ev is not None:
            try:
                latest_power_kw = round(float(power_ev.value), 2)
            except ValueError:
                latest_power_kw = None
        bd_fault_code = fault_code_from_note(breakdown.note) if breakdown else None
        entry: dict = {
            "id": str(machine.id),
            "code": machine.code,
            "name": machine.name,
            "machine_type": machine.machine_type,
            "status": machine.status,
            "data_source": machine.data_source,
            "show_me_link": f"/?machine={machine.code}&guide=1",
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
                "updated_at": _iso(health.updated_at) if health else None,
            },
            "active_job": active_job,
            "open_breakdown": (
                {
                    "start_at": _iso(breakdown.start_at),
                    "end_at": _iso(breakdown.end_at),
                    "note": breakdown.note,
                    "fault_code": bd_fault_code,
                    "fault_label": fault_label(bd_fault_code),
                }
                if breakdown
                else None
            ),
            "last_event": (
                {
                    "event_type": last_ev.event_type,
                    "value": last_ev.value,
                    "happened_at": _iso(last_ev.happened_at),
                }
                if last_ev
                else None
            ),
        }
        if single_target:
            entry["recent_events"] = recent_events_single
            entry["recent_maintenance"] = recent_maintenance_single
        machine_entries.append(entry)

    result: dict = {
        "as_of": _iso(now),
        "summary": {
            "total_machines": total_machines,
            "total_plc_machines": total_plc_machines,
            "by_source": by_source,
            "live": state_counts["live"],
            "stale": state_counts["stale"],
            "disconnected": state_counts["disconnected"],
            "uninitialized": state_counts["none"],
            "machines_with_anomalies": machines_with_anomalies,
            "stale_threshold_seconds": stale_seconds,
        },
        "machines": machine_entries,
        "problems": problems,
    }

    if has(user, "settings.manage"):
        result["settings_link"] = "/settings?tab=plc"

    if has(user, "agent_map.view"):
        adapter = await _adapter_summary(session, now, ids[0] if single_target and ids else None)
        result["adapter"] = adapter
        if adapter["pending_outbox"] > 0:
            problems.append(
                f"PLC adapter has {adapter['pending_outbox']} unsent event(s) waiting in the outbox "
                "(check RabbitMQ or the plc-adapter publish loop)."
            )
        if adapter["rejected_outbox"] > 0:
            problems.append(
                f"PLC adapter has {adapter['rejected_outbox']} contract-rejected event(s) in the outbox."
            )
        if total_plc_machines > 0 and adapter["last_seen"] is None:
            problems.append("No PLC adapter messages have been published yet.")

    return result
