"""Ping's guide: the problem, the exact fix and the spot to point at; stuck-order alerts with a Fix it link."""

from datetime import UTC, datetime, timedelta

from sqlalchemy import select, update

from app.api.order_diagnosis import diagnose_order
from app.models import Notification, Order, User
from app.orchestrator import stuck_orders
from tests.domain.test_chat_approvals import field_check_order
from tests.domain.test_order import extraction


async def make_old(db_session, order_id):
    await db_session.execute(
        update(Order).where(Order.id == order_id).values(updated_at=datetime.now(UTC) - timedelta(minutes=30))
    )
    await db_session.commit()


async def test_guide_for_a_missing_part_points_at_the_field_and_offers_ping(catalog, fake_ai, db_session, client, auth_headers):
    order = await field_check_order(fake_ai, db_session, extraction(part="CORAL-1154"))
    response = await client.get(f"/api/orders/{order.id}/guide", headers=auth_headers("sales"))
    guide = response.json()
    assert response.status_code == 200 and guide["code"] == "fields_need_review"
    assert guide["title"] == "PO can't be confirmed yet" and "CORAL-1154" in guide["fix"]
    first, last = guide["steps"][0], guide["steps"][-1]
    assert first["target"] == "field:lines[0].part_number"
    assert first["ping_prompt"] == f"Add the missing part for {order.order_number}"
    assert first["path"] == f"/orders/{order.id}?stage=po_review"
    assert last["target"] == "field-check-confirm" and last["ping_prompt"] is None  # confirm would fail until fixed
    assert "field:lines[0].part_number" in guide["glow"]
    assert guide["link"] == f"/orders/{order.id}?guide=1"


async def test_guide_without_blockers_asks_to_compare_and_confirm(catalog, fake_ai, db_session, client, auth_headers):
    order = await field_check_order(fake_ai, db_session, extraction(confidence=0.4))
    guide = (await client.get(f"/api/orders/{order.id}/guide", headers=auth_headers("sales"))).json()
    assert guide["title"] == "PO fields need a check"
    assert [step["target"] for step in guide["steps"]] == ["field:due_date", "field-check-confirm"]
    assert guide["steps"][-1]["ping_prompt"] == f"Confirm the fields of {order.order_number}"


async def test_sender_review_guide_points_at_its_button(db_session, client, auth_headers, catalog):
    order = Order(order_number="SO-GUIDE-1", status="SENDER_REVIEW", customer_id=catalog.customer.id)
    db_session.add(order)
    await db_session.commit()
    guide = (await client.get(f"/api/orders/{order.id}/guide", headers=auth_headers("sales"))).json()
    assert guide["code"] == "sender_review" and guide["steps"][0]["target"] == "action:release_intake"


async def test_no_guide_for_a_moving_order(db_session, client, auth_headers, catalog):
    order = Order(order_number="SO-GUIDE-2", status="COMPLETED", customer_id=catalog.customer.id)
    db_session.add(order)
    await db_session.commit()
    response = await client.get(f"/api/orders/{order.id}/guide", headers=auth_headers("sales"))
    assert response.status_code == 200 and response.json() is None


async def test_problems_list_waits_a_little_and_respects_departments(catalog, fake_ai, db_session, client, auth_headers):
    order = await field_check_order(fake_ai, db_session, extraction(part="CORAL-1154"))
    assert (await client.get("/api/guide/problems", headers=auth_headers("sales"))).json() == []  # agents get time first
    await make_old(db_session, order.id)
    listed = (await client.get("/api/guide/problems", headers=auth_headers("sales"))).json()
    assert [item["order_number"] for item in listed] == [order.order_number]
    assert (await client.get("/api/guide/problems", headers=auth_headers("store"))).json() == []  # cannot see orders


async def test_stuck_order_alerts_once_with_a_fix_it_link(catalog, fake_ai, db_session, users):
    order = await field_check_order(fake_ai, db_session, extraction(part="CORAL-1154"))
    order_id, number = order.id, order.order_number
    await make_old(db_session, order_id)
    await stuck_orders.advance(force=True)
    await stuck_orders.advance(force=True)
    rows = list(await db_session.scalars(select(Notification).where(Notification.kind == "order_stuck")))
    sales = [row for row in rows if row.user_id == users["sales"].id]
    assert len(sales) == 1
    assert sales[0].title == f"{number} needs you: PO can't be confirmed yet"
    assert sales[0].link == f"/orders/{order_id}?guide=1" and sales[0].actionable
    assert "Ask Ping to do it" in sales[0].body


async def test_diagnosis_gives_ping_the_show_me_link(catalog, fake_ai, db_session, users):
    order = await field_check_order(fake_ai, db_session, extraction(part="CORAL-1154"))
    admin = await db_session.get(User, users["admin"].id)
    await db_session.refresh(order)
    result = await diagnose_order(db_session, order, admin)
    assert result["fix"]["show_me_link"] == f"/orders/{order.id}?guide=1"
    assert result["fix"]["steps"][-1] == "When the steps above are done, press Confirm fields."


async def test_plan_waiting_guide_offers_ping_approval(db_session, fake_broker, client, auth_headers):
    from tests.orchestrator.test_workflow import make_order, pending

    order = await make_order(db_session)
    await pending(db_session, fake_broker, order)
    guide = (await client.get(f"/api/orders/{order.id}/guide", headers=auth_headers("manager"))).json()
    assert guide["code"] == "plan_review_waiting" and guide["capability"] == "approvals.decide"
    assert guide["steps"][0]["target"] == "action:open_plan_review"
    assert guide["steps"][0]["ping_prompt"] == f"Approve the recommended plan for {order.order_number}"


async def failed_order(db_session, catalog, number, failed_task):
    from app.models import WorkflowRun

    order = Order(order_number=number, status="FAILED", customer_id=catalog.customer.id)
    db_session.add(order)
    await db_session.flush()
    attempts = {"failed_task": failed_task, "failed_from": "RECEIVED"} if failed_task else {}
    db_session.add(WorkflowRun(order_id=order.id, state="FAILED", attempts=attempts,
                               last_error="AI provider not reachable: connection timed out"))
    await db_session.commit()
    return order


async def test_failed_order_shows_the_reason_and_points_at_retry(db_session, client, auth_headers, catalog):
    task = {"agent": "order", "action": "extract_document", "payload": {"document_id": "x"}, "attempt": 3}
    order = await failed_order(db_session, catalog, "SO-GUIDE-F1", task)
    guide = (await client.get(f"/api/orders/{order.id}/guide", headers=auth_headers("manager"))).json()
    assert guide["code"] == "workflow_failed"
    assert "Reason: the AI service or an agent could not be reached (connection timed out)." in guide["fix"]
    assert ". Press Retry the failed step." in guide["fix"]
    assert guide["steps"][0]["target"] == "action:retry"
    detail = (await client.get(f"/api/orders/{order.id}", headers=auth_headers("manager"))).json()
    assert "retry" in [action["code"] for action in detail["progress"]["actions"]]


async def test_failed_order_without_a_step_points_at_cancel(db_session, client, auth_headers, catalog):
    order = await failed_order(db_session, catalog, "SO-GUIDE-F2", None)
    guide = (await client.get(f"/api/orders/{order.id}/guide", headers=auth_headers("manager"))).json()
    assert "connection timed out" in guide["fix"] and "cannot be run again" in guide["fix"]
    assert "Press Retry" not in guide["fix"]
    assert guide["steps"][0]["target"] == "action:cancel"
    detail = (await client.get(f"/api/orders/{order.id}", headers=auth_headers("manager"))).json()
    codes = [action["code"] for action in detail["progress"]["actions"]]
    assert "retry" not in codes and "cancel" in codes
