from app.models import WorkflowRun
from app.orchestrator.progress import order_progress


async def test_restored_stock_notifies_once_and_requires_replan(db_session, catalog, make_order, make_stock, client, auth_headers, users):
    from datetime import date
    from sqlalchemy import select
    from app.agents.material.service import check_and_hold
    from app.models import Approval, BomLine, Notification, PlanOption
    from app.orchestrator import workflow
    from app.orchestrator.attention import attention_items
    order = await make_order(quantity=2, status='WAITING_APPROVAL')
    db_session.add(BomLine(part_id=catalog.part.id, material_id=catalog.material.id, quantity_per_part=1, scrap_rate=0))
    await db_session.commit()
    await make_stock(1)
    await check_and_hold(db_session, order.id)
    option = PlanOption(order_id=order.id, option_type='delay', finish_date=date(2027,1,6), is_recommended=True)
    row = Approval(order_id=order.id, approver_id=users['manager'].id)
    db_session.add_all([option,row])
    await db_session.flush()
    db_session.add(WorkflowRun(order_id=order.id, state=order.status,
        attempts={'task':None,'approval_id':str(row.id),'option_ids':[str(option.id)]}))
    await db_session.commit()
    for quantity in ('2','3'):
        response = await client.post('/api/cycle-counts', headers=auth_headers('manager'),
            json={'material_id':str(catalog.material.id),'counted_quantity':quantity})
        assert response.status_code == 201, response.text
    await db_session.refresh(order)
    assert order.status == 'WAITING_APPROVAL'
    output = (await order_progress(db_session,[order],users['manager']))[order.id]
    assert 'stock_restored_plan_outdated' in {block.code for block in output.blockers}
    assert 'approve_plan' not in {action.code for action in output.actions}
    assert 'replan' in {action.code for action in output.actions}
    notices = list(await db_session.scalars(select(Notification).where(Notification.kind=='stock_restored_plan_outdated')))
    assert {row.user_id for row in notices}=={users['admin'].id,users['manager'].id}
    assert len(notices)==2 and all(row.link==f'/orders/{order.id}?stage=schedule' for row in notices)
    for role in ('admin','manager'):
        response = await client.post(f'/api/approvals/{row.id}/decision', headers=auth_headers(role), json={'decision':'approve'})
        assert response.status_code==409, response.text
    response = await client.post(f'/api/approvals/{row.id}/decision', headers=auth_headers('manager'),
        json={'decision':'reject','reject_reason':'replan','comment':'Use restored stock'})
    assert response.status_code==200, response.text
    run = await workflow.find_run(db_session,order.id)
    await db_session.refresh(run)
    assert run.attempts['task']['action']=='release_holds'
    assert any(item['kind']=='stock_restored_plan_outdated' for item in await attention_items(db_session))

async def test_orphan_fails_retry_continues_real_handlers(db_session, catalog, make_order, make_stock, capacity,
                                                        planning_clock, client, auth_headers, fake_broker):
    from datetime import UTC, datetime, timedelta
    from sqlalchemy import select, update
    from app.agents.material import service as material
    from app.agents.material.__main__ import handle as material_handler
    from app.agents.planning import service as planning
    from app.agents.planning.__main__ import handle as planning_handler
    from app.models import BomLine, WorkflowRun
    from app.orchestrator import workflow
    from app.schemas.envelope import Envelope
    await capacity(cycle_seconds=1800)
    order = await make_order(quantity=2, status='RECHECKING', due_date=planning_clock.date()+timedelta(days=2))
    db_session.add(BomLine(part_id=catalog.part.id, material_id=catalog.material.id, quantity_per_part=1, scrap_rate=0))
    await db_session.commit()
    await make_stock(2)
    checked = await material.check_and_hold(db_session,order.id)
    planned = await planning.plan_order(db_session,order.id,checked.material_ready_date)
    run = WorkflowRun(order_id=order.id,state='RECHECKING',attempts={'task':None,'selected_option':str(planned.recommended_option_id)})
    db_session.add(run)
    await db_session.flush()
    await db_session.execute(update(WorkflowRun).where(WorkflowRun.id==run.id).values(updated_at=datetime.now(UTC)-timedelta(minutes=5)))
    await db_session.commit()
    await workflow.tick()
    await db_session.refresh(run)
    assert run.state=='FAILED' and run.attempts['failed_from']=='RECHECKING'
    assert run.attempts['failed_task']['action']=='recheck_holds'
    assert (await client.post(f'/api/orders/{order.id}/retry',headers=auth_headers('planner'))).status_code==403
    response = await client.post(f'/api/orders/{order.id}/retry',headers=auth_headers('manager'))
    assert response.status_code==200, response.text
    for action in ('recheck_holds','recheck_plan','confirm_holds','lock_plan','create_purchase_requests'):
        await workflow.tick()
        await db_session.refresh(run)
        task = next(Envelope.model_validate_json(item.body) for item in reversed(fake_broker.published_to('task.*'))
                    if Envelope.model_validate_json(item.body).message_id==run.pending_message_id)
        assert task.action==action
        await db_session.commit()
        await (material_handler if task.to_agent=='material' else planning_handler)(task)
        result = next(Envelope.model_validate_json(item.body) for item in reversed(fake_broker.published_to('result.orchestrator'))
                      if Envelope.model_validate_json(item.body).in_reply_to==task.message_id)
        await workflow.handle_order_message(result)
        await workflow.handle_order_message(result)
    await db_session.refresh(order)
    assert order.status=='CONFIRMED'


async def test_healthy_and_recent_rechecks_are_untouched(db_session, make_order):
    from datetime import UTC, datetime, timedelta
    from uuid import uuid4
    from app.orchestrator import workflow
    orders=[]
    for task in (None, {'agent':'material','action':'recheck_holds','attempt':1,'key':str(uuid4()),'payload':{}}):
        order=await make_order(status='RECHECKING')
        run=WorkflowRun(order_id=order.id,state='RECHECKING',attempts={'task':task},
                        pending_message_id=uuid4() if task else None,
                        next_timeout_at=datetime.now(UTC)+timedelta(minutes=5) if task else None)
        db_session.add(run)
        orders.append(run)
    await db_session.commit()
    await workflow.tick()
    for run in orders:
        await db_session.refresh(run)
        assert run.state=='RECHECKING'
