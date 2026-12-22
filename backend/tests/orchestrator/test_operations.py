import asyncio
import json
import uuid
from datetime import UTC, datetime, timedelta
from decimal import Decimal

import pytest
from sqlalchemy import func, select

from app.agents.maintenance import scan
from app.agents.monitoring import expected_end
from app.agents.monitoring import handle as monitor
from app.api.dashboard import kpi_tiles, local_date
from app.api.ws import project_event
from app.core.audit import write_audit
from app.core.security import create_access_token
from app.models import (
    Approval,
    ExtractedField,
    LlmCall,
    Machine,
    MachineEvent,
    Order,
    OrderLine,
    ScheduleSlot,
    WorkflowRun,
)
from app.orchestrator.outbox import drain_events
from app.orchestrator.workflow import tick
from app.schemas.envelope import Envelope

from .test_workflow import make_order, tasks


async def test_chat_refuses_mutation(client, auth_headers, fake_ai, db_session):
    fake_ai.add_response(
        tool_uses=[{"id": "refused", "name": "approve", "input": {}}], stop_reason="tool_use"
    )
    fake_ai.add_response(text="I cannot approve an order from chat.")
    response = await client.post(
        "/api/chat", headers=auth_headers("manager"), json={"message": "Approve it now"}
    )
    assert response.status_code == 200 and "cannot approve" in response.text
    assert all(tool["function"]["name"] != "approve" for tool in fake_ai.requests[0]["tools"])
    tool_reply = fake_ai.requests[1]["messages"][-1]
    assert tool_reply["role"] == "tool" and tool_reply["tool_call_id"] == "refused"
    assert "error" in json.loads(tool_reply["content"])
    assert await db_session.scalar(select(func.count()).select_from(Approval)) == 0
    assert await db_session.scalar(select(func.count()).select_from(LlmCall)) == 2


async def test_chat_finds_machine_by_code(client, auth_headers, fake_ai, db_session):
    machine = Machine(code="QC-02", name="QC Station 2", machine_type="qc_station", status="idle")
    db_session.add(machine)
    await db_session.commit()
    fake_ai.add_response(
        tool_uses=[{"id": "list", "name": "list_machines", "input": {}}], stop_reason="tool_use"
    )
    fake_ai.add_response(
        tool_uses=[{"id": "one", "name": "get_machine_overview", "input": {"machine_code": "qc-02"}}],
        stop_reason="tool_use",
    )
    fake_ai.add_response(text="QC-02 is idle.")
    response = await client.post(
        "/api/chat", headers=auth_headers("manager"), json={"message": "Status of QC-02?"}
    )
    assert response.status_code == 200 and "QC-02 is idle." in response.text
    listed = json.loads(fake_ai.requests[1]["messages"][-1]["content"])
    assert any(row["code"] == "QC-02" and row["status"] == "idle" for row in listed)
    overview = json.loads(fake_ai.requests[2]["messages"][-1]["content"])
    assert "error" not in overview


async def test_chat_unknown_machine_code_and_last_round(client, auth_headers, fake_ai):
    from app.api.chat import MAX_ROUNDS

    # The model repeats the same failing lookup; the loop must stop early and force a tool-free answer.
    for index in range(2):
        fake_ai.add_response(
            text="",
            tool_uses=[{"id": f"call{index}", "name": "get_machine_overview", "input": {"machine_code": "NOPE-9"}}],
            stop_reason="tool_use",
        )
    fake_ai.add_response(text="Partial answer.", stop_reason="end_turn")
    response = await client.post("/api/chat", headers=auth_headers("manager"), json={"message": "NOPE-9?"})
    assert "No machine with code NOPE-9" in fake_ai.requests[1]["messages"][-1]["content"]
    # Final round forbids tools through the API, not through text impersonating the user (W7).
    assert fake_ai.requests[-1]["tool_choice"] == "none"
    assert "Do not call more tools" not in json.dumps(fake_ai.requests[-1]["messages"])
    assert len(fake_ai.requests) == 3 < MAX_ROUNDS and "Partial answer." in response.text


def test_ws_role_and_notification_recipients():
    store, manager = uuid.uuid4(), uuid.uuid4()
    envelope = {
        "order_id": str(uuid.uuid4()),
        "action": "plan_order",
        "notes": "Margin 30",
        "payload": {"options": [{"unit_price": 99}]},
        "cost_usd": 0.6,
    }
    projected = project_event("event.agent_message", envelope, store, "store")
    assert projected["type"] == "agent_message"
    assert projected["data"]["payload"] == {} and projected["data"]["notes"] is None
    assert (
        project_event("event.agent_message", envelope, manager, "manager")["data"]["payload"]
        == envelope["payload"]
    )
    notification = {"payload": {"user_ids": [str(manager)], "title": "New approval"}}
    assert project_event("event.notification", notification, store, "store") is None
    copy = {**notification, "action": "event.notification"}
    assert project_event("event.agent_message", copy, uuid.uuid4(), "manager") is None
    assert (
        project_event("event.notification", notification, manager, "manager")["data"]["title"]
        == "New approval"
    )


@pytest.mark.parametrize("legacy", [True, False])
async def test_desktop_websocket_route(users, fake_broker, legacy):
    from app.main import create_app

    application = create_app()
    inbox, outgoing = asyncio.Queue(), asyncio.Queue()
    fake_broker.deliver = True
    token = create_access_token(users["store"].id, "store")
    scope = {
        "type": "websocket",
        "path": "/ws",
        "root_path": "",
        "scheme": "ws",
        "headers": [],
        "query_string": f"token={token}".encode() if legacy else b"",
        "subprotocols": [] if legacy else ["factory-v1", f"bearer.{token}"],
    }
    await inbox.put({"type": "websocket.connect"})
    async with application.router.lifespan_context(application):
        connection = asyncio.create_task(application(scope, inbox.get, outgoing.put))
        try:
            accepted = await asyncio.wait_for(outgoing.get(), 2)
            assert accepted["type"] == "websocket.accept"
            assert accepted.get("subprotocol") == (None if legacy else "factory-v1")
            await fake_broker.publish("event.agent_message", b'{"payload":{"unit_price":1000}}')
            frame = await asyncio.wait_for(outgoing.get(), 2)
            assert json.loads(frame["text"])["data"]["payload"] == {}
            await inbox.put({"type": "websocket.disconnect", "code": 1000})
            await asyncio.wait_for(connection, 2)
        finally:
            connection.cancel()
            await asyncio.gather(connection, return_exceptions=True)
    assert not fake_broker.consumers


async def test_kpis_match_database_rows(db_session, users, client, auth_headers):
    now = datetime.now(UTC)
    today = local_date(now)
    good = Order(
        order_number="SO-ON-TIME", due_date=today, completed_at=now, created_at=now - timedelta(hours=6)
    )
    late = Order(order_number="SO-LATE", due_date=today - timedelta(days=1), completed_at=now)
    db_session.add_all([good, late])
    await db_session.flush()
    db_session.add_all(
        [
            Approval(
                order_id=good.id, status="decided", decided_at=now - timedelta(hours=2), decision="approve"
            ),
            Approval(order_id=late.id, status="waiting", created_at=now - timedelta(hours=3)),
            ExtractedField(order_id=good.id, field_name="qty", value="100", confidence=Decimal("0.99")),
            ExtractedField(
                order_id=good.id,
                field_name="date",
                value="20",
                confidence=Decimal("0.33"),
                corrected_by=users["sales"].id,
            ),
            LlmCall(purpose="orchestrator", model="fake", order_id=good.id, cost_usd=Decimal("0.6")),
            LlmCall(purpose="extraction", model="fake", order_id=late.id, cost_usd=Decimal("0.2")),
            WorkflowRun(order_id=late.id, state="FAILED"),
        ]
    )
    await db_session.commit()
    result = {tile.key: tile.value for tile in await kpi_tiles(db_session, users["manager"], now=now)}
    assert {
        key: result[key]
        for key in (
            "on_time_rate",
            "po_to_approval",
            "pending_approvals",
            "oldest_waiting",
            "extraction_accuracy",
            "llm_cost_per_order",
            "failed_workflows",
        )
    } == {
        "on_time_rate": 50,
        "po_to_approval": 4,
        "pending_approvals": 1,
        "oldest_waiting": 3,
        "extraction_accuracy": 50,
        "llm_cost_per_order": 0.4,
        "failed_workflows": 1,
    }
    assert (
        await client.get("/api/dashboard/charts/planned_vs_actual", headers=auth_headers("manager"))
    ).status_code == 200
    assert (
        await client.get("/api/dashboard/charts/llm_cost_daily", headers=auth_headers("store"))
    ).status_code == 403


async def test_finished_machines_ask_for_a_final_check(db_session, fake_broker, client, auth_headers):
    """The machine count includes bad parts, so reaching the quantity never completes an order by itself."""
    order = await make_order(db_session, status="IN_PRODUCTION")
    machine = Machine(code="QC-1", machine_type="mill", name="Mill")
    db_session.add(machine)
    await db_session.flush()
    now = datetime.now(UTC)
    db_session.add_all(
        [
            OrderLine(order_id=order.id, line_number=1, quantity=100),
            WorkflowRun(order_id=order.id, state="IN_PRODUCTION"),
            ScheduleSlot(
                order_id=order.id,
                machine_id=machine.id,
                routing_step=1,
                quantity=100,
                start_at=now - timedelta(hours=2),
                end_at=now - timedelta(hours=1),
                status="done",
            ),
        ]
    )
    await db_session.commit()
    await tick()
    assert not tasks(fake_broker, "verify_completion")
    assert not tasks(fake_broker, "close_order")
    await db_session.refresh(order)
    assert order.status == "FINAL_CHECK" and order.completed_at is None
    response = await client.post(
        "/api/qc/records", headers=auth_headers("admin"), json={"order_id": str(order.id), "check_name": "x", "result": "pass"}
    )
    assert response.status_code in (404, 405)


async def test_monitoring_and_maintenance(db_session, fake_broker, client, auth_headers):
    now = datetime.now(UTC)
    order = await make_order(db_session, status="IN_PRODUCTION")
    machine = Machine(code="MILL-42", name="Mill", machine_type="mill")
    db_session.add(machine)
    await db_session.flush()
    db_session.add(
        ScheduleSlot(
            order_id=order.id,
            machine_id=machine.id,
            routing_step=1,
            quantity=120,
            start_at=now - timedelta(hours=1),
            end_at=now + timedelta(hours=1),
            status="locked",
        )
    )
    await db_session.commit()
    raw = Envelope(
        type="event",
        from_agent="simulator",
        action="event.machine.raw",
        payload={
            "machine_id": str(machine.id),
            "kind": "count",
            "value": "10",
            "at": now.isoformat(),
        },
    )
    await monitor(raw)
    await monitor(raw)
    response = await client.post(
        f"/api/machines/{machine.id}/breakdown",
        headers=auth_headers("planner"),
        json={"note": "Spindle stopped", "expected_hours": 2},
    )
    assert response.status_code == 202, response.text
    await scan()
    await scan()
    await drain_events()
    down = Envelope.model_validate_json(fake_broker.published_to("event.machine.raw")[0].body)
    await monitor(down)
    await drain_events()
    assert len(fake_broker.published_to("event.order.behind_schedule")) == 1
    assert len(fake_broker.published_to("event.machine.unavailable")) == 1
    assert len(fake_broker.published_to("event.machine.status_changed")) == 1
    assert await db_session.scalar(select(func.count()).select_from(MachineEvent)) == 2
    result = await client.get("/api/floor", headers=auth_headers("planner"))
    assert result.status_code == 200, result.text
    assert result.json()["machines"][0]["part_count"] == 10


async def test_history_and_order_replay(db_session, client, auth_headers, users):
    from app.messaging import publish_event

    order = await make_order(db_session)
    await write_audit(
        db_session,
        users["sales"],
        "correct_fields",
        "order",
        order.id,
        before={"quantity": 50},
        after={"quantity": 75},
    )
    await db_session.commit()
    await publish_event("event.order.fields_corrected", {"order_id": order.id})
    manager = auth_headers("manager")
    today = local_date(datetime.now(UTC)).isoformat()
    response = await client.get(
        "/api/history",
        headers=manager,
        params={"actor": "Test Sales", "q": "quantity", "from": today, "to": today},
    )
    assert response.status_code == 200, response.text
    assert response.json()["total"] == 1
    exported = await client.get("/api/history/export.csv", headers=manager, params={"q": "quantity"})
    assert exported.status_code == 200 and "correct_fields" in exported.text
    replay = await client.get(f"/api/orders/{order.id}/messages", headers=manager)
    assert replay.status_code == 200 and replay.json()["total"] == 1
    timeline = await client.get(f"/api/orders/{order.id}/timeline", headers=manager)
    assert timeline.status_code == 200
    assert [entry["kind"] for entry in timeline.json()] == ["document", "human_action", "agent_message"]
    stats = await client.get("/api/agents", headers=manager)
    assert stats.status_code == 200 and len(stats.json()) == 8  # quality retired, plc adapter added


@pytest.mark.parametrize("mode,available", [("demo", True), ("production", False)])
async def test_simulator_agent_is_available_only_in_demo(client, auth_headers, monkeypatch, mode, available):
    from app.core.config import get_settings
    from app.messaging import publish_event

    monkeypatch.setattr(get_settings(), "app_mode", mode)
    event = await publish_event(
        "event.machine.raw",
        {"machine_id": str(uuid.uuid4()), "kind": "status", "value": "idle", "at": datetime.now(UTC).isoformat()},
        from_agent="simulator",
    )
    headers = auth_headers("manager")
    listing = await client.get("/api/agents", headers=headers)
    assert listing.status_code == 200
    assert any(row["name"] == "simulator" for row in listing.json()) is available
    summary = await client.get("/api/agents/simulator", headers=headers)
    messages = await client.get("/api/agents/simulator/messages?limit=50", headers=headers)
    if available:
        assert summary.status_code == 200, summary.text
        assert summary.json()["name"] == "simulator"
        assert summary.json()["uses_llm"] is False
        assert datetime.fromisoformat(summary.json()["last_seen"]) == event.sent_at
        assert messages.status_code == 200, messages.text
        assert messages.json()["total"] == 1
        assert messages.json()["items"][0]["message_id"] == str(event.message_id)
    else:
        assert summary.status_code == messages.status_code == 404


def test_expected_end_follows_the_pace_with_a_cap():
    start = datetime(2027, 1, 4, 8, tzinfo=UTC)
    slot = ScheduleSlot(quantity=100, start_at=start, end_at=start + timedelta(hours=4))
    # 40 of 100 after 2 hours: 5 hours at this pace, so one hour late.
    assert expected_end(slot, 40, start + timedelta(hours=2), 24) == start + timedelta(hours=5)
    # No parts yet: planned end plus the delay already seen.
    assert expected_end(slot, 0, start + timedelta(hours=1), 60) == start + timedelta(hours=5)
    # 1 part after 2 hours would mean 200 hours. Capped at twice the planned time.
    assert expected_end(slot, 1, start + timedelta(hours=2), 118) == start + timedelta(hours=8)


async def test_chat_lists_all_materials_and_respects_permissions(db_session, users):
    from app.api.chat import read_tool
    from app.core.permissions import load_capabilities
    from app.models import Material

    db_session.add_all([
        Material(code="AL-5052", name="Sheet 1.5mm", unit="sheet", min_stock=10, unit_cost=150),
        Material(code="SS-304", name="Rod 16mm", unit="m", min_stock=5, unit_cost=40),
    ])
    await db_session.commit()
    manager = await load_capabilities(db_session, users["manager"])
    store = await load_capabilities(db_session, users["store"])
    sales = await load_capabilities(db_session, users["sales"])

    rows = await read_tool("list_materials", {}, None, manager, None)
    assert [row.code for row in rows] == ["AL-5052", "SS-304"]
    assert rows[0].unit_cost == 150

    store_rows = await read_tool("list_materials", {}, None, store, None)
    assert [row.code for row in store_rows] == ["AL-5052", "SS-304"]
    assert store_rows[0].unit_cost is None

    denied = await read_tool("list_materials", {}, None, sales, None)
    assert denied == {"error": "Your department cannot see this information."}


async def test_chat_lists_workspace_records_with_permissions(db_session, users):
    from app.api.chat import read_tool
    from app.core.permissions import load_capabilities
    from app.models import Approval, AuditLog, Customer, Material, Order, Part, PurchaseRequest, Quotation

    customer = Customer(code="CUST-1", name="Acme Co", email="buyer@acme.invalid")
    material = Material(code="BR-360", name="Brass Rod", unit="m", min_stock=5, unit_cost=20)
    db_session.add_all([customer, material])
    await db_session.flush()
    part = Part(part_number="P-100", revision="A", description="Shaft", customer_id=customer.id)
    order = Order(order_number="SO-LIST-1", customer_id=customer.id, status="WAITING_APPROVAL")
    db_session.add_all([part, order])
    await db_session.flush()
    db_session.add_all([
        Approval(order_id=order.id, approval_type="order", status="waiting"),
        Quotation(quote_number="Q-1", customer_id=customer.id, part_id=part.id, quantity=10, unit_price=50, status="open"),
        PurchaseRequest(material_id=material.id, order_id=order.id, quantity=25, status="draft"),
        AuditLog(action="create", entity="order", entity_id=str(order.id)),
    ])
    await db_session.commit()

    manager = await load_capabilities(db_session, users["manager"])
    store = await load_capabilities(db_session, users["store"])
    sales = await load_capabilities(db_session, users["sales"])

    orders_page = await read_tool("list_orders", {"status": "WAITING_APPROVAL"}, None, manager, None)
    assert [item.order_number for item in orders_page.items] == ["SO-LIST-1"]
    assert len(await read_tool("list_approvals", {}, None, manager, None)) == 1
    assert [q.quote_number for q in await read_tool("list_quotations", {}, None, manager, None)] == ["Q-1"]
    assert len(await read_tool("list_purchase_requests", {}, None, manager, None)) == 1
    assert [c.code for c in await read_tool("list_customers", {}, None, manager, None)] == ["CUST-1"]
    assert [p.part_number for p in await read_tool("list_parts", {}, None, manager, None)] == ["P-100"]
    assert isinstance(await read_tool("list_attention", {}, None, manager, None), list)
    hist = await read_tool("list_audit_history", {"entity": "order"}, None, manager, None)
    assert hist["total"] == 1 and len(hist["items"]) == 1

    # Permission boundaries enforced per tool (including prices.view on quotations).
    assert "error" in await read_tool("list_quotations", {}, None, store, None)
    assert "error" in await read_tool("list_orders", {}, None, store, None)
    assert "error" in await read_tool("list_approvals", {}, None, store, None)
    assert "error" in await read_tool("list_purchase_requests", {}, None, sales, None)
    assert "error" in await read_tool("list_audit_history", {}, None, sales, None)

async def test_ping_get_order_carries_progress_and_stage_guidance(client, auth_headers, fake_ai, db_session):
    order = await make_order(db_session, status='RECHECKING')
    db_session.add(WorkflowRun(order_id=order.id,state='RECHECKING',attempts={
        'task':{'agent':'planning','action':'lock_plan','attempt':1}},next_timeout_at=datetime.now(UTC)+timedelta(minutes=2)))
    await db_session.commit()
    fake_ai.add_response(tool_uses=[{'id':'order','name':'get_order','input':{'order_id':str(order.id)}}],stop_reason='tool_use')
    fake_ai.add_response(text='Background processing is locking the approved schedule.')
    response = await client.post('/api/chat',headers=auth_headers('manager'),json={'message':'What is blocking this order?','order_id':str(order.id)})
    assert response.status_code==200, response.text
    tool = json.loads(fake_ai.requests[1]['messages'][-1]['content'])
    progress = tool['progress']
    assert progress['task']['action']=='lock_plan' and progress['current_stage']=='schedule'
    assert 'background_processing' in {block['code'] for block in progress['blockers']}
    assert 'approve_plan' not in {action['code'] for action in progress['actions']}
    prompt = fake_ai.requests[0]['messages'][0]['content']
    assert 'never name roles or actions not listed' in prompt
    assert '/orders/{id}?stage=<key>' in prompt
