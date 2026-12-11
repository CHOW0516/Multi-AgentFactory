import asyncio
from datetime import datetime, timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select

from app.agents.material.service import check_and_hold
from app.api import chat
from app.core.security import create_access_token
from app.main import create_app
from app.models import ActionProposal, ScheduleSlot, User, WorkflowRun
from app.orchestrator import chat_schedule, workflow
from app.orchestrator.chat_threads import active_po_order, lock_po_identity, po_thread, record_po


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


async def test_po_threads_share_revisions_and_keep_independent_read_positions(
    client, auth_headers, users, db_session, make_order,
):
    second_manager = User(
        name="Backup manager", email="backup-chat@test.local", role="manager", password_hash=users["manager"].password_hash,
    )
    db_session.add(second_manager)
    first = await make_order(status="CONFIRMED", po_number="PO-A")
    resent = await make_order(status="NEEDS_FIELD_CHECK", po_number="po-a")
    revision = await make_order(status="NEEDS_FIELD_CHECK", po_number="PO-A")
    first.po_revision, resent.po_revision, revision.po_revision = "A", "a", "B"
    await lock_po_identity(db_session, first)
    thread = await record_po(db_session, first)
    await record_po(db_session, resent, first)
    await record_po(db_session, revision, first)
    await db_session.commit()

    manager = auth_headers("manager")
    backup = {"Authorization": f"Bearer {create_access_token(second_manager.id, second_manager.role)}"}
    inbox = (await client.get("/api/chat/threads", headers=manager)).json()
    assert [(item["id"], item["unread"]) for item in inbox] == [(str(thread.id), True)]
    assert (await client.get("/api/chat/threads", headers=auth_headers("sales"))).json() == []
    entries = await messages(client, manager, thread.id)
    assert [(entry["kind"], entry["order_id"]) for entry in entries] == [
        ("po_received", str(first.id)), ("po_revision", str(revision.id)),
    ]
    assert await active_po_order(db_session, await po_thread(db_session, revision)) == first.id
    assert await create_thread(client, manager, revision.id) == str(thread.id)
    related = f"/api/chat/threads/related?order_id={revision.id}"
    assert (await client.get(related, headers=manager)).json() == {"thread_id": str(thread.id), "message_id": None}
    assert (await client.get(related, headers=auth_headers("sales"))).json() is None
    assert (await client.get(f"/api/chat/threads/related?order_id={uuid4()}", headers=manager)).json() is None
    assert len((await client.get("/api/chat/threads", headers=manager)).json()) == 1
    cursor = f"/api/chat/threads/{thread.id}/read"
    for position in (entries[-1]["position"], entries[0]["position"]):
        assert (await client.patch(cursor, headers=manager, json={"position": position})).status_code == 204
    assert not (await client.get("/api/chat/threads", headers=manager)).json()[0]["unread"]
    assert (await client.get("/api/chat/threads", headers=backup)).json()[0]["unread"]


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
