"""A confirmed order loses its material: Material drafts the purchase, Planning checks the date, people are told."""

from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

from sqlalchemy import select

from app.agents.material.service import create_purchase_requests, material_status, reorder_low_stock
from app.models import (
    BomLine,
    Customer,
    Material,
    Notification,
    Order,
    OrderLine,
    Part,
    PurchaseRequest,
    StockHold,
    StockMovement,
    Supplier,
    SupplierItem,
    WorkflowRun,
)
from app.orchestrator import stock_watch, workflow


async def confirmed_order(session, number, *, stock, hold=10, due_in=30, material=None, state="CUSTOMER_REPLIED"):
    if material is None:
        material = Material(code=f"AL-{number}", name="Aluminium", unit="kg", unit_cost=Decimal("3"))
        supplier = Supplier(name="Metal Co")
        session.add_all([material, supplier])
        await session.flush()
        session.add(SupplierItem(supplier_id=supplier.id, material_id=material.id, lead_time_days=7, unit_price=4))
        session.add(StockMovement(material_id=material.id, quantity=stock, movement_type="receive"))
    customer = Customer(code=f"C-{number}", name="Acme")
    session.add(customer)
    await session.flush()
    part = Part(part_number=f"P-{number}", revision="A", customer_id=customer.id)
    order = Order(order_number=number, customer_id=customer.id, status=state,
                  due_date=date.today() + timedelta(days=due_in))
    session.add_all([part, order])
    await session.flush()
    session.add_all([
        BomLine(part_id=part.id, material_id=material.id, quantity_per_part=1, scrap_rate=0),
        OrderLine(order_id=order.id, line_number=1, part_id=part.id, quantity=10, unit_price=5),
        StockHold(order_id=order.id, material_id=material.id, quantity=hold, hold_type="firm"),
        WorkflowRun(order_id=order.id, state=state, attempts={}),
    ])
    await session.commit()
    return order, material


async def run_for(session, order):
    return await session.scalar(select(WorkflowRun).where(WorkflowRun.order_id == order.id)
                                .execution_options(populate_existing=True))


async def finish_task(session, order, action, data):
    """What handle_order_message does with a good result."""
    run = await run_for(session, order)
    assert run.attempts["task"]["action"] == action
    workflow.clear(run)
    await workflow.apply_result(session, order, run, action, data)
    await session.commit()
    return run


async def test_lost_stock_goes_from_material_to_planning_to_people(db_session, users):
    order, material = await confirmed_order(db_session, "SO-LOST", stock=4)
    await stock_watch.advance()
    result = await create_purchase_requests(db_session, order.id)
    await db_session.commit()
    purchase = await db_session.get(PurchaseRequest, result.purchase_request_ids[0])
    assert purchase.quantity == 6 and purchase.status == "draft"

    run = await finish_task(db_session, order, "create_purchase_requests", result.model_dump(mode="json"))
    assert run.attempts["task"]["agent"] == "planning" and run.state == "CUSTOMER_REPLIED"
    finish = order.due_date + timedelta(days=3)
    run = await finish_task(db_session, order, "estimate_finish", {"finish_date": finish.isoformat(), "plan_holds": False})
    assert run.state == order.status == "CUSTOMER_REPLIED" and not run.attempts["task"]

    notes = list(await db_session.scalars(select(Notification).where(Notification.kind == "material_lost")))
    assert notes and len({note.user_id for note in notes}) == len(notes)
    assert "AL-SO-LOST (needs 10 kg, has 4)" in notes[0].body
    assert f"later than the agreed {order.due_date:%d %b %Y}" in notes[0].body and notes[0].severity == "warning"

    await stock_watch.advance()  # already dealt with: nothing starts again
    assert not (await run_for(db_session, order)).attempts["task"]


async def test_cancelled_purchase_is_not_drafted_again(db_session, users):
    order, material = await confirmed_order(db_session, "SO-CANCEL", stock=0)
    db_session.add(PurchaseRequest(order_id=order.id, material_id=material.id, quantity=10, status="cancelled"))
    await db_session.commit()
    await stock_watch.advance()
    assert not (await run_for(db_session, order)).attempts.get("task")


async def test_a_failed_date_check_never_fails_the_order(db_session, users):
    order, _ = await confirmed_order(db_session, "SO-SAFE", stock=0)
    await stock_watch.advance()
    run = await run_for(db_session, order)
    await workflow.fail(db_session, order, run, "estimate_finish timed out")
    await db_session.commit()
    assert run.state == "CUSTOMER_REPLIED" and not run.attempts["task"]
    note = await db_session.scalar(select(Notification).where(Notification.kind == "material_lost").limit(1))
    assert "not known yet" in note.body


async def test_the_first_order_in_line_keeps_the_stock_that_is_left(db_session, users):
    first, material = await confirmed_order(db_session, "SO-FIRST", stock=10, due_in=10)
    second, _ = await confirmed_order(db_session, "SO-SECOND", stock=0, due_in=40, material=material)
    assert [need.short for need in (await material_status(db_session, first.id)).needs] == [0]
    assert [need.short for need in (await material_status(db_session, second.id)).needs] == [10]
    await stock_watch.advance()
    assert not (await run_for(db_session, first)).attempts.get("task")
    assert (await run_for(db_session, second)).attempts["task"]["action"] == "create_purchase_requests"


async def test_a_second_loss_orders_only_what_is_still_missing(db_session, users, client, auth_headers):
    order, material = await confirmed_order(db_session, "SO-TWICE", stock=4)
    await create_purchase_requests(db_session, order.id)
    db_session.add(StockMovement(material_id=material.id, quantity=-3, movement_type="scrap"))
    await db_session.commit()
    await create_purchase_requests(db_session, order.id)
    await db_session.commit()
    rows = (await client.get(f"/api/purchase-requests?order_id={order.id}", headers=auth_headers("store"))).json()
    assert sorted(Decimal(row["quantity"]) for row in rows) == [3, 6]
    reason = next(row["reason"] for row in rows if Decimal(row["quantity"]) == 3)
    assert reason["kind"] == "order" and reason["lead_time_days"] == 7
    assert [Decimal(reason[key]) for key in ("needed", "stock", "usable", "already_ordered")] == [10, 1, 1, 6]


async def test_low_stock_is_drafted_once_with_its_reason(db_session, users, client, auth_headers):
    material = Material(code="LOW-01", name="Steel", unit="m", unit_cost=1, min_stock=Decimal(20))
    fine = Material(code="FINE-01", name="Steel", unit="m", unit_cost=1, min_stock=Decimal(5))
    db_session.add_all([material, fine])
    await db_session.flush()
    db_session.add_all([StockMovement(material_id=row.id, quantity=8, movement_type="receive") for row in (material, fine)])
    await db_session.commit()

    draft, = await reorder_low_stock(db_session)
    await db_session.commit()
    assert draft.material_id == material.id and draft.quantity == 12 and draft.order_id is None
    assert await reorder_low_stock(db_session) == []
    row, = (await client.get("/api/purchase-requests", headers=auth_headers("store"))).json()
    assert row["made_by"] == "Ping" and row["reason"]["kind"] == "low_stock"
    note = await db_session.scalar(select(Notification).where(Notification.kind == "purchase_drafted").limit(1))
    assert note.body == "Below minimum: LOW-01 has 8 free, minimum 20 m."

    draft.status = "cancelled"  # a person said no: leave it alone for a week
    await db_session.commit()
    assert await reorder_low_stock(db_session) == []


async def test_purchases_made_by_people_show_no_agent_reason(db_session, users, client, auth_headers):
    material = Material(code="HAND-01", name="Steel", unit="m", unit_cost=1)
    db_session.add(material)
    await db_session.commit()
    made = await client.post("/api/purchase-requests", headers=auth_headers("store"),
                             json={"material_id": str(material.id), "quantity": "5"})
    assert made.status_code == 201 and made.json()["reason"] is None


async def test_track_record_counts_what_really_happened(db_session, users, client, auth_headers):
    from app.models import Approval, PlanOption

    order, _ = await confirmed_order(db_session, "SO-DONE", stock=10, state="COMPLETED")
    order.completed_at = datetime.now(UTC)
    late, _ = await confirmed_order(db_session, "SO-DONE-LATE", stock=10, state="COMPLETED")
    late.completed_at = datetime.now(UTC)
    today = date.today()
    options = [
        PlanOption(order_id=order.id, option_type="delay", finish_date=today + timedelta(days=2), status="chosen",
                   is_recommended=True),
        PlanOption(order_id=late.id, option_type="delay", finish_date=today - timedelta(days=3), status="chosen"),
    ]
    db_session.add_all(options)
    await db_session.flush()
    db_session.add_all([
        Approval(order_id=order.id, status="decided", decision="approve", chosen_option_id=options[0].id,
                 decided_at=datetime.now(UTC)),
        Approval(order_id=late.id, status="decided", decision="reject", reject_reason="replan",
                 decided_at=datetime.now(UTC)),
    ])
    await db_session.commit()
    body = (await client.get("/api/dashboard/ai-impact", headers=auth_headers("manager"))).json()
    assert body["track_record"] == {"finish_dates": [1, 2], "plans_followed": [1, 2], "po_fields": [0, 0]}


async def test_estimate_finish_keeps_the_plan_when_material_is_back_in_time(db_session):
    from app.agents.planning.service import estimate_finish
    from app.models import Machine, ScheduleSlot

    order, _ = await confirmed_order(db_session, "SO-HOLDS", stock=0)
    machine = Machine(code="M-1", name="Mill", machine_type="cnc_mill")
    db_session.add(machine)
    await db_session.flush()
    start = datetime.now(UTC) + timedelta(days=12)
    db_session.add(ScheduleSlot(order_id=order.id, machine_id=machine.id, routing_step=1, quantity=10,
                                start_at=start, end_at=start + timedelta(hours=2), status="locked"))
    await db_session.commit()
    result = await estimate_finish(db_session, order.id, date.today() + timedelta(days=7))
    assert result.plan_holds and result.finish_date >= start.date()
    late = await estimate_finish(db_session, order.id, date.today() + timedelta(days=20))
    assert not late.plan_holds
