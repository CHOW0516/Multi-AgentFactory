"""Prepare/check only disposable maf-plc business data; executed inside its API container."""
import asyncio
import json
import sys
import uuid
sys.path.insert(0, "/app")
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx
from sqlalchemy import func, select

from app.core.db import session_scope
from app.core.security import create_access_token, hash_password
from app.messaging import get_broker, publish_event
from app.models import Machine, MachineEvent, MaintenanceEvent, Notification, Order, ScheduleSlot, SourceDocument, User
from app.models.factory import MachineTelemetryHealth, PlcJobCounter


async def prepare():
    async with session_scope() as session:
        user = User(name='PLC test', email='plc-proof@example.invalid', password_hash=hash_password(uuid.uuid4().hex), role='planner')
        session.add(user)
        for index, item in enumerate(json.loads(Path('/plc/machines.json').read_text(encoding='utf-8-sig'))):
            machine = Machine(id=uuid.UUID(item['machine_id']), code=f'PLC-{index+1}', name=f'Isolated test machine {index+1}', machine_type='cnc_mill', data_source='plc')
            document = SourceDocument(file_path='plc-test.pdf', file_name='plc-test.pdf', mime_type='application/pdf')
            session.add_all([machine, document])
            await session.flush()
            order = Order(order_number=f'PLC-SO-{index+1}', source_document_id=document.id, status='IN_PRODUCTION', due_date=datetime.now(UTC).date())
            session.add(order)
            await session.flush()
            session.add(ScheduleSlot(machine_id=machine.id, order_id=order.id, routing_step=1, quantity=100000,
                                     start_at=datetime.now(UTC)-timedelta(minutes=5), end_at=datetime.now(UTC)+timedelta(hours=1), status='locked'))
    print('Prepared two plc machines, active jobs and a floor user in factory_plc')


async def snapshot():
    async with session_scope() as session:
        user = await session.scalar(select(User).where(User.email=='plc-proof@example.invalid'))
        token = create_access_token(user.id, user.role)
        summary = {'machines': [], 'notices': []}
        for machine in await session.scalars(select(Machine).order_by(Machine.code)):
            health = await session.get(MachineTelemetryHealth, machine.id)
            row = await session.scalar(select(PlcJobCounter).where(PlcJobCounter.machine_id==machine.id))
            latest = await session.scalar(select(MachineEvent).where(MachineEvent.machine_id==machine.id).order_by(MachineEvent.happened_at.desc()).limit(1))
            summary['machines'].append(dict(code=machine.code,status=machine.status,connected=health.connected if health else None,
                heartbeat=health.heartbeat_value if health else None,last_error=health.last_error if health else None,
                accumulated=row.accumulated if row else None,last_raw=row.last_raw if row else None,latest_kind=latest.event_type if latest else None))
        summary['events'] = await session.scalar(select(func.count()).select_from(MachineEvent))
        summary['breakdowns'] = [dict(start=row.start_at.isoformat(), end=row.end_at.isoformat() if row.end_at else None) for row in await session.scalars(select(MaintenanceEvent).where(MaintenanceEvent.maintenance_type=='breakdown'))]
        summary['notices'] = [row.title for row in await session.scalars(select(Notification).where(Notification.user_id==user.id).order_by(Notification.created_at))]
    async with httpx.AsyncClient(base_url='http://localhost:8000') as client:
        result = await client.get('/api/floor',headers={'Authorization':f'Bearer {token}'})
        result.raise_for_status()
        summary['floor'] = result.json()['machines']
    print(json.dumps(summary,default=str,indent=2))
    return summary


async def power():
    machine_id=uuid.UUID(json.loads(Path('/plc/machines.json').read_text(encoding='utf-8-sig'))[0]['machine_id'])
    envelope = await publish_event('event.machine.raw',dict(machine_id=str(machine_id), kind='power', value='3.25',at=datetime.now(UTC).isoformat()),from_agent='api')
    for _ in range(30):
        async with session_scope() as session:
            event = await session.get(MachineEvent,envelope.message_id)
            if event is not None:
                assert event.event_type=='power' and event.value=='3.25'
                print('Power reading accepted through validated event.machine.raw and persisted: 3.25 kW')
                await get_broker().close()
                return
        await asyncio.sleep(0.2)
    raise AssertionError('power was not persisted')


async def main():
    command=sys.argv[1]
    if command=='prepare':
        await prepare()
    elif command=='power':
        await power()
    else:
        data=await snapshot()
        if command=='live':
            assert len(data['machines'])==2 and all(row['connected'] and row['accumulated'] is not None for row in data['machines'])
            assert all(row['telemetry']['state']=='live' for row in data['floor'])
        elif command=='fault':
            assert data['machines'][0]['status']=='down' and data['breakdowns']
        elif command=='recovered':
            assert data['machines'][0]['status']!='down' and data['breakdowns'] and all(row['end'] is not None for row in data['breakdowns'])
        elif command=='disconnected':
            assert all(not row['connected'] and row['status']!='down' for row in data['machines'])
            assert all(row['telemetry']['state']=='disconnected' for row in data['floor'])
        elif command=='counter':
            assert all(row['accumulated']>0 for row in data['machines'])
        else:
            raise ValueError(command)


asyncio.run(main())
