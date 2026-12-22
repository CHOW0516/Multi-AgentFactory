"""Run with python -m tests.failure_drill STAGE in a disposable, seeded demo container."""

import asyncio
import os
import sys
from uuid import uuid5

import httpx
from sqlalchemy import event, func, select, text

from app.models import Approval, AuditLog, Part, PlanOption, SourceDocument, StockHold, StockMovement
from tests import factory_stress as sim


async def setup(ctx):
    s = ctx.session
    assert not await sim.orders(s)
    ctx.counter = 100
    part = await s.scalar(select(Part).where(Part.part_number == "BRISK-1007"))
    for _ in range(3):
        order, run = await sim.demo._receive(ctx, part, 20, ctx.working_day(10))
        if sim.number(order) == 101:
            await sim.release(ctx, order, run)
        elif sim.number(order) == 102:
            await sim.demo._wait_for_approval(ctx, order, run)
        else:
            await sim.workflow.transition(s, order, run, "VERIFIED")
            check = await sim.stock.check_and_hold(s, order.id)
            assert not check.shortages
            await sim.workflow.transition(s, order, run, "MATERIAL_CHECKED")


async def issue(ctx):
    s = ctx.session
    order = (await sim.orders(s))[0]
    if os.getenv("PAUSE_ISSUE") == "1":

        @event.listens_for(s.sync_session, "before_commit", once=True)
        def pause(session):
            session.flush()
            print("issue flushed but uncommitted", flush=True)
            session.execute(text("SELECT pg_sleep(90) /* drill_issue */"))

    await sim.issue(ctx, order)
    assert not await s.scalar(select(StockHold.id).where(StockHold.order_id == order.id))
    movements = list(await s.scalars(select(StockMovement).where(StockMovement.order_id == order.id)))
    assert len(movements) == 1 and movements[0].quantity == -sim.Decimal("4.120")


async def worker(ctx):
    s = ctx.session
    order = (await sim.orders(s))[2]
    key = uuid5(order.id, "replayed task")
    if os.getenv("STOP_DURING_PLAN") == "1":

        @event.listens_for(s.sync_session, "after_flush")
        def interrupt(session, context):
            if any(isinstance(obj, PlanOption) for obj in session.new):
                print("stopping with uncommitted plan", flush=True)
                os._exit(16)

    result = await sim.planner.plan_order(s, order.id, ctx.working_day(0), key)
    assert result.recommended_option_id
    await s.commit()
    print("committed", result.recommended_option_id, flush=True)
    if os.getenv("STOP_BEFORE_ACK") == "1":
        os._exit(17)
    assert result == await sim.planner.plan_order(s, order.id, ctx.working_day(0), key)
    assert (
        await s.scalar(
            select(func.count())
            .select_from(AuditLog)
            .where(AuditLog.action == "plan_order", AuditLog.entity_id == str(order.id))
        )
        == 1
    )
    assert set(await s.scalars(select(PlanOption.id).where(PlanOption.order_id == order.id))) == set(
        result.plan_option_ids
    )


async def week(ctx):
    s = ctx.session
    assert not await sim.orders(s)
    ctx.counter = 200
    parts = {p.part_number: p for p in await s.scalars(select(Part))}
    for d in range(7):
        start = sim.START + d * sim.DAY
        sim.advance(ctx, start)
        for i in range(5):
            part = parts[sim.PARTS[(d + i) % 5]]
            order, run = await sim.demo._receive(ctx, part, 8 + i, ctx.working_day(7))
            await sim.release(ctx, order, run)
        await sim.replay(ctx, until=start + sim.DAY)
        await sim.verify_slots(s)
        print("day", d + 1, sim.Counter(o.status for o in await sim.orders(s)), flush=True)
    await sim.replay(ctx)
    await sim.verify_slots(s)
    batch = await sim.orders(s)
    assert len(batch) == 35 and all(o.status == "COMPLETED" for o in batch)
    assert not await s.scalar(select(StockHold.id))
    print("last completion", max(o.completed_at for o in batch).astimezone(sim.ZONE))


async def approval(ctx):
    s = ctx.session
    order = (await sim.orders(s))[1]
    aid = await s.scalar(select(Approval.id).where(Approval.order_id == order.id))
    path = f"/api/approvals/{aid}/decision"
    async with httpx.AsyncClient(base_url="http://127.0.0.1:8000") as client:
        auth = await client.post(
            "/api/auth/login",
            json={"email": "manager@factory.local", "password": sim.settings.admin_initial_password},
        )
        token = auth.json()["access_token"]
        client.headers["Authorization"] = "Bearer " + token
        # Disconnect after sending just the start of the JSON body.
        reader, writer = await asyncio.open_connection("127.0.0.1", 8000)
        headers = f"POST {path} HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nContent-Length: 22\r\n\r\n"
        writer.write(headers.encode() + b'{"dec')
        await writer.drain()
        writer.close()
        await writer.wait_closed()
        assert (await s.get(Approval, aid)).status == "waiting"

        # Simulate a proxy losing the entire success response before the client sees it.
        async def drop_response(reader, writer):
            await reader.readuntil(b"\r\n\r\n")
            await reader.readexactly(22)
            response = await client.post(path, json={"decision": "approve"})
            print("upstream decision", response.status_code)
            writer.close()
            await writer.wait_closed()

        async with await asyncio.start_server(drop_response, "127.0.0.1", 0) as proxy:
            port = proxy.sockets[0].getsockname()[1]
            reader, writer = await asyncio.open_connection("127.0.0.1", port)
            writer.write(headers.encode() + b'{"decision":"approve"}')
            await writer.drain()
            assert await asyncio.wait_for(reader.read(), 10) == b""
            writer.close()
            await writer.wait_closed()
        retried = await client.post(path, json={"decision": "approve"})
        print("retry", retried.status_code)
        assert retried.status_code == 409
    await verify_approval(ctx)


async def verify_approval(ctx):
    s = ctx.session
    order = (await sim.orders(s))[1]
    await s.refresh(order)
    assert order.status == "RECHECKING"
    row = await s.scalar(select(Approval).where(Approval.order_id == order.id))
    assert row.status == "decided" and row.decision == "approve"
    assert (
        await s.scalar(
            select(func.count())
            .select_from(AuditLog)
            .where(
                AuditLog.action == "approval_decision",
                AuditLog.entity_id == str(order.id),
                AuditLog.after["approval_id"].as_string() == str(row.id),
            )
        )
        == 1
    )


async def restored(ctx):
    import asyncpg

    from app.agents.order.documents import ensure_document

    src = sim.settings.database_url.replace("+asyncpg", "")
    dst = src.rsplit("/", 1)[0] + "/recovery_test"

    async def snapshot(url):
        conn = await asyncpg.connect(url)
        try:
            tables = await conn.fetch("select tablename from pg_tables where schemaname='public'")
            result = {}
            for (table,) in tables:
                assert table.isidentifier()
                result[
                    table
                ] = await conn.fetchval(f"""select md5(coalesce(string_agg(digest,'' order by digest),''))
                    from (select md5(row_to_json(t)::text) digest from "{table}" t) a""")
            return result
        finally:
            await conn.close()

    before, after = await asyncio.gather(snapshot(src), snapshot(dst))
    print("tables", len(before), "changed", [k for k in before if before[k] != after.get(k)])
    assert before == after
    from tempfile import TemporaryDirectory

    from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
    from sqlalchemy.orm import undefer

    engine = create_async_engine(dst.replace("postgresql:", "postgresql+asyncpg:"))
    with TemporaryDirectory() as docs:
        sim.settings.document_storage_path = docs
        async with AsyncSession(engine) as s:
            documents = list(
                await s.scalars(select(SourceDocument).options(undefer(SourceDocument.file_content)))
            )
            assert documents
            for doc in documents:
                path = await ensure_document(doc)
                assert path.read_bytes() == doc.file_content and doc.file_content.startswith(b"%PDF")
            print("restored PDFs", len(documents))
    await engine.dispose()


if __name__ == "__main__":
    sim.STAGES.update(
        verify_approval=verify_approval,
        restored=restored,
        approval=approval,
        setup=setup,
        issue=issue,
        worker=worker,
        week=week,
    )
    asyncio.run(sim.main(sys.argv[1]))
