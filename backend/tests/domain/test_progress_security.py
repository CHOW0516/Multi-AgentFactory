"""Trust-boundary and recovery checks from the backend diff review."""

import asyncio
from datetime import UTC, date, datetime, timedelta
from uuid import uuid4

import pytest
from sqlalchemy import event

from app.core.db import get_engine, session_scope
from app.models import AgentMessage, Approval, AuditLog, BomLine, PlanOption, WorkflowRun
from app.orchestrator import workflow


async def test_failed_without_run_is_readable(make_order, client, auth_headers):
    order = await make_order(status="FAILED")
    response = await client.get(f"/api/orders/{order.id}", headers=auth_headers("admin"))
    assert response.status_code == 200, response.text
    assert response.json()["progress"]["outcome"] == "failed"
    assert "retry" not in {action["code"] for action in response.json()["progress"]["actions"]}


async def test_progress_does_not_disclose_internal_errors(db_session, make_order, client, auth_headers):
    order = await make_order(status="FAILED")
    db_session.add(
        WorkflowRun(
            order_id=order.id,
            state="FAILED",
            attempts={
                "failed_task": {"agent": "material", "action": "recheck_holds", "attempt": 3},
                "failed_from": "RECHECKING",
            },
            last_error="password=private-value; margin=99.99",
        )
    )
    await db_session.commit()
    for role in ("store", "admin"):
        response = await client.get(f"/api/orders/{order.id}", headers=auth_headers(role))
        assert response.status_code == 200, response.text
        assert "private-value" not in str(response.json()["progress"]) and "99.99" not in str(
            response.json()["progress"]
        )


@pytest.mark.parametrize("current", [False, True])
async def test_recovery_journal_is_scoped_to_current_recheck(db_session, make_order, current):
    order = await make_order(status="RECHECKING")
    now = datetime.now(UTC)
    run = WorkflowRun(
        order_id=order.id, state=order.status, attempts={"task": None, "selected_option": str(uuid4())}
    )
    task_id, key = uuid4(), uuid4()
    db_session.add_all(
        [
            run,
            AuditLog(
                agent="orchestrator",
                action="state_changed",
                entity="order",
                entity_id=str(order.id),
                before={"state": "WAITING_APPROVAL"},
                after={"state": "RECHECKING"},
                created_at=now - timedelta(minutes=4),
            ),
            AgentMessage(
                message_id=task_id,
                correlation_id=key,
                order_id=order.id,
                message_type="task",
                from_agent="orchestrator",
                to_agent="material",
                action="recheck_holds" if current else "create_purchase_requests",
                payload={"order_id": str(order.id)},
                sent_at=now - timedelta(minutes=3 if current else 10),
            ),
        ]
    )
    if current:
        db_session.add(
            AgentMessage(
                message_id=uuid4(),
                correlation_id=key,
                in_reply_to=task_id,
                order_id=order.id,
                message_type="result",
                from_agent="material",
                to_agent="orchestrator",
                action="recheck_holds",
                status="ok",
                payload={"valid": True, "changes": []},
                sent_at=now - timedelta(minutes=2),
            )
        )
    await db_session.commit()
    agent, action, payload = await workflow.lost_recheck_step(db_session, order, run)
    assert action == ("recheck_plan" if current else "recheck_holds")


async def test_orphan_of_already_locked_chat_plan_finishes_procurement(db_session, make_order):
    order = await make_order(status="RECHECKING")
    option = PlanOption(order_id=order.id, option_type="delay", finish_date=date(2027, 1, 6), status="chosen")
    db_session.add(option)
    await db_session.flush()
    run = WorkflowRun(
        order_id=order.id, state=order.status, attempts={"task": None, "selected_option": str(option.id)}
    )
    db_session.add(run)
    await db_session.commit()
    agent, action, payload = await workflow.lost_recheck_step(db_session, order, run)
    assert (agent, action) == ("material", "create_purchase_requests")


async def test_production_does_not_reopen_consumed_materials(
    db_session, catalog, make_order, client, auth_headers
):
    order = await make_order(quantity=2, status="IN_PRODUCTION")
    db_session.add(
        BomLine(part_id=catalog.part.id, material_id=catalog.material.id, quantity_per_part=1, scrap_rate=0)
    )
    await db_session.commit()
    response = await client.get(f"/api/orders/{order.id}", headers=auth_headers("manager"))
    assert response.status_code == 200, response.text
    progress = response.json()["progress"]
    assert progress["current_stage"] == "production"
    assert next(stage for stage in progress["stages"] if stage["key"] == "materials")["state"] == "done"
    assert "material_shortage" not in {block["code"] for block in progress["blockers"]}


async def test_human_timeline_actions_have_stages(db_session, make_order, client, auth_headers, users):
    order = await make_order(status="WAITING_APPROVAL")
    for action in ("confirm_fields", "approval_decision"):
        db_session.add(
            AuditLog(
                user_id=users["admin"].id, action=action, entity="orders", entity_id=str(order.id), after={}
            )
        )
    await db_session.commit()
    response = await client.get(f"/api/orders/{order.id}/timeline", headers=auth_headers("admin"))
    assert response.status_code == 200, response.text
    stages = {item["title"]: item["stage"] for item in response.json()}
    assert stages["confirm_fields"] == "po_review" and stages["approval_decision"] == "schedule"


async def test_approval_waits_for_concurrent_physical_count(
    db_session, catalog, make_order, make_stock, client, auth_headers, users
):
    from app.agents.material.service import check_and_hold
    from app.api.materials import lock_material, record_cycle_count
    from app.schemas.api import CycleCountIn

    order = await make_order(quantity=2, status="WAITING_APPROVAL")
    db_session.add(
        BomLine(part_id=catalog.part.id, material_id=catalog.material.id, quantity_per_part=1, scrap_rate=0)
    )
    await db_session.commit()
    await make_stock(1)
    await check_and_hold(db_session, order.id)
    option = PlanOption(
        order_id=order.id, option_type="delay", finish_date=date(2027, 1, 6), is_recommended=True
    )
    approval = Approval(order_id=order.id, approver_id=users["manager"].id)
    db_session.add_all([option, approval])
    await db_session.flush()
    db_session.add(
        WorkflowRun(
            order_id=order.id,
            state=order.status,
            attempts={"task": None, "approval_id": str(approval.id), "option_ids": [str(option.id)]},
        )
    )
    await db_session.commit()
    attempted = asyncio.Event()

    def observe(connection, cursor, statement, *args):
        if "FROM materials" in statement and "FOR UPDATE" in statement:
            attempted.set()

    pending = None
    try:
        async with session_scope() as stock_session:
            await lock_material(stock_session, catalog.material.id)
            event.listen(get_engine().sync_engine, "before_cursor_execute", observe)
            pending = asyncio.create_task(
                client.post(
                    f"/api/approvals/{approval.id}/decision",
                    headers=auth_headers("manager"),
                    json={"decision": "approve"},
                )
            )
            await asyncio.wait_for(attempted.wait(), 5)
            assert not pending.done()
            await record_cycle_count(
                stock_session,
                users["manager"],
                CycleCountIn(material_id=catalog.material.id, counted_quantity=2),
            )
        response = await asyncio.wait_for(pending, 5)
        assert response.status_code == 409, response.text
    finally:
        event.remove(get_engine().sync_engine, "before_cursor_execute", observe)
        if pending:
            await asyncio.gather(pending, return_exceptions=True)
