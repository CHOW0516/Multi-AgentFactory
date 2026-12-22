from uuid import UUID

from sqlalchemy import select

from app.models import ChatEntry, ChatReadState, ChatThread
from app.orchestrator.chat_threads import record_po
from tests.domain.test_chat_threads import create_thread, send


async def test_delete_private_only_and_clear_own_history(client, auth_headers, db_session, users, make_order):
    url = "/api/chat/threads"
    owner, other = auth_headers("manager"), auth_headers("sales")
    first = await create_thread(client, owner)
    second = await create_thread(client, owner)
    theirs = await create_thread(client, other)
    shared = await record_po(db_session, await make_order(status="CONFIRMED", po_number="PO-KEEP"))
    await db_session.commit()
    shared_id = str(shared.id)
    db_session.add(ChatEntry(thread_id=UUID(first), kind="turn", status="complete", position=1,
                             content="Remember me", author_id=users["manager"].id))
    db_session.add(ChatReadState(thread_id=UUID(first), user_id=users["manager"].id, position=1))
    await db_session.commit()
    for identifier in (theirs, shared_id):
        assert (await client.delete(f"{url}/{identifier}", headers=owner)).status_code == 404
    assert (await client.delete(f"{url}/{first}", headers=owner)).status_code == 204
    assert (await client.get(f"{url}/{first}/messages", headers=owner)).status_code == 404
    for model in (ChatEntry, ChatReadState):
        assert not await db_session.scalar(select(model.id).where(model.thread_id == UUID(first)))
    assert (await client.delete(url, headers=owner)).status_code == 400
    assert (await client.delete(url + "?confirm=true", headers=owner)).json() == {"deleted": 1}
    assert await db_session.get(ChatThread, UUID(second)) is None
    for identifier in (theirs, shared_id):
        assert await db_session.scalar(select(ChatThread.id).where(ChatThread.id == UUID(identifier)))


async def test_clear_during_pending_turn_is_atomic(client, auth_headers):
    owner = auth_headers("manager")
    first = await create_thread(client, owner)
    second = await create_thread(client, owner)
    await send(client, owner, second, "What is waiting?")
    assert (await client.delete("/api/chat/threads?confirm=true", headers=owner)).status_code == 409
    assert (await client.get(f"/api/chat/threads/{first}/messages", headers=owner)).status_code == 200
