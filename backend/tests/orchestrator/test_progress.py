"""Contract fixtures and bounded-query progress projection."""
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from sqlalchemy import event

from app.core.db import get_engine
from app.models import WorkflowRun
from app.orchestrator.progress import order_progress, summarize
from app.schemas.api import OrderProgress, StageSummary

from .test_workflow import make_order

FIXTURES = Path(__file__).parent / 'fixtures' / 'order_progress'


@pytest.mark.parametrize('path', sorted(FIXTURES.glob('*.json')), ids=lambda path: path.stem)
def test_fixture_shape(path):
    data = json.loads(path.read_text())
    output = OrderProgress.model_validate(data['progress']).model_dump(mode='json')
    assert output.keys() == data['progress'].keys()
    for actual, expected in zip(output['stages'], data['progress']['stages'], strict=True):
        assert actual.keys() == expected.keys()
    assert StageSummary.model_validate(data['stage']).model_dump().keys() == data['stage'].keys()


async def test_projection_queries_are_bounded(db_session):
    orders = []
    counts = []
    for total in (1, 25):
        for _ in range(total-len(orders)):
            order = await make_order(db_session, status='RECHECKING')
            run = WorkflowRun(order_id=order.id, state='RECHECKING', attempts={
                'task': {'agent':'planning','action':'lock_plan','attempt':1}},
                next_timeout_at=datetime.now(UTC)+timedelta(minutes=2))
            db_session.add(run)
            orders.append(order)
        await db_session.commit()
        seen = []
        def record(*args, seen=seen): seen.append(args[2])
        event.listen(get_engine().sync_engine, 'before_cursor_execute', record)
        try:
            result = await order_progress(db_session, orders)
        finally:
            event.remove(get_engine().sync_engine, 'before_cursor_execute', record)
        counts.append(len(seen))
        assert len(result) == total
        for progress in result.values():
            assert progress.current_stage == 'schedule'
            assert progress.task.action == 'lock_plan'
            assert progress.stages[3].state == 'not_required'
            assert summarize(progress).state == 'active'
    assert counts[0] == counts[1] and max(counts) <= 20, counts

@pytest.mark.parametrize('role,decide,cancel', [('admin',True,True),('manager',True,True),('planner',False,False),('sales',False,True),('store',False,False)])
async def test_actions_use_current_grants(db_session, users, role, decide, cancel):
    from datetime import date

    from app.models import Approval, PlanOption
    order = await make_order(db_session, status='WAITING_APPROVAL')
    option = PlanOption(order_id=order.id, option_type='delay', finish_date=date(2027,1,6), is_recommended=True)
    row = Approval(order_id=order.id, approver_id=users['manager'].id)
    db_session.add_all([option,row])
    await db_session.flush()
    db_session.add(WorkflowRun(order_id=order.id, state=order.status,
        attempts={'task':None,'approval_id':str(row.id),'option_ids':[str(option.id)]}))
    await db_session.commit()
    output = (await order_progress(db_session, [order], users[role]))[order.id]
    codes = {action.code for action in output.actions}
    assert ('approve_plan' in codes) == decide
    assert ('replan' in codes) == decide
    assert ('cancel' in codes) == cancel
    assert 'retry' not in codes
    row.escalated_at = datetime.now(UTC)
    users['manager'].backup_approver_id = users['planner'].id
    await db_session.commit()
    if role == 'planner':
        output = (await order_progress(db_session, [order], users[role]))[order.id]
        assert 'approve_plan' in {action.code for action in output.actions}

async def test_order_api_progress_list_stage_and_timeline(client, auth_headers, db_session):
    from app.models import AuditLog
    order = await make_order(db_session, status='NEEDS_FIELD_CHECK')
    db_session.add(AuditLog(agent='orchestrator', action='state_changed', entity='order', entity_id=str(order.id),
                           before={'state':'RECEIVED'}, after={'state':'NEEDS_FIELD_CHECK'}))
    await db_session.commit()
    detail = await client.get(f'/api/orders/{order.id}', headers=auth_headers('sales'))
    assert detail.status_code == 200, detail.text
    assert detail.json()['progress']['current_stage']=='po_review'
    assert 'review_fields' in {action['code'] for action in detail.json()['progress']['actions']}
    page = await client.get('/api/orders', headers=auth_headers('sales'))
    assert page.status_code==200, page.text
    assert page.json()['items'][0]['stage']['state']=='waiting'
    entries = await client.get(f'/api/orders/{order.id}/timeline', headers=auth_headers('sales'))
    assert entries.status_code==200 and entries.json()[0]['stage']=='po_review'

