"""Deleting a completed order: it goes for good, and nothing that belongs to other orders or to stock goes with it."""

from datetime import UTC, date, datetime, timedelta
from uuid import uuid4

import pytest
from sqlalchemy import func, select, text

from app.agents.order.intake import next_order_number
from app.models import (
    ActionProposal,
    Approval,
    AuditLog,
    Base,
    ChatEntry,
    ChatThread,
    CustomerMessage,
    InboundMessage,
    Machine,
    MachineEvent,
    Notification,
    Order,
    OutboundEmail,
    PlanOption,
    PurchaseRequest,
    ScheduleSlot,
    SourceDocument,
    StockMovement,
    WorkflowRun,
)
from app.orchestrator.chat_threads import private_thread, record_po

NOW = datetime.now(UTC)


@pytest.fixture
async def job(db_session, catalog, make_order, users):
    """A completed order with one of everything that can point at an order, and a live order it moved."""
    order = await make_order(status="COMPLETED", po_number="PO-DONE")
    other = await make_order(status="CONFIRMED", po_number="PO-LIVE")
    order.completed_at = NOW
    other.previous_order_id = order.id
    machine = Machine(code="CNC-1", machine_type="cnc_mill", name="Mill")
    document = SourceDocument(file_path="done.pdf", file_name="done.pdf", mime_type="application/pdf")
    option = PlanOption(order_id=order.id, option_type="move_other_order", finish_date=date(2027, 1, 5), status="chosen")
    db_session.add_all([machine, document, option])
    await db_session.flush()
    order.source_document_id = document.id

    def slot(owner):
        return ScheduleSlot(order_id=owner.id, plan_option_id=option.id, machine_id=machine.id, routing_step=1,
                            quantity=10, status="locked", start_at=NOW, end_at=NOW + timedelta(hours=1))

    email = OutboundEmail(request_id=uuid4(), rfc822_message_id="<a@factory.local>", order_id=order.id,
                          recipient="a@example.com", subject="PO", body="Hi", status="sent", created_by=users["sales"].id)
    message = CustomerMessage(order_id=order.id, plan_option_id=option.id, subject="PO", draft_text="Hi")
    db_session.add_all([
        WorkflowRun(order_id=order.id, state="COMPLETED", attempts={}), slot(order), slot(other), email, message,
        Approval(order_id=order.id, status="decided", decision="approve", chosen_option_id=option.id),
        StockMovement(material_id=catalog.material.id, quantity=100, movement_type="receive"),
        StockMovement(material_id=catalog.material.id, quantity=-20, movement_type="issue", order_id=order.id,
                      reference=order.order_number),
        PurchaseRequest(material_id=catalog.material.id, order_id=order.id, quantity=5, status="sent"),
        MachineEvent(machine_id=machine.id, event_type="count", value="10", order_id=order.id, happened_at=NOW),
        InboundMessage(gmail_message_id="g1", rfc822_message_id="<g1>", thread_id="t", received_at=NOW, sender="a@example.com",
                       subject="PO", body="Hi", status="processed", order_id=order.id),
        Notification(user_id=users["manager"].id, kind="info", title="Done", link=f"/orders/{order.id}?stage=schedule"),
        Notification(user_id=users["manager"].id, kind="info", title="Live", link=f"/orders/{other.id}"),
        ActionProposal(requester_id=users["manager"].id, request_id=uuid4(), kind="cancel_order", target_id=order.id,
                       target_label=order.order_number, change={}, baseline={}),
    ])
    await record_po(db_session, order)
    await record_po(db_session, other)
    await private_thread(db_session, users["sales"], order)
    general = await private_thread(db_session, users["manager"])
    db_session.add(ChatEntry(thread_id=general.id, position=1, kind="turn", status="complete", order_id=order.id))
    await db_session.commit()
    return order, other


async def test_delete_removes_the_order_and_keeps_stock_and_other_orders(job, client, auth_headers, db_session):
    order, other = job
    order_id, other_id, number = order.id, other.id, order.order_number
    url, headers = f"/api/orders/{order_id}", auth_headers("manager")
    answer = await client.delete(url, headers=headers)
    assert answer.status_code == 204, answer.text
    db_session.expire_all()

    assert (await client.get(url, headers=headers)).status_code == 404
    assert (await client.delete(url, headers=headers)).status_code == 404
    listed = (await client.get("/api/orders", headers=headers)).json()
    assert [row["id"] for row in listed["items"]] == [str(other_id)]

    # Nothing points at the deleted order any more, in any table with a link to orders.
    for table in Base.metadata.sorted_tables:
        for column in table.columns:
            if any(key.column.table.name == "orders" for key in column.foreign_keys):
                left = await db_session.scalar(select(func.count()).select_from(table).where(column == order_id))
                assert left == 0, f"{table.name}.{column.name}"

    assert await db_session.scalar(select(func.sum(StockMovement.quantity))) == 80
    assert number in list(await db_session.scalars(select(StockMovement.reference)))
    for kept in (PurchaseRequest, MachineEvent, InboundMessage):
        assert await db_session.scalar(select(func.count()).select_from(kept)) == 1
    # The live order keeps the machine time that the deleted order's plan gave it, and its chat.
    slots = list(await db_session.scalars(select(ScheduleSlot)))
    assert [(slot.order_id, slot.status, slot.plan_option_id) for slot in slots] == [(other_id, "locked", None)]
    threads = list(await db_session.scalars(select(ChatThread)))
    assert {thread.order_id for thread in threads} == {other_id, None} and len(threads) == 2
    assert [notice.title for notice in await db_session.scalars(select(Notification))] == ["Live"]
    assert (await db_session.scalar(select(ActionProposal))).status == "stale"
    assert await db_session.scalar(select(func.count()).select_from(SourceDocument)) == 0
    record = await db_session.scalar(select(AuditLog).where(AuditLog.action == "delete_order"))
    assert record.user_id and record.before["order_number"] == number and record.before["po_number"] == "PO-DONE"


@pytest.mark.parametrize("status", ["IN_PRODUCTION", "CONFIRMED", "CANCELLED"])
async def test_only_completed_orders_can_be_deleted(status, make_order, client, auth_headers, db_session):
    order = await make_order(status=status)
    assert (await client.delete(f"/api/orders/{order.id}", headers=auth_headers("admin"))).status_code == 409
    assert await db_session.scalar(select(Order.id).where(Order.id == order.id))


@pytest.mark.parametrize("role", ["sales", "planner", "store"])
async def test_other_departments_cannot_delete(role, make_order, client, auth_headers):
    order = await make_order(status="COMPLETED")
    assert (await client.delete(f"/api/orders/{order.id}", headers=auth_headers(role))).status_code == 403


async def test_waits_while_ping_answers_or_an_email_goes_out(job, client, auth_headers, db_session):
    order, _ = job
    url, headers = f"/api/orders/{order.id}", auth_headers("manager")
    await db_session.execute(text("UPDATE chat_entries SET status = 'running' WHERE kind = 'turn'"))
    await db_session.commit()
    assert "Ping" in (await client.delete(url, headers=headers)).json()["detail"]
    await db_session.execute(text("UPDATE chat_entries SET status = 'complete'"))
    await db_session.execute(text("UPDATE outbound_emails SET status = 'sending', sending_at = now()"))
    await db_session.commit()
    assert "email" in (await client.delete(url, headers=headers)).json()["detail"]
    await db_session.execute(text("UPDATE outbound_emails SET status = 'unknown', sending_at = now() - interval '1 hour'"))
    await db_session.commit()
    assert (await client.delete(url, headers=headers)).status_code == 204


async def test_a_po_that_came_by_email_stays_with_its_email(job, client, auth_headers, db_session):
    order, _ = job
    await db_session.execute(text("UPDATE source_documents SET email_message_id = '<g1>'"))
    await db_session.commit()
    assert (await client.delete(f"/api/orders/{order.id}", headers=auth_headers("manager"))).status_code == 204
    assert await db_session.scalar(select(func.count()).select_from(SourceDocument)) == 1


async def test_the_number_of_a_deleted_order_is_not_used_again(make_order, client, auth_headers, db_session):
    order = await make_order(status="COMPLETED")
    order.order_number = "SO-2026-0007"
    await db_session.commit()
    assert (await client.delete(f"/api/orders/{order.id}", headers=auth_headers("manager"))).status_code == 204
    assert await next_order_number(db_session, 2026) == "SO-2026-0008"
