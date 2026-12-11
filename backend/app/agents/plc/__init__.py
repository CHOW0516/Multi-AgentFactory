"""PLC poll persistence, using monitoring job selection and the shared transactional outbox."""

import logging
from datetime import UTC, datetime
from uuid import NAMESPACE_URL, uuid5

from sqlalchemy import select

from app.agents.monitoring import slot_for
from app.core.db import session_scope
from app.core.permissions import alert_users
from app.models import Machine
from app.models.factory import MachineTelemetryHealth, PlcJobCounter
from app.orchestrator.outbox import emit, notify_once
from app.schemas.contracts import MachineRaw

from .modbus import PlcSettings, Reading

logger = logging.getLogger(__name__)


def telemetry(health, source, now, stale_seconds=5):
    if source != "plc" or health is None or health.source != source:
        state = "none"
    elif not health.connected:
        state = "disconnected"
    elif (
        health.last_ok_at is None or (now - health.last_ok_at).total_seconds() > stale_seconds
        or health.heartbeat_changed_at is None
        or (now - health.heartbeat_changed_at).total_seconds() > stale_seconds
    ):
        state = "stale"
    else:
        state = "live"
    return {"source": source, "state": state, "last_ok_at": health.last_ok_at if health else None}


async def alert(session, machine, state, since, body, *, severity="warning"):
    # One card per machine, state and start time: repeated polls of the same condition add nothing.
    link = f"/?machine={machine.code}&guide=1" if state in ("stale", "disconnected") else f"/?machine={machine.code}"
    await notify_once(
        session,
        await alert_users(session, "floor.view"),
        "plc_telemetry",
        f"{machine.code}: telemetry {state}",
        body,
        link,
        dedupe_key=f"plc:{machine.id}:{state}:{since.isoformat()}",
        severity=severity,
        actionable=state != "live",
    )


def advance_counter(row, raw, max_step):
    """Mutate a locked slot baseline; return (changed, warning). Undercount beats overcount."""
    if type(raw) is not int or not 0 <= raw < 2**32:
        raise ValueError("PLC counter must be UDINT")
    if raw >= row.last_raw:
        delta = raw - row.last_raw
    elif row.last_raw >= 2**32 - max_step and raw + 2**32 - row.last_raw <= max_step:
        delta = raw + 2**32 - row.last_raw
    else:
        delta = raw if raw <= max_step else 0
    if delta > max_step:
        row.anomalies += 1
        if row.anomalies >= 3:
            row.last_raw, row.anomalies = raw, 0
            return False, True
        return False, False
    if row.accumulated + delta > 2147483647:
        raise ValueError("PLC accumulated count exceeds database integer range")
    row.last_raw, row.anomalies = raw, 0
    row.accumulated += delta
    return delta > 0, False


def stage(session, machine_id, kind, value, at, key, *, fault_code=None, reason=None):
    raw = MachineRaw(
        machine_id=machine_id, kind=kind, value=str(value), at=at, fault_code=fault_code, reason=reason
    )
    # Shared outbox integration request: persist this ID through publish/retry, not a fresh UUID.
    emit(session, "event.machine.raw", raw.model_dump(mode="json"), actor="plc", message_id=uuid5(NAMESPACE_URL, key))


class Adapter:
    def __init__(self, config: PlcSettings):
        self.config = config
        self.last_status = {}
        self.last_power = {}

    async def persist(self, machine_id, reading: Reading | None, *, error=None, at=None, poll_started_at=None):
        now = at or datetime.now(UTC)
        if now.tzinfo is None:
            raise ValueError("PLC readings require UTC-aware timestamps")
        now = now.astimezone(UTC)
        pending_status = None
        pending_power = None
        async with session_scope() as session:
            # Lock the machine before its health and counter, matching monitoring lock order.
            machine = await session.scalar(select(Machine).where(Machine.id == machine_id).with_for_update())
            if machine is None or machine.data_source != "plc":
                logger.warning("PLC mapping rejected: machine=%s is missing or not plc", machine_id)
                return
            health = await session.get(MachineTelemetryHealth, machine_id)
            if health is not None and (poll_started_at or now) <= health.updated_at:
                logger.warning("Skipped out-of-order PLC poll: machine=%s", machine_id)
                return
            if health is None:
                health = MachineTelemetryHealth(machine_id=machine_id, source="plc", connected=False, consecutive_failures=0)
                session.add(health)
            before = telemetry(health, "plc", health.updated_at or now, self.config.heartbeat_seconds)["state"]
            health.updated_at = now
            if reading is None:
                health.connected = False
                health.consecutive_failures += 1
                health.last_error = error or "PLC read failed"
            else:
                if not health.connected:
                    # A reconnect must observe heartbeat movement again; cached values prove no liveness.
                    health.heartbeat_value, health.heartbeat_changed_at = reading.heartbeat, None
                elif health.heartbeat_value != reading.heartbeat:
                    health.heartbeat_value, health.heartbeat_changed_at = reading.heartbeat, now
                health.connected, health.consecutive_failures = True, 0
                health.last_ok_at, health.last_error = now, None
            after = telemetry(health, "plc", now, self.config.heartbeat_seconds)["state"]
            if after != before:
                await alert(session, machine, after, now, health.last_error or "PLC heartbeat " + after,
                            severity="info" if after == "live" else "warning")
            if after != "live":
                return
            previous = self.last_status.get(machine_id)
            fault_code = reading.fault_code if reading.status == "down" and reading.fault_code > 0 else None
            if (
                previous is None
                or previous[0] != reading.status
                or previous[1] != fault_code
                or (now - previous[2]).total_seconds() >= self.config.refresh_seconds
            ):
                stage(
                    session,
                    machine_id,
                    "status",
                    reading.status,
                    now,
                    f"plc:{machine_id}:status:{reading.status}:{fault_code or 0}:{now.isoformat()}",
                    fault_code=fault_code,
                    reason=reading.fault_reason if fault_code else None,
                )
                pending_status = (reading.status, fault_code, now)
            if reading.power_kw is not None:
                prev_power = self.last_power.get(machine_id)
                if (
                    prev_power is None
                    or abs(reading.power_kw - prev_power[0]) >= 0.05
                    or (now - prev_power[1]).total_seconds() >= self.config.power_refresh_seconds
                ):
                    power_str = f"{reading.power_kw:.2f}"
                    stage(
                        session,
                        machine_id,
                        "power",
                        power_str,
                        now,
                        f"plc:{machine_id}:power:{power_str}:{now.isoformat()}",
                    )
                    pending_power = (reading.power_kw, now)
            slot = await slot_for(session, machine_id, now)
            if slot:
                row = await session.get(PlcJobCounter, slot.id)
                if row is None:
                    session.add(PlcJobCounter(slot_id=slot.id, machine_id=machine_id, last_raw=reading.counter, accumulated=0, anomalies=0, updated_at=now))
                else:
                    changed, warning = advance_counter(row, reading.counter, self.config.max_count_step)
                    row.updated_at = now
                    if warning:
                        await alert(session, machine, "counter_rebased", now, "Three implausible counter steps; baseline reset without adding parts.")
                    if changed:
                        stage(session, machine_id, "count", row.accumulated, now, f"{slot.id}:{row.accumulated}")
        # Only cache publication after its DB transaction commits.
        if pending_status:
            self.last_status[machine_id] = pending_status
        if pending_power:
            self.last_power[machine_id] = pending_power
