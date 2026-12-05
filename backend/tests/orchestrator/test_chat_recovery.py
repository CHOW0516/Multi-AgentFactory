import asyncio
import json
from contextlib import asynccontextmanager, suppress
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select

from app.api import chat
from app.core.db import session_scope
from app.main import create_app
from app.models import ChatEntry, LlmCall


async def new_thread(client, headers):
    response = await client.post("/api/chat/threads", headers=headers, json={})
    assert response.status_code == 200
    return response.json()["id"]


@pytest.mark.parametrize("structured", [False, True])
async def test_streaming_http_reply_uses_lifespan_workers(client, auth_headers, fake_ai, structured):
    from app.main import app

    fake_ai.add_response(text="Hello back.")
    headers = auth_headers("manager")
    if structured:
        headers["Accept"] = "application/x-ndjson"
    async with app.router.lifespan_context(app):
        response = await asyncio.wait_for(
            client.post("/api/chat", headers=headers, json={"message": "Hello", "request_id": str(uuid4())}),
            5,
        )
    assert response.status_code == 200
    if structured:
        frames = [json.loads(line) for line in response.text.splitlines()]
        assert "".join(frame["data"] for frame in frames if frame["type"] == "text") == "Hello back."
    else:
        assert response.text == "Hello back."
    assert len(fake_ai.requests) == 1


async def test_concurrent_duplicate_ids_keep_one_turn_and_reject_different_content(
    client,
    auth_headers,
    db_session,
):
    headers = auth_headers("manager")
    thread_id = await new_thread(client, headers)
    body = {"thread_id": thread_id, "request_id": str(uuid4()), "message": "Hello"}
    replies = await asyncio.gather(*(client.post("/api/chat", headers=headers, json=body) for _ in range(2)))
    assert [reply.status_code for reply in replies] == [202, 202]
    assert replies[0].json() == replies[1].json()
    assert await db_session.scalar(select(func.count(ChatEntry.id)).where(ChatEntry.kind == "turn")) == 1
    conflict = await client.post("/api/chat", headers=headers, json={**body, "message": "Different"})
    assert conflict.status_code == 409


async def test_disconnected_replay_does_not_cancel_or_repeat_worker_call(
    client,
    auth_headers,
    users,
    fake_ai,
    db_session,
    monkeypatch,
):
    headers = auth_headers("manager")
    thread_id = await new_thread(client, headers)
    body = {"thread_id": thread_id, "request_id": str(uuid4()), "message": "Hello"}
    response = await client.post("/api/chat", headers=headers, json=body)
    entry_id = UUID(response.json()["id"])
    app = create_app()
    polled, started, release, committed = (asyncio.Event() for _ in range(4))
    worker = replay = None
    original_process, original_scope = chat.process_chat_turn, chat.session_scope
    calls = 0
    fake_ai.add_response(text="Hello back.")

    @asynccontextmanager
    async def observe_poll():
        async with original_scope() as session:
            yield session
        if asyncio.current_task() is replay:
            polled.set()

    async def process(*args, **kwargs):
        assert asyncio.current_task() is not replay, "A replay must only wait for the worker"
        result = await original_process(*args, **kwargs)
        if result:
            committed.set()
        return result

    async def provider(request):
        nonlocal calls
        calls += 1
        started.set()
        await release.wait()
        return await fake_ai.post(request)

    monkeypatch.setattr(chat, "session_scope", observe_poll)
    monkeypatch.setattr(chat, "process_chat_turn", process)
    from app.llm import client as llm_client

    monkeypatch.setattr(llm_client, "post_chat_completion", provider)
    stream = chat.replay_turn(app, entry_id, UUID(thread_id), False, users["manager"])
    try:
        replay = asyncio.create_task(anext(stream))
        await asyncio.wait_for(polled.wait(), 5)
        # The worker starts after replay has polled; replay must never enter the model loop.
        worker = asyncio.create_task(chat.chat_worker(app))
        await asyncio.wait_for(started.wait(), 5)
        replay.cancel()
        with pytest.raises(asyncio.CancelledError):
            await replay
        assert not worker.done()
        retry = await client.post("/api/chat", headers=headers, json=body)
        assert retry.json() == response.json()
        release.set()
        await asyncio.wait_for(committed.wait(), 5)
        chunks = [
            chunk async for chunk in chat.replay_turn(app, entry_id, UUID(thread_id), False, users["manager"])
        ]
        assert "".join(chunks) == "Hello back."
        assert calls == 1 and await db_session.scalar(select(func.count(LlmCall.id))) == 1
        assert await db_session.scalar(select(LlmCall.chat_entry_id)) == entry_id
        from app.llm.usage import current_chat_entry

        assert current_chat_entry.get() is None
        assert not await original_process(app)
    finally:
        release.set()
        for task in (replay, worker):
            if task is not None:
                task.cancel()
                with suppress(asyncio.CancelledError):
                    await task
        await stream.aclose()


async def test_workers_keep_thread_order_while_provider_is_waiting(
    client, auth_headers, fake_ai, monkeypatch
):
    headers = auth_headers("manager")
    thread_id = await new_thread(client, headers)
    for message in ("First", "Second"):
        response = await client.post(
            "/api/chat",
            headers=headers,
            json={
                "thread_id": thread_id,
                "request_id": str(uuid4()),
                "message": message,
            },
        )
        assert response.status_code == 202
    fake_ai.add_response(text="First answer")
    fake_ai.add_response(text="Second answer")
    started, release = asyncio.Event(), asyncio.Event()

    async def provider(request):
        started.set()
        await release.wait()
        return await fake_ai.post(request)

    from app.llm import client as llm_client

    monkeypatch.setattr(llm_client, "post_chat_completion", provider)
    first = asyncio.create_task(chat.process_chat_turn(create_app(), UUID(thread_id)))
    try:
        await asyncio.wait_for(started.wait(), 5)
        assert not await chat.process_chat_turn(create_app(), UUID(thread_id))
        release.set()
        assert await asyncio.wait_for(first, 5)
        assert await chat.process_chat_turn(create_app(), UUID(thread_id))
        async with session_scope() as session:
            turns = list(
                await session.scalars(
                    select(ChatEntry).where(ChatEntry.kind == "turn").order_by(ChatEntry.position)
                )
            )
        assert [(entry.content, entry.answer, entry.status) for entry in turns] == [
            ("First", "First answer", "complete"),
            ("Second", "Second answer", "complete"),
        ]
        assert turns[0].reply_position < turns[1].reply_position
    finally:
        release.set()
        first.cancel()
        with suppress(asyncio.CancelledError):
            await first
