import math
import uuid
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func, or_, select
from sqlalchemy.dialects.postgresql import distinct_on

from app.agents.monitoring import ManualSource, jobs_for, slot_for
from app.agents.monitoring.performance import machine_performance_summary
from app.agents.plc import telemetry
from app.agents.plc.modbus import PlcSettings
from app.core.audit import write_audit
from app.core.config import settings
from app.core.db import get_session
from app.core.permissions import require
from app.floor import read_layout_with_machines
from app.models import Approval, Machine, MachineEvent, MaintenanceEvent, Order, ScheduleSlot
from app.models.factory import MachineTelemetryHealth
from app.models.orders import RELEASED_FOR_PRODUCTION
from app.orchestrator.read_models import schedule_rows
from app.schemas.api import (
    BreakdownIn,
    FloorMachine,
    FloorOut,
    JobRef,
    MachineOutputIn,
    MachineOverview,
    MachineStatusIn,
)
from app.schemas.contracts import MachineRaw

router = APIRouter(tags=["machines"])


def local_start(now, days_since_start=0):
    local = now.astimezone(ZoneInfo(settings.app_timezone))
    return (
        local.replace(hour=0, minute=0, second=0, microsecond=0) - timedelta(days=days_since_start)
    ).astimezone(UTC)


async def utilisations(session, machine_ids, start, end):
    """Percent of [start, end] each machine spent running, for all machines in two queries."""
    ids = list(dict.fromkeys(machine_ids))
    seconds = (end - start).total_seconds()
    if seconds <= 0 or not ids:
        return dict.fromkeys(ids, 0.0)
    filters = (MachineEvent.machine_id.in_(ids), MachineEvent.event_type == "status")
    rows = await session.execute(
        select(MachineEvent.machine_id, MachineEvent.value)
        .where(*filters, MachineEvent.happened_at < start)
        .ext(distinct_on(MachineEvent.machine_id))
        .order_by(MachineEvent.machine_id, MachineEvent.happened_at.desc(), MachineEvent.id.desc())
    )
    status = {machine_id: value for machine_id, value in rows}
    events = await session.scalars(
        select(MachineEvent)
        .where(*filters, MachineEvent.happened_at >= start, MachineEvent.happened_at <= end)
        .order_by(MachineEvent.happened_at, MachineEvent.id)
    )
    cursor, running = dict.fromkeys(ids, start), dict.fromkeys(ids, 0.0)
    for event in events:
        machine_id = event.machine_id
        if status.get(machine_id) == "running":
            running[machine_id] += (event.happened_at - cursor[machine_id]).total_seconds()
        cursor[machine_id], status[machine_id] = event.happened_at, event.value
    for machine_id in ids:
        if status.get(machine_id) == "running":
            running[machine_id] += (end - cursor[machine_id]).total_seconds()
    return {machine_id: round(100 * running[machine_id] / seconds, 2) for machine_id in ids}


async def utilisation(session, machine_id, start, end):
    return (await utilisations(session, [machine_id], start, end))[machine_id]


async def find_machine(session, machine_id):
    machine = await session.get(Machine, machine_id)
    if machine is None:
        raise HTTPException(404, "Machine not found")
    return machine


async def submit(session, user, machine_id, kind, value, now, *, details=None):
    await ManualSource(session).submit(MachineRaw(machine_id=machine_id, kind=kind, value=str(value), at=now))
    await write_audit(session, user, f"submit_machine_{kind}", "machine", machine_id,
                      after={"value": value, **(details or {})})
    await session.commit()
    return {"status": "accepted"}


@router.post("/machines/{machine_id}/status", status_code=202)
async def status(
    machine_id: uuid.UUID, body: MachineStatusIn, session=Depends(get_session), user=Depends(require("machines.report"))
):
    await find_machine(session, machine_id)
    return await submit(session, user, machine_id, "status", body.status, datetime.now(UTC))


@router.post("/machines/{machine_id}/output", status_code=202)
async def output(
    machine_id: uuid.UUID, body: MachineOutputIn, session=Depends(get_session), user=Depends(require("machines.report"))
):
    machine = await find_machine(session, machine_id)
    if machine.data_source == "plc":
        raise HTTPException(409, "The PLC counts this machine.")
    now = datetime.now(UTC)
    slot = await slot_for(session, machine_id, now)
    if slot is None or (body.order_id and slot.order_id != body.order_id):
        raise HTTPException(409, "That order is not the machine's current job")
    accepted = body.count - body.rejected_count
    if accepted < 0 or accepted > slot.quantity:
        raise HTTPException(422, f"Accepted output must be between zero and {slot.quantity} for this slot")
    return await submit(session, user, machine_id, "count", accepted, now, details={
        "order_id": str(slot.order_id), "slot_id": str(slot.id),
        "gross_count": body.count, "rejected_count": body.rejected_count,
    })


@router.post("/machines/{machine_id}/breakdown", status_code=202)
async def breakdown(
    machine_id: uuid.UUID, body: BreakdownIn, session=Depends(get_session), user=Depends(require("machines.report"))
):
    await find_machine(session, machine_id)
    hours = body.expected_hours
    if hours is not None and (not math.isfinite(hours) or not 0 < hours < 100000):
        raise HTTPException(422, "Expected hours must be positive and less than 100,000")
    # One report at a time: a second click or a second person adds to the open breakdown, not a new one.
    await session.scalar(select(Machine.id).where(Machine.id == machine_id).with_for_update(key_share=True))
    now = datetime.now(UTC)
    event = await session.scalar(
        select(MaintenanceEvent)
        .where(
            MaintenanceEvent.machine_id == machine_id,
            MaintenanceEvent.maintenance_type == "breakdown",
            MaintenanceEvent.start_at <= now,
            or_(MaintenanceEvent.end_at.is_(None), MaintenanceEvent.end_at > now),
        )
        .order_by(MaintenanceEvent.start_at.desc())
        .limit(1)
    )
    if event is None:
        event = MaintenanceEvent(machine_id=machine_id, maintenance_type="breakdown", start_at=now)
        session.add(event)
    event.note = body.note or event.note
    if hours is not None:
        event.end_at = now + timedelta(hours=hours)
    await session.flush()
    await write_audit(
        session,
        user,
        "log_breakdown",
        "machine",
        machine_id,
        after={"maintenance_event_id": str(event.id), "note": body.note},
    )
    return await submit(session, user, machine_id, "status", "down", now)


@router.get("/machines/{machine_id}/overview", response_model=MachineOverview)
async def overview(machine_id: uuid.UUID, session=Depends(get_session), user=Depends(require("floor.view"))):
    machine = await find_machine(session, machine_id)
    now = datetime.now(UTC)
    slots = await schedule_rows(
        session,
        ScheduleSlot.machine_id == machine_id,
        ScheduleSlot.status == "locked",
        ScheduleSlot.end_at > now,
        Order.status.in_(RELEASED_FOR_PRODUCTION),
        limit=11,
    )
    current = next((JobRef.model_validate(slot) for slot in slots if slot.start_at <= now), None)
    future = [JobRef.model_validate(slot) for slot in slots if slot.start_at > now]
    events = list(
        await session.scalars(
            select(MachineEvent)
            # Power readings come every few minutes and would push status and count events out.
            .where(MachineEvent.machine_id == machine_id, MachineEvent.event_type != "power")
            .order_by(MachineEvent.happened_at.desc())
            .limit(25)
        )
    )
    maintenance = list(
        await session.scalars(
            select(MaintenanceEvent)
            .where(MaintenanceEvent.machine_id == machine_id)
            .order_by(MaintenanceEvent.start_at.desc())
            .limit(25)
        )
    )
    health = await session.get(MachineTelemetryHealth, machine.id)
    stale_seconds = PlcSettings().heartbeat_seconds
    return MachineOverview(
        machine=machine,
        telemetry=telemetry(health, machine.data_source, now, stale_seconds),
        performance=await machine_performance_summary(session, machine.id),
        current_job=current,
        next_jobs=future,
        utilisation_today=await utilisation(session, machine.id, local_start(now), now),
        recent_events=events,
        maintenance_history=maintenance,
    )


@router.get("/floor", response_model=FloorOut)
async def floor(session=Depends(get_session), user=Depends(require("floor.view"))):
    now = datetime.now(UTC)
    layout, every_machine = await read_layout_with_machines(session)
    # The shared layout lock only protects the layout read; release it instead of holding it
    # (blocking admin saves) for the rest of the request.
    await session.commit()
    placed = {item.id: item for item in layout.machines}
    machines = [machine for machine in every_machine if machine.id in placed]
    ids = [machine.id for machine in machines]
    jobs = await jobs_for(session, ids, now)
    shown = {
        machine.id: jobs[machine.id]
        for machine in machines
        if machine.id in jobs and (jobs[machine.id][0].end_at > now or machine.status == "running")
    }
    order_numbers = {}
    if shown:
        wanted = {slot.order_id for slot, _ in shown.values()}
        order_numbers = dict((await session.execute(select(Order.id, Order.order_number).where(Order.id.in_(wanted)))).all())
    busy = await utilisations(session, ids, local_start(now), now)
    health = {row.machine_id: row for row in await session.scalars(select(MachineTelemetryHealth).where(MachineTelemetryHealth.machine_id.in_(ids)))}
    stale_seconds = PlcSettings().heartbeat_seconds
    rows = []
    for machine in machines:
        placement = placed[machine.id]
        slot, count = shown.get(machine.id, (None, None))
        order_number = order_numbers.get(slot.order_id) if slot else None
        rows.append(
            FloorMachine(
                id=machine.id,
                code=machine.code,
                name=machine.name,
                machine_type=machine.machine_type,
                status=machine.status,
                floor_x=layout.origin_x + placement.x * 10,
                floor_y=layout.origin_y + placement.y * 10,
                rotation=placement.rotation,
                current_order_number=order_number,
                part_count=int(count or 0),
                utilisation_today=busy[machine.id],
                telemetry=telemetry(health.get(machine.id), machine.data_source, now, stale_seconds),
            )
        )
    return FloorOut(
        machines=rows,
        layout=layout.model_dump(mode="json"),
        orders_in_production=await session.scalar(
            select(func.count()).select_from(Order).where(Order.status == "IN_PRODUCTION")
        ),
        pending_approvals=await session.scalar(
            select(func.count()).select_from(Approval).where(Approval.status == "waiting")
        ),
    )
