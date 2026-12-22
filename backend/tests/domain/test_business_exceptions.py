"""Operational exceptions through the real service and API boundaries."""

import asyncio
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from uuid import uuid4

import pytest
from sqlalchemy import func, select

from app.agents import monitoring
from app.agents.material import service as stock
from app.agents.order.customer import draft_customer_reply
from app.agents.planning import service as planner
from app.models import (
    AuditLog,
    CustomerMessage,
    Machine,
    MachineEvent,
    Notification,
    OrderLine,
    PurchaseRequest,
    ScheduleSlot,
    StockHold,
    StockMovement,
    WorkflowRun,
)
from app.orchestrator import workflow
from app.schemas.contracts import MachineRaw
from tests.domain.test_audit_fixes import FILES, extract_po
from tests.domain.test_material import set_bom
from tests.domain.test_planning import MONDAY, options
from tests.domain.test_purchase_tracking import add_supplier


async def test_customer_reduction_after_start(db_session, make_order, fake_ai, fake_broker):
    old = await make_order(50, status="IN_PRODUCTION", po_number="PO-100")
    old.po_revision = "A"
    await db_session.commit()
    _, result = await extract_po(fake_ai, "B")  # Revision B requests only ten.
    assert "po_number" in result.fields_needing_check
    assert not fake_broker.published_to("event.order.revised")
    assert await db_session.scalar(select(OrderLine.quantity).where(OrderLine.order_id == old.id)) == 50


async def test_drawing_change_after_confirmation(db_session, make_order, client, auth_headers):
    order = await make_order(status="CONFIRMED")
    db_session.add(WorkflowRun(order_id=order.id, state=order.status, attempts={}))
    await db_session.commit()
    response = await client.post(
        f"/api/orders/{order.id}/design/drawings",
        headers=auth_headers("planner"),
        files={"file": ("revB.pdf", FILES[0].read_bytes(), "application/pdf")},
    )
    assert response.status_code == 409


async def sent_purchase(db_session, catalog, order):
    supplier = await add_supplier(db_session, catalog)
    row = PurchaseRequest(
        order_id=order.id,
        material_id=catalog.material.id,
        supplier_id=supplier.id,
        quantity=10,
        status="sent",
    )
    db_session.add(row)
    await db_session.commit()
    return row


async def test_wrong_delivery_and_overdelivery(db_session, make_order, catalog, client, auth_headers):
    order = await make_order(status="MATERIALS_WAITING")
    row = await sent_purchase(db_session, catalog, order)
    url = f"/api/purchase-requests/{row.id}/receive"
    for data in ({"material_id": str(uuid4()), "quantity": 10}, {"quantity": 100}):
        response = await client.post(url, headers=auth_headers("store"), json=data)
        assert response.status_code in (409, 422)
    await db_session.refresh(row)
    assert row.status == "sent"
    assert not await db_session.scalar(select(StockMovement.id))
    assert (
        await client.post(
            url, headers=auth_headers("store"), json={"material_id": str(catalog.material.id), "quantity": 10}
        )
    ).status_code == 200


async def active_job(db_session, make_order):
    order = await make_order(status="IN_PRODUCTION")
    m = Machine(code="M1", name="Mill", machine_type="milling")
    db_session.add(m)
    await db_session.flush()
    now = datetime.now(UTC)
    db_session.add_all(
        [
            WorkflowRun(order_id=order.id, state=order.status, attempts={}),
            ScheduleSlot(
                order_id=order.id,
                machine_id=m.id,
                quantity=10,
                routing_step=1,
                start_at=now - timedelta(hours=1),
                end_at=now + timedelta(hours=1),
                status="locked",
            ),
        ]
    )
    await db_session.commit()
    return order, m


async def test_mistyped_count(db_session, make_order, client, auth_headers):
    order, machine = await active_job(db_session, make_order)
    for qty in (-1, 100, True):
        response = await client.post(
            f"/api/machines/{machine.id}/output",
            headers=auth_headers("manager"),
            json={"order_id": str(order.id), "count": qty},
        )
        assert response.status_code == 422, response.text
    assert not await db_session.scalar(select(AuditLog.id).where(AuditLog.action == "submit_machine_count"))


async def test_rejected_parts_need_rework(db_session, make_order, client, auth_headers):
    order, machine = await active_job(db_session, make_order)
    response = await client.post(
        f"/api/machines/{machine.id}/output",
        headers=auth_headers("manager"),
        json={"order_id": str(order.id), "count": 10, "rejected_count": 2},
    )
    assert response.status_code == 202
    logged = await db_session.scalar(select(AuditLog).where(AuditLog.action == "submit_machine_count"))
    assert logged.after["value"] == 8 and logged.after["rejected_count"] == 2
    run = await workflow.find_run(db_session, order.id)
    for count in (8, 10):
        if count == 10:
            replacement = await client.post(
                f"/api/machines/{machine.id}/output",
                headers=auth_headers("manager"),
                json={"order_id": str(order.id), "count": 12, "rejected_count": 2},
            )
            assert replacement.status_code == 202
        message = await db_session.scalar(
            select(AuditLog)
            .where(AuditLog.action == "event.machine.raw")
            .order_by(AuditLog.created_at.desc())
        )
        raw = MachineRaw.model_validate(message.after)
        assert int(raw.value) == count
        await monitoring.apply_reading(db_session, raw, message.id)
        await db_session.flush()
        assert (await db_session.get(MachineEvent, message.id)).order_id == order.id
        await workflow.production_progress(db_session, order, run, raw.at)
        assert order.status == ("FINAL_CHECK" if count == 10 else "IN_PRODUCTION")
        await db_session.commit()


async def test_partial_delivery_quantities(capacity, make_order, db_session):
    await capacity(cycle_seconds=1800)
    order = await make_order(10, due_date=MONDAY)
    proposed = await options(db_session, await planner.plan_order(db_session, order.id, MONDAY))
    split = proposed["split"]
    await draft_customer_reply(db_session, order.id, split.id)
    draft = await db_session.scalar(select(CustomerMessage.draft_text))
    assert "deliver 8 by" in draft and "remaining 2 by" in draft
    assert sum(x.quantity for x in await planner.option_slots(db_session, split.id)) == 10


async def test_cycle_count_shortage_prevents_issue(
    catalog, make_order, db_session, make_stock, client, auth_headers
):
    await set_bom(db_session, catalog)
    order = await make_order()
    await make_stock(10)
    await stock.check_and_hold(db_session, order.id)
    await stock.confirm_holds(db_session, order.id)
    await db_session.commit()
    headers = auth_headers("store")
    body = {"material_id": str(catalog.material.id)}
    assert (
        await client.post("/api/cycle-counts", headers=headers, json=body | {"counted_quantity": 4})
    ).status_code == 201
    assert not (await stock.recheck_holds(db_session, order.id)).valid
    response = await client.post(
        "/api/stock-movements",
        headers=headers,
        json=body | {"order_id": str(order.id), "movement_type": "issue", "quantity": 10},
    )
    assert response.status_code == 409
    assert await db_session.scalar(select(StockHold.quantity)) == 10


async def test_two_store_clerks_issue_same_stock(catalog, db_session, make_stock, client, auth_headers):
    await make_stock(10)
    body = {"material_id": str(catalog.material.id), "movement_type": "issue", "quantity": 8}
    responses = await asyncio.gather(
        *(client.post("/api/stock-movements", headers=auth_headers("store"), json=body) for _ in range(2))
    )
    assert sorted(r.status_code for r in responses) == [201, 409]
    assert await db_session.scalar(select(func.sum(StockMovement.quantity))) == 2


async def test_material_price_jump(capacity, catalog, make_order, db_session):
    await set_bom(db_session, catalog)
    await capacity(cycle_seconds=60)
    order = await make_order(due_date=MONDAY)
    chosen = (await planner.plan_order(db_session, order.id, MONDAY)).recommended_option_id
    await db_session.commit()
    assert (await planner.recheck_plan(db_session, order.id, chosen)).valid
    catalog.material.unit_cost = Decimal("100")
    await db_session.commit()
    check = await planner.recheck_plan(db_session, order.id, chosen)
    assert not check.valid
    with pytest.raises(ValueError):
        await planner.lock_plan(db_session, order.id, chosen)
    revised = await planner.plan_order(db_session, order.id, MONDAY)
    assert (await options(db_session, revised))["as_requested"].margin == -750


@pytest.mark.parametrize("received", [False, True])
async def test_cancel_after_purchasing(db_session, make_order, catalog, client, auth_headers, received):
    order = await make_order(status="MATERIALS_WAITING")
    db_session.add(WorkflowRun(order_id=order.id, state=order.status, attempts={}))
    row = await sent_purchase(db_session, catalog, order)
    if received:
        receipt = await client.post(
            f"/api/purchase-requests/{row.id}/receive", headers=auth_headers("store"), json={}
        )
        assert receipt.status_code == 200
    response = await client.post(
        f"/api/orders/{order.id}/cancel",
        headers=auth_headers("manager"),
        json={"reason": "Customer cancellation"},
    )
    assert response.status_code == 200
    await db_session.refresh(row)
    assert row.status == ("received" if received else "sent")
    if received:
        assert await db_session.scalar(select(StockMovement.quantity)) == 10
    assert await db_session.scalar(
        select(Notification.id).where(Notification.kind == "purchase_review_required")
    )
    blocked = await client.post(
        "/api/stock-movements",
        headers=auth_headers("store"),
        json={
            "material_id": str(row.material_id),
            "movement_type": "issue",
            "quantity": 1,
            "order_id": str(order.id),
        },
    )
    assert blocked.status_code == 409


async def test_sales_cancel_while_store_orders_material(
    db_session, make_order, catalog, client, auth_headers
):
    order = await make_order(status="MATERIALS_WAITING")
    supplier = await add_supplier(db_session, catalog)
    db_session.add(WorkflowRun(order_id=order.id, state=order.status, attempts={}))
    await db_session.commit()
    payload = {
        "order_id": str(order.id),
        "material_id": str(catalog.material.id),
        "quantity": 10,
        "supplier_id": str(supplier.id),
        "send": True,
    }
    cancelled, bought = await asyncio.gather(
        client.post(
            f"/api/orders/{order.id}/cancel", headers=auth_headers("sales"), json={"reason": "PO withdrawn"}
        ),
        client.post("/api/purchase-requests", headers=auth_headers("store"), json=payload),
    )
    assert cancelled.status_code == 200
    assert bought.status_code in (201, 409), bought.text
    purchase = await db_session.scalar(select(PurchaseRequest).where(PurchaseRequest.order_id == order.id))
    if bought.status_code == 201:
        assert purchase.status == "sent"
        assert await db_session.scalar(
            select(Notification.id).where(Notification.kind == "purchase_review_required")
        )
    else:
        assert purchase is None
    assert (
        await client.post("/api/purchase-requests", headers=auth_headers("store"), json=payload)
    ).status_code == 409


async def test_other_orders_reservations_survive_issue_and_scrap(
    catalog, db_session, make_order, make_stock, client, auth_headers
):
    await set_bom(db_session, catalog)
    order = await make_order(quantity=8)
    await make_stock(10)
    await stock.check_and_hold(db_session, order.id)
    await stock.confirm_holds(db_session, order.id)
    await db_session.commit()
    for kind, qty, status in [("issue", 3, 409), ("scrap", 3, 409), ("scrap", 2, 201)]:
        result = await client.post(
            "/api/stock-movements",
            headers=auth_headers("store"),
            json={"material_id": str(catalog.material.id), "movement_type": kind, "quantity": qty},
        )
        assert result.status_code == status
    assert await db_session.scalar(select(func.sum(StockMovement.quantity))) == 8
    assert await db_session.scalar(select(StockHold.quantity)) == 8
