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
