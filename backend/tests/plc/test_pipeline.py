import random
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import func, select

from app.agents import monitoring
from app.agents.plc import Adapter
from app.agents.plc.modbus import PlcSettings, Reading
from app.models import AuditLog, Machine, MachineEvent, MaintenanceEvent, Notification, ScheduleSlot
from app.models.factory import MachineTelemetryHealth, PlcJobCounter
from app.orchestrator import outbox
from app.schemas.contracts import MachineRaw
from app.schemas.envelope import Envelope
from app.simulator import runtime

from ..orchestrator.test_workflow import make_order


async def machine(session, code='PLC-TEST', source='plc'):
    row = Machine(code=code, name=code, machine_type='cnc_mill', data_source=source)
    session.add(row)
    await session.commit()
    return row


async def slot(session, item, now, quantity=100):
    order = await make_order(session, status='IN_PRODUCTION')
    row = ScheduleSlot(machine_id=item.id, order_id=order.id, status='locked', routing_step=1,
                       start_at=now - timedelta(seconds=1), end_at=now + timedelta(hours=1), quantity=quantity)
    session.add(row)
    await session.commit()
    return row


async def raw_messages(broker):
    await outbox.drain_events()
    return [Envelope.model_validate_json(item.body) for item in broker.published_to('event.machine.raw')]


async def test_status_fault_recovery_and_health_never_creates_down(db_session, fake_broker, users):
    item = await machine(db_session)
    adapter, now = Adapter(PlcSettings()), datetime.now(UTC)
    await adapter.persist(item.id, Reading(True, False, 65535, 100), at=now)
    assert await raw_messages(fake_broker) == []  # reconnect needs observed movement
    await adapter.persist(item.id, Reading(True, False, 0, 101), at=now + timedelta(seconds=1))
    await adapter.persist(item.id, Reading(True, True, 1, 101), at=now + timedelta(seconds=2))
    await adapter.persist(item.id, Reading(True, False, 2, 102), at=now + timedelta(seconds=3))
    messages = await raw_messages(fake_broker)
    assert [m.payload['value'] for m in messages] == ['running', 'down', 'running']
    for message in messages:
        await monitoring.handle(message)
        await monitoring.handle(message)
    await db_session.refresh(item)
    assert item.status == 'running'
    breakdowns = list(await db_session.scalars(select(MaintenanceEvent)))
    assert len(breakdowns) == 1 and breakdowns[0].end_at == now + timedelta(seconds=3)
    # Frozen heartbeat, socket loss and restart must not fabricate a machine fault.
    await adapter.persist(item.id, Reading(True, False, 2, 102), at=now + timedelta(seconds=10))
    await adapter.persist(item.id, None, error='ConnectionError', at=now + timedelta(seconds=11))
    await adapter.persist(item.id, None, error='ConnectionError', at=now + timedelta(seconds=12))
    await adapter.persist(item.id, Reading(True, False, 2, 0), at=now + timedelta(seconds=13))
    await adapter.persist(item.id, Reading(False, False, 3, 0), at=now + timedelta(seconds=14))
    all_messages = await raw_messages(fake_broker)
    assert [m.payload['value'] for m in all_messages] == ['running', 'down', 'running', 'idle']
    assert len(list(await db_session.scalars(select(MachineEvent)))) == 3
    health = await db_session.get(MachineTelemetryHealth, item.id)
    assert health.connected and health.consecutive_failures == 0 and health.last_error is None
    notices = list(await db_session.scalars(select(Notification).where(Notification.user_id == users['planner'].id)))
    assert len(notices) == 6  # stale, live, stale, disconnected, stale, live; repeated failures are silent


async def test_counts_jobs_reset_rollover_and_idempotent_delivery(db_session, fake_broker):
    item, now = await machine(db_session), datetime.now(UTC)
    job = await slot(db_session, item, now)
    adapter = Adapter(PlcSettings())
    for seconds, counter in enumerate([100, 101, 104, 104, 2, 4]):
        await adapter.persist(item.id, Reading(True, False, seconds, counter), at=now + timedelta(seconds=seconds))
    messages = await raw_messages(fake_broker)
    counts = [m for m in messages if m.payload['kind'] == 'count']
    assert [m.payload['value'] for m in counts] == ['3', '5', '7']
    assert all(m.message_id == uuid.uuid5(uuid.NAMESPACE_URL, f"{job.id}:{m.payload['value']}") for m in counts)
    for message in counts * 2:
        await monitoring.handle(message)
    assert await db_session.scalar(select(func.count()).select_from(MachineEvent)) == 3
    row = await db_session.get(PlcJobCounter, job.id)
    assert row.accumulated == 7 and row.last_raw == 4
    # A new slot gets its own zero baseline, preserving the old job's count.
    new_job = await slot(db_session, item, now + timedelta(seconds=10))
    await adapter.persist(item.id, Reading(True, False, 10, 2000), at=now + timedelta(seconds=10))
    await adapter.persist(item.id, Reading(True, False, 11, 2002), at=now + timedelta(seconds=11))
    await db_session.refresh(row)
    current = await db_session.get(PlcJobCounter, new_job.id)
    assert row.accumulated == 7 and current.accumulated == 2


async def test_no_job_no_count_and_periodic_refresh(db_session, fake_broker):
    item, now = await machine(db_session), datetime.now(UTC)
    adapter = Adapter(PlcSettings())
    for seconds in [0, 1, 2, 60, 61]:
        await adapter.persist(item.id, Reading(True, False, seconds, seconds), at=now + timedelta(seconds=seconds))
    messages = await raw_messages(fake_broker)
    assert [m.payload['kind'] for m in messages] == ['status', 'status']
    assert await db_session.scalar(select(func.count()).select_from(PlcJobCounter)) == 0


async def test_counter_publish_intent_rolls_back_together(db_session, monkeypatch):
    item, now = await machine(db_session), datetime.now(UTC)
    job = await slot(db_session, item, now)
    adapter = Adapter(PlcSettings())
    await adapter.persist(item.id, Reading(True, False, 0, 0), at=now)
    await adapter.persist(item.id, Reading(True, False, 1, 10), at=now + timedelta(seconds=1))
    import app.agents.plc as plc
    def broken(*args, **kwargs):
        raise RuntimeError('outbox unavailable')
    monkeypatch.setattr(plc, 'emit', broken)
    with pytest.raises(RuntimeError, match='outbox unavailable'):
        await adapter.persist(item.id, Reading(True, False, 2, 11), at=now + timedelta(seconds=2))
    row = await db_session.get(PlcJobCounter, job.id)
    assert (row.last_raw, row.accumulated) == (10, 0)


async def test_broker_ack_loss_republishes_same_id_without_duplicate_effect(db_session, fake_broker, monkeypatch):
    item, now = await machine(db_session), datetime.now(UTC)
    adapter = Adapter(PlcSettings())
    await adapter.persist(item.id, Reading(True, False, 0, 0), at=now)
    await adapter.persist(item.id, Reading(True, False, 1, 1), at=now + timedelta(seconds=1))
    original = fake_broker.publish
    lost = False
    async def publish(key, body, headers=None):
        nonlocal lost
        await original(key, body, headers)
        if key == 'event.machine.raw' and not lost:
            lost = True
            raise ConnectionError('ack lost after delivery')
    monkeypatch.setattr(fake_broker, 'publish', publish)
    with pytest.raises(ConnectionError):
        await outbox.drain_events()
    await outbox.drain_events()
    messages = [Envelope.model_validate_json(item.body) for item in fake_broker.published_to('event.machine.raw')]
    assert len(messages) == 2 and messages[0].message_id == messages[1].message_id
    for message in messages:
        await monitoring.handle(message)
    assert await db_session.scalar(select(func.count()).select_from(MachineEvent)) == 1
    assert await db_session.scalar(select(func.count()).select_from(AuditLog).where(AuditLog.entity == outbox.OUTBOX)) >= 1


async def test_sender_isolation_manual_allowed_and_power_accepted(db_session, fake_broker):
    plc, sim = await machine(db_session), await machine(db_session, 'SIM', 'simulator')
    now = datetime.now(UTC)
    for item, sender, accepted in [(plc, 'simulator', False), (sim, 'plc', False), (plc, 'api', True), (plc, 'plc', True), (sim, 'simulator', True)]:
        message = Envelope(type='event', from_agent=sender, action='event.machine.raw', payload=MachineRaw(machine_id=item.id, kind='power', value='3.25', at=now).model_dump(mode='json'))
        await monitoring.handle(message)
        assert (await db_session.get(MachineEvent, message.message_id) is not None) == accepted
    adapter = Adapter(PlcSettings())
    await adapter.persist(sim.id, Reading(True, False, 1, 100))
    assert await db_session.get(MachineTelemetryHealth, sim.id) is None


async def test_simulator_skips_plc_and_discards_old_final_count(db_session, monkeypatch):
    plc = await machine(db_session)
    sim = await machine(db_session, 'SIM', 'simulator')
    manual = await machine(db_session, 'MANUAL', 'manual')
    emitted = []
    async def publish(key, data, **kwargs):
        emitted.append(data)
    monkeypatch.setattr(runtime, 'publish_event', publish)
    simulator = runtime.MachineSimulation(random.Random(1))
    simulator.counted_slots[uuid.uuid4()] = (plc.id, 100, datetime.now(UTC) - timedelta(seconds=5))
    await simulator.tick()
    assert emitted and {row['machine_id'] for row in emitted} == {str(sim.id)}
    assert manual.id != sim.id


async def test_floor_exposes_live_stale_disconnected(client, auth_headers, db_session):
    item, now = await machine(db_session), datetime.now(UTC)
    adapter = Adapter(PlcSettings())
    await adapter.persist(item.id, Reading(True, False, 0, 0), at=now - timedelta(seconds=2))
    await adapter.persist(item.id, Reading(True, False, 1, 1), at=now - timedelta(seconds=1))
    response = await client.get('/api/floor', headers=auth_headers('planner'))
    assert response.status_code == 200, response.text
    row = next(row for row in response.json()['machines'] if row['id'] == str(item.id))
    assert row['telemetry']['source'] == 'plc' and row['telemetry']['state'] == 'live'
    await adapter.persist(item.id, None, error='test connection loss')
    response = await client.get('/api/floor', headers=auth_headers('planner'))
    row = next(row for row in response.json()['machines'] if row['id'] == str(item.id))
    assert row['telemetry']['state'] == 'disconnected' and row['status'] == 'idle'

async def test_implausible_counter_warning_and_rollover_persist(db_session, fake_broker, users):
    item, now = await machine(db_session), datetime.now(UTC)
    job = await slot(db_session, item, now)
    adapter = Adapter(PlcSettings(max_count_step=100))
    for seconds, counter in enumerate([0, 10, 10000, 10000, 10000, 10000, 10001]):
        await adapter.persist(item.id, Reading(True, False, seconds, counter), at=now + timedelta(seconds=seconds))
    row = await db_session.get(PlcJobCounter, job.id)
    assert (row.last_raw, row.accumulated, row.anomalies) == (10001, 1, 0)
    warnings = list(await db_session.scalars(select(Notification).where(Notification.user_id == users['planner'].id, Notification.title.contains('counter_rebased'))))
    assert len(warnings) == 1
    row.last_raw = 2**32 - 2
    await db_session.commit()
    await adapter.persist(item.id, Reading(True, False, 7, 3), at=now + timedelta(seconds=7))
    await db_session.refresh(row)
    assert row.accumulated == 6
    messages = await raw_messages(fake_broker)
    assert [m.payload['value'] for m in messages if m.payload['kind'] == 'count'] == ['1', '6']


async def test_older_concurrent_poll_cannot_reset_counter(db_session):
    item, now = await machine(db_session), datetime.now(UTC)
    job = await slot(db_session, item, now)
    adapter = Adapter(PlcSettings())
    for seconds, count in [(0, 0), (1, 100), (3, 105), (2, 101)]:
        await adapter.persist(item.id, Reading(True, False, seconds, count), at=now + timedelta(seconds=seconds))
    row = await db_session.get(PlcJobCounter, job.id)
    assert (row.last_raw, row.accumulated) == (105, 5)

async def test_overlapping_read_started_before_last_commit_is_discarded(db_session):
    item, now = await machine(db_session), datetime.now(UTC)
    job = await slot(db_session, item, now)
    adapter = Adapter(PlcSettings())
    for seconds, count in [(0, 0), (1, 100), (3, 105)]:
        await adapter.persist(item.id, Reading(True, False, seconds, count), at=now + timedelta(seconds=seconds))
    await adapter.persist(item.id, Reading(True, False, 2, 101), at=now + timedelta(seconds=4), poll_started_at=now + timedelta(seconds=2))
    row = await db_session.get(PlcJobCounter, job.id)
    assert (row.last_raw, row.accumulated) == (105, 5)
