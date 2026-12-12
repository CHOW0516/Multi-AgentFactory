import asyncio
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select, text

from app.agents.material.service import check_and_hold
from app.api import chat
from app.core.security import create_access_token
from app.main import create_app
from app.models import (
    ActionProposal, Approval, AuditLog, CustomerMessage, Notification, OutboundEmail, PlanOption, ScheduleSlot, User, WorkflowRun,
)
from app.orchestrator import chat_schedule, workflow
from app.orchestrator.chat_threads import record_po, record_po_update
from app.orchestrator.outbox import notify, notify_once
from tests.conftest import run_alembic


async def create_thread(client, headers, order_id=None):
    response = await client.post(
        "/api/chat/threads", headers=headers, json={"order_id": str(order_id) if order_id else None},
    )
    assert response.status_code == 200, response.text
    return response.json()["id"]


async def send(client, headers, thread_id, message, request_id=None):
    return await client.post(
        "/api/chat", headers=headers,
        json={"thread_id": thread_id, "message": message, "request_id": str(request_id or uuid4())},
    )


async def messages(client, headers, thread_id):
    response = await client.get(f"/api/chat/threads/{thread_id}/messages", headers=headers)
    assert response.status_code == 200, response.text
    return response.json()["entries"]


async def test_restart_recovers_the_saved_turn_and_its_existing_proposal(
    client, auth_headers, fake_ai, catalog, db_session, monkeypatch, users,
):
    manager = auth_headers("manager")
    thread = await create_thread(client, manager)
    assert (await client.get("/api/chat/threads", headers=manager)).json()[0]["last_message_at"] is None
    request_id = uuid4()
    first = await send(client, manager, thread, "Count AL-01 at 12 kg", request_id)
    assert first.status_code == 202, first.text
    retry = await send(client, manager, thread, "Count AL-01 at 12 kg", request_id)
    assert retry.json() == first.json()
    queued = (await messages(client, manager, thread))[0]
    assert queued["status"] == "queued"
    assert (await client.get("/api/chat/threads", headers=manager)).json()[0]["last_message_at"] == queued["created_at"]
    assert (await client.get(f"/api/chat/threads/{thread}/messages", headers=auth_headers("planner"))).status_code == 404
    teammate = User(name="Teammate", email="chat-mate@test.local", role="manager", password_hash=users["manager"].password_hash)
    db_session.add(teammate)
    await db_session.commit()
    other = {"Authorization": f"Bearer {create_access_token(teammate.id, teammate.role)}"}
    assert (await client.get(f"/api/chat/threads/{thread}/messages", headers=other)).status_code == 404

    fake_ai.add_response(tool_uses=[{
        "id": "count", "name": "propose_stock_count", "input": {"material_code": catalog.material.code, "quantity": 12},
    }])
    call_ai = chat.call_ai
    drafting_finished = asyncio.Event()
    calls = 0

    async def interrupted(*args, **kwargs):
        nonlocal calls
        calls += 1
        if calls == 2:
            drafting_finished.set()
            await asyncio.Future()
        return await call_ai(*args, **kwargs)

    monkeypatch.setattr(chat, "call_ai", interrupted)
    running = asyncio.create_task(chat.process_chat_turn(create_app()))
    try:
        await asyncio.wait_for(drafting_finished.wait(), 5)
        proposal = await db_session.scalar(select(ActionProposal).where(ActionProposal.request_id == request_id))
        assert proposal is not None
    finally:
        running.cancel()
        with pytest.raises(asyncio.CancelledError):
            await running

    monkeypatch.setattr(chat, "call_ai", call_ai)
    fake_ai.add_response(text="Review the saved count.")
    assert await chat.process_chat_turn(create_app())
    assert not await chat.process_chat_turn(create_app())
    entries = await messages(client, manager, thread)
    assert len(entries) == 1 and entries[0]["answer"] == "Review the saved count."
    assert (await client.get("/api/chat/threads", headers=manager)).json()[0]["last_message_at"] == entries[0]["finished_at"]
    assert entries[0]["proposal"]["id"] == str(proposal.id)
    related = f"/api/chat/threads/related?proposal_id={proposal.id}"
    assert (await client.get(related, headers=manager)).json() == {"thread_id": thread, "message_id": entries[0]["id"]}
    assert (await client.get(related, headers=other)).json() is None
    assert await db_session.scalar(select(func.count(ActionProposal.id))) == 1


async def test_po_threads_isolate_updates_and_questions_for_the_same_po_number(
    client, auth_headers, users, db_session, make_order, fake_ai,
):
    second_manager = User(
        name="Backup manager", email="backup-chat@test.local", role="manager", password_hash=users["manager"].password_hash,
    )
    db_session.add(second_manager)
    first = await make_order(status="CONFIRMED", po_number="PO-A")
    second = await make_order(status="NEEDS_FIELD_CHECK", po_number="PO-A")
    first.po_revision, second.po_revision = "A", "B"
    await record_po(db_session, first)
    await record_po(db_session, second, first)
    for _ in range(2):
        await record_po_update(db_session, first, "dfm_completed")
        await record_po_update(db_session, first, "materials_ready")
        await record_po_update(db_session, second, "dfm_completed")
    await db_session.commit()

    manager = auth_headers("manager")
    backup = {"Authorization": f"Bearer {create_access_token(second_manager.id, second_manager.role)}"}
    results = (await client.get("/api/chat/threads", headers=manager)).json()
    assert len(results) == 2
    inbox = {item["order_id"]: item for item in results}
    assert {item["title"] for item in results} == {"PO-A"}
    assert (await client.get("/api/chat/threads", headers=auth_headers("sales"))).json() == []
    for order, stages in (
        (first, ["po_received", "dfm_completed", "materials_ready"]),
        (second, ["po_received", "dfm_completed"]),
    ):
        thread = inbox[str(order.id)]["id"]
        assert inbox[str(order.id)]["order_number"] == order.order_number
        assert await create_thread(client, manager, order.id) == thread
        related = f"/api/chat/threads/related?order_id={order.id}"
        assert (await client.get(related, headers=manager)).json() == {"thread_id": thread, "message_id": None}

        question = f"What is the status of {order.order_number}?"
        request_id = uuid4()
        posted = await send(client, manager, thread, question, request_id)
        assert posted.status_code == 202, posted.text
        assert (await send(client, manager, thread, question, request_id)).json() == posted.json()
        inputs = await chat._prepare_turn_inputs(UUID(posted.json()["id"]), UUID(thread))
        assert inputs["body"].order_id == order.id
        fake_ai.add_response(text=f"Status for {order.order_number}.")
        assert await chat.process_chat_turn(create_app(), UUID(thread))
        entries = await messages(client, manager, thread)
        assert [entry["kind"] for entry in entries] == [*stages, "turn"]
        assert all(entry["order_id"] == str(order.id) and entry["created_at"] for entry in entries)
        assert entries[-1]["content"] == question
        assert entries[-1]["answer"] == f"Status for {order.order_number}."
        cursor = f"/api/chat/threads/{thread}/read"
        assert (await client.patch(cursor, headers=manager, json={"position": entries[-1]["reply_position"]})).status_code == 204
    assert not any(item["unread"] for item in (await client.get("/api/chat/threads", headers=manager)).json())
    assert all(item["unread"] for item in (await client.get("/api/chat/threads", headers=backup)).json())


async def test_migration_separates_legacy_po_updates_and_preserves_unassigned_turns(
    client, auth_headers, db_session, make_order,
):
    first = await make_order(po_number="PO-OLD")
    second = await make_order(po_number="PO-OLD")
    old_thread = uuid4()
    receipt, revision, question = uuid4(), uuid4(), uuid4()
    run_alembic("downgrade", "0013")
    try:
        await db_session.execute(text("""
            INSERT INTO chat_threads (id, customer_id, po_key, title, last_position)
            VALUES (:id, :customer_id, 'po-old', 'PO-OLD', 4)
        """), {"id": old_thread, "customer_id": first.customer_id})
        await db_session.execute(text("""
            INSERT INTO chat_entries (id, thread_id, order_id, position, kind, status, details)
            VALUES (:receipt, :thread, :first, 1, 'po_received', 'complete', '{}'),
                   (:revision, :thread, :second, 2, 'po_revision', 'complete', '{}')
        """), {
            "receipt": receipt, "revision": revision, "thread": old_thread, "first": first.id, "second": second.id,
        })
        await db_session.execute(text("""
            INSERT INTO chat_entries (id, thread_id, position, reply_position, kind, status, content, answer)
            VALUES (:id, :thread, 3, 4, 'turn', 'complete', 'Previous question', 'Previous answer')
        """), {"id": question, "thread": old_thread})
        await db_session.commit()
    finally:
        run_alembic("upgrade", "head")

    manager = auth_headers("manager")
    results = (await client.get("/api/chat/threads", headers=manager)).json()
    threads = {item["order_id"]: item for item in results if not item["archived"]}
    assert set(threads) == {str(first.id), str(second.id)}
    for order, entry_id in ((first, receipt), (second, revision)):
        migrated, = await messages(client, manager, threads[str(order.id)]["id"])
        assert migrated["id"] == str(entry_id)
        assert migrated["order_id"] == str(order.id)
    archive, = [item for item in results if item["archived"]]
    assert archive["id"] == str(old_thread)
    saved, = await messages(client, manager, old_thread)
    assert saved["id"] == str(question) and saved["answer"] == "Previous answer"
    assert (await send(client, manager, str(old_thread), "Which order?")).status_code == 409


async def test_po_chat_notices_reuse_records_and_respect_order_recipient_and_approval_state(
    client, auth_headers, db_session, make_order, users,
):
    manager = auth_headers("manager")
    first = await make_order(status="CONFIRMED", po_number="PO-SAME")
    second = await make_order(status="CONFIRMED", po_number="PO-SAME")
    first_chat = await create_thread(client, manager, first.id)
    notify(db_session, [users["manager"]], "po_receipt", "Purchase order received", link=f"/orders/{first.id}")
    notify(db_session, [users["manager"]], "material_shortage", "Material shortage",
           link=f"/orders/{second.id}?stage=materials")
    notify(db_session, [users["manager"]], "po_receipt", "Unmatched PO-SAME", link="/orders")
    await db_session.commit()

    async def inbox(headers=manager):
        response = await client.get("/api/chat/threads?include_notices=true", headers=headers)
        assert response.status_code == 200, response.text
        return {row["order_id"]: row for row in response.json()}

    async def conversation(thread, headers=manager):
        response = await client.get(f"/api/chat/threads/{thread}/messages?include_notices=true", headers=headers)
        assert response.status_code == 200, response.text
        return response.json()

    recorded = (await client.get("/api/notifications", headers=manager)).json()
    receipt = next(notice for notice in recorded if notice["link"] == f"/orders/{first.id}")
    chats = await inbox()
    second_chat = chats[str(second.id)]["id"]
    assert chats[str(first.id)]["id"] == first_chat != second_chat
    assert set(chats) == {str(first.id), str(second.id)}
    first_history = await conversation(first_chat)
    assert [(notice["id"], notice["created_at"]) for notice in first_history["notices"]] == [(receipt["id"], receipt["created_at"])]
    assert first_history["notices"][0]["replaces"] == ["po_received", "po_revision"]
    assert [notice["kind"] for notice in (await conversation(second_chat))["notices"]] == ["material_shortage"]
    assert (await conversation(first_chat, auth_headers("admin")))["notices"] == []

    cursor = f"/api/chat/threads/{first_chat}/read"
    read_body = {"position": first_history["entries"][-1]["position"], "notification_ids": [receipt["id"]]}
    assert (await client.patch(cursor, headers=manager, json=read_body)).status_code == 204
    assert not (await inbox())[str(first.id)]["unread"]
    assert (await inbox())[str(second.id)]["unread"]

    run = WorkflowRun(order_id=first.id, state=first.status, attempts={})
    db_session.add(run)
    await workflow.create_approval(db_session, first, run, [])
    for _ in range(2):
        await notify_once(db_session, [users["manager"]], "material_shortage", "Material shortage after recheck",
                          link=f"/orders/{first.id}?stage=materials", dedupe_key=f"test-shortage:{first.id}")
    await db_session.commit()
    assert (await inbox())[str(first.id)]["unread"]
    notices = (await conversation(first_chat))["notices"]
    assert [notice["kind"] for notice in notices].count("po_receipt") == 1
    assert [notice["kind"] for notice in notices].count("material_shortage") == 1
    schedule, = [notice for notice in notices if notice["kind"] == "approval_created"]
    assert schedule["link"] == f"/orders/{first.id}?stage=schedule"
    assert schedule["action_label"] == "Review Schedule"
    assert (await conversation(first_chat))["notices"] == notices
    await workflow.create_approval(db_session, first, run, [])
    await db_session.commit()
    current = await db_session.scalar(select(Approval).where(Approval.order_id == first.id, Approval.status == "waiting"))
    assert current is not None
    history = (await conversation(first_chat))["notices"]
    closed = next(notice for notice in history if notice["id"] == schedule["id"])
    assert closed["action_label"] is None and closed["outcome"] == "Cancelled"
    assert any(notice["id"] != schedule["id"] and notice["action_label"] == "Review Schedule" for notice in history)


async def test_po_chat_projects_saved_milestones_and_known_details(
    client, auth_headers, db_session, make_order, users, catalog, capacity,
):
    order = await make_order(status="COMPLETED", po_number="PO-WORKFLOW")
    manager = auth_headers("manager")
    thread = await create_thread(client, manager, order.id)
    start = datetime(2026, 12, 12, 1, tzinfo=UTC)

    def at(minutes):
        return start + timedelta(minutes=minutes)

    def audit(minutes, action, after, entity="orders", entity_id=None, before=None):
        db_session.add(AuditLog(entity=entity, entity_id=str(entity_id or order.id), action=action,
                                after=after, before=before, created_at=at(minutes)))

    def notice(minutes, kind, stage=None, **values):
        link = f"/orders/{order.id}" + (f"?stage={stage}" if stage else "")
        db_session.add(Notification(user_id=users["manager"].id, kind=kind, title=kind,
                                    link=link, created_at=at(minutes), **values))

    notice(2, "field_check")
    notice(3, "order_stuck", dedupe_key=f"stuck:{order.id}:NEEDS_FIELD_CHECK:fields_need_review")
    audit(10, "state_changed", {"state": "DESIGNING"}, before={"state": "NEEDS_FIELD_CHECK"})
    notice(14, "drawing_needed", "designing")
    audit(25, "reuse_design", {"revision": "B"})
    await record_po_update(db_session, order, "dfm_completed")
    notice(26, "dfm_completed")
    shortage = {"material_id": str(catalog.material.id), "short_qty": "12"}
    audit(29, "state_changed", {"state": "MATERIALS_WAITING", "shortages": [shortage]}, before={"state": "VERIFIED"})
    audit(31, "state_changed", {"state": "MATERIALS_WAITING", "shortages": [shortage]}, before={"state": "MATERIALS_WAITING"})
    notice(30, "material_shortage", "materials", body="12 sheets still needed")
    audit(60, "state_changed", {"state": "MATERIAL_CHECKED"}, before={"state": "VERIFIED"})
    audit(64, "state_changed", {"state": "SCHEDULE_BLOCKED", "reason": "a machine is unavailable"})
    machine = await capacity()
    plan = PlanOption(id=uuid4(), order_id=order.id, option_type="as_requested", finish_date=start.date())
    db_session.add(plan)
    await db_session.flush()
    db_session.add(ScheduleSlot(order_id=order.id, plan_option_id=plan.id, machine_id=machine.id, routing_step=1,
                                quantity=10, start_at=at(90), end_at=at(105), status="locked"))
    db_session.add(Approval(order_id=order.id, status="decided", decision="approve", created_at=at(70), decided_at=at(75),
                            chosen_option_id=plan.id))
    notice(71, "approval_created", "schedule")
    sent = CustomerMessage(id=uuid4(), order_id=order.id, subject="Schedule", draft_text="Confirmed",
                           status="sent_by_gmail", sent_at=at(80))
    db_session.add(sent)
    email = OutboundEmail(id=uuid4(), request_id=uuid4(), rfc822_message_id="<schedule@test.local>",
                         order_id=order.id, recipient="customer@test.local", subject="Schedule", body="Confirmed",
                         status="sent", created_by=users["manager"].id)
    db_session.add(email)
    audit(79, "send_customer_reply", {"customer_message_id": str(sent.id)}, "outbound_email", email.id)
    audit(80, "mark_sent", {"order_status": "CUSTOMER_REPLIED"}, "customer_messages", sent.id)
    audit(90, "state_changed", {"state": "IN_PRODUCTION"})
    notice(91, "production_blocked", "production")
    audit(100, "state_changed", {"state": "COMPLETED"})
    await db_session.commit()

    response = await client.get(f"/api/chat/threads/{thread}/messages?include_notices=true", headers=manager)
    assert response.status_code == 200, response.text
    payload = response.json()
    chronological = sorted(payload["updates"], key=lambda item: item["created_at"])
    assert [item["kind"] for item in chronological] == [
        "po_reviewed", "previous_design_found", "previous_design_reused", "materials_shortage", "materials_ready",
        "schedule_blocked", "schedule_approved",
        "schedule_email_sent", "production_started", "production_completed",
    ]
    by_kind = {item["kind"]: item for item in chronological}
    assert by_kind["previous_design_reused"]["revision"] == "B"
    assert by_kind["previous_design_reused"]["replaces"] == ["dfm_completed"]
    assert by_kind["materials_shortage"]["shortages"] == [
        {"quantity": "12", "unit": catalog.material.unit, "material": catalog.material.code},
    ]
    assert by_kind["schedule_blocked"]["reason"] == "a machine is unavailable"
    assert by_kind["schedule_approved"]["planned_start"] == start.date().isoformat()
    assert by_kind["schedule_email_sent"]["recipient"] == "customer@test.local"
    shown = [item for item in payload["notices"] if not item["duplicate"]]
    assert {item["workflow_code"]: item["outcome"] for item in shown} == {
        "po_fields_review": "Approved", "dfm_drawing_needed": "Resolved",
        "schedule_review": "Approved", "production_blocked": "Resolved",
    }
    assert all(item["action_label"] is None for item in shown)
    assert next(item for item in payload["notices"] if item["workflow_code"] == "materials_shortage")["duplicate"]


async def test_overlapping_proposals_from_two_chats_require_a_fresh_review(
    db_session, client, auth_headers, make_order, capacity, fake_ai, monkeypatch, planning_clock,
):
    class FixedDateTime(datetime):
        @classmethod
        def now(cls, tz=None):
            return planning_clock.astimezone(tz) if tz else planning_clock.replace(tzinfo=None)

    monkeypatch.setattr(chat_schedule, "datetime", FixedDateTime)
    machine = await capacity(cycle_seconds=60)
    fake_ai.responses.clear()
    manager = auth_headers("manager")
    day = planning_clock.date() + timedelta(days=1)
    threads = []
    proposals = []

    async def propose(thread, start):
        fake_ai.add_response(tool_uses=[{
            "id": "schedule", "name": "propose_schedule",
            "input": {"use_machine": machine.code, "not_before": str(start)},
        }])
        fake_ai.add_response(text="Review the proposed slot.")
        assert (await send(client, manager, thread, f"Schedule on {start}")).status_code == 202
        assert await chat.process_chat_turn(create_app(), UUID(thread))
        return (await messages(client, manager, thread))[-1]["proposal"]

    for number in ("PO-TWO-1", "PO-TWO-2"):
        order = await make_order(
            quantity=10, status="WAITING_APPROVAL", due_date=day + timedelta(days=3), po_number=number,
        )
        await check_and_hold(db_session, order.id)
        run = WorkflowRun(order_id=order.id, state=order.status, attempts={})
        db_session.add(run)
        await workflow.create_approval(db_session, order, run, [])
        await db_session.commit()
        thread = await create_thread(client, manager, order.id)
        threads.append(thread)
        proposals.append(await propose(thread, day))
    assert proposals[0]["change"]["slots"] == proposals[1]["change"]["slots"]
    assert proposals[1]["conflicts"][0]["order"] == proposals[0]["target_label"]

    async def approve(proposal):
        response = await client.post(
            f"/api/action-proposals/{proposal['id']}/decision", headers=manager, json={"decision": "approve"},
        )
        assert response.status_code == 200, response.text
        return response.json()["status"]

    results = await asyncio.gather(*(approve(proposal) for proposal in proposals))
    assert sorted(results) == ["applied", "stale"]
    assert await db_session.scalar(select(func.count(ScheduleSlot.id)).where(ScheduleSlot.status == "locked")) == 1
    losing_thread = threads[results.index("stale")]
    assert (await messages(client, manager, losing_thread))[-1]["proposal"]["status"] == "stale"
    fresh = await propose(losing_thread, day + timedelta(days=1))
    assert await approve(fresh) == "applied"
    assert await db_session.scalar(select(func.count(ScheduleSlot.id)).where(ScheduleSlot.status == "locked")) == 2
