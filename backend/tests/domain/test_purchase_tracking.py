"""Ordering short material from a supplier, tracking when it arrives, and receiving it."""

from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

from sqlalchemy import select

from app.agents.material.service import material_status, material_statuses
from app.api.materials import local_today
from app.models import BomLine, PurchaseRequest, StockMovement, Supplier, SupplierItem


async def add_supplier(db_session, catalog, name="Metal Co", lead_days=7):
    supplier = Supplier(name=name)
    db_session.add(supplier)
    await db_session.flush()
    db_session.add(SupplierItem(supplier_id=supplier.id, material_id=catalog.material.id,
                                lead_time_days=lead_days, unit_price=Decimal("4")))
    await db_session.commit()
    return supplier


async def test_supply_summary_suggests_what_open_orders_need(catalog, make_order, make_stock, db_session, client,
                                                              auth_headers):
    db_session.add(BomLine(part_id=catalog.part.id, material_id=catalog.material.id, quantity_per_part=1, scrap_rate=0))
    catalog.material.min_stock = Decimal("5")
    await db_session.commit()
    supplier = await add_supplier(db_session, catalog)
    await make_stock(2)
    due = date.today() + timedelta(days=20)
    order = await make_order(10, due_date=due)
    await make_order(10, status="COMPLETED")  # finished orders need nothing

    response = await client.get(f"/api/materials/{catalog.material.id}/supply", headers=auth_headers("store"))
    assert response.status_code == 200, response.text
    body = response.json()
    assert Decimal(body["needed_by_orders"]) == 10
    assert [row["order_id"] for row in body["orders"]] == [str(order.id)]
    assert Decimal(body["suggested_quantity"]) == 13  # 10 needed + 5 minimum - 2 available
    assert body["suggested_needed_by"] == due.isoformat()
    assert body["suppliers"][0]["supplier_id"] == str(supplier.id)
    assert body["suppliers"][0]["lead_time_days"] == 7

    # once ordered, the suggestion drops and the arrival shows
    created = await client.post("/api/purchase-requests", headers=auth_headers("store"), json={
        "material_id": str(catalog.material.id), "supplier_id": str(supplier.id), "quantity": "13", "send": True})
    assert created.status_code == 201, created.text
    assert created.json()["expected_arrival"] == (local_today() + timedelta(days=7)).isoformat()
    body = (await client.get(f"/api/materials/{catalog.material.id}/supply", headers=auth_headers("store"))).json()
    assert Decimal(body["on_order"]) == 13
    assert Decimal(body["suggested_quantity"]) == 0
    assert body["next_arrival"] == (local_today() + timedelta(days=7)).isoformat()


async def test_short_delivery_rechecks_and_proposes_only_remaining_stock(catalog, make_order, db_session, client, auth_headers):
    from app.agents.material.service import create_purchase_requests
    from app.models import WorkflowRun
    from app.orchestrator import workflow

    db_session.add(BomLine(part_id=catalog.part.id, material_id=catalog.material.id, quantity_per_part=1, scrap_rate=0))
    await add_supplier(db_session, catalog)
    order = await make_order(10, status="MATERIALS_WAITING")
    run = WorkflowRun(order_id=order.id, state=order.status, attempts={})
    db_session.add(run)
    request_id, = (await create_purchase_requests(db_session, order.id)).purchase_request_ids
    await db_session.commit()
    headers = auth_headers("store")
    url = f"/api/purchase-requests/{request_id}"
    assert (await client.post(url + "/send", headers=headers, json={})).status_code == 200
    assert (await client.post(url + "/receive", headers=headers, json={"quantity": 7})).status_code == 200
    await workflow.tick()
    await db_session.refresh(run)
    assert run.attempts["task"]["action"] == "check_and_hold"
    remaining, = (await create_purchase_requests(db_session, order.id)).purchase_request_ids
    assert remaining != request_id
    proposal = await db_session.get(PurchaseRequest, remaining)
    assert proposal.quantity == 3 and proposal.status == "draft"
    assert (await create_purchase_requests(db_session, order.id)).purchase_request_ids == [remaining]


async def test_supplier_can_be_added_to_existing_draft(catalog, db_session, client, auth_headers):
    draft = PurchaseRequest(material_id=catalog.material.id, quantity=Decimal("5"))
    db_session.add(draft)
    await db_session.commit()
    url = f"/api/purchase-requests/{draft.id}/send"
    headers = auth_headers("store")
    invalid = await client.post(url, headers=headers, json={"supplier_id": str(catalog.material.id)})
    assert invalid.status_code == 422
    supplier = await add_supplier(db_session, catalog)
    sent = await client.post(url, headers=headers, json={"supplier_id": str(supplier.id)})
    assert sent.status_code == 200, sent.text
    assert sent.json()["status"] == "sent" and sent.json()["supplier_id"] == str(supplier.id)


async def test_send_receive_and_cancel(catalog, db_session, client, auth_headers):
    supplier = await add_supplier(db_session, catalog, lead_days=3)
    draft = PurchaseRequest(material_id=catalog.material.id, supplier_id=supplier.id, quantity=Decimal("50"))
    other = PurchaseRequest(material_id=catalog.material.id, supplier_id=supplier.id, quantity=Decimal("8"))
    db_session.add_all([draft, other])
    await db_session.commit()
    headers = auth_headers("store")

    promised = (local_today() + timedelta(days=10)).isoformat()
    premature = await client.post(f"/api/purchase-requests/{draft.id}/receive", headers=headers, json={})
    assert premature.status_code == 409
    sent = await client.post(f"/api/purchase-requests/{draft.id}/send", headers=headers, json={"expected_on": promised})
    assert sent.status_code == 200, sent.text
    assert sent.json()["status"] == "sent"
    assert sent.json()["expected_arrival"] == promised
    assert sent.json()["arrival_is_estimate"] is False

    received = await client.post(f"/api/purchase-requests/{draft.id}/receive", headers=headers, json={"quantity": "48"})
    assert received.status_code == 200, received.text
    assert received.json()["status"] == "received"
    assert Decimal(received.json()["received_quantity"]) == 48
    movement = await db_session.scalar(select(StockMovement).where(StockMovement.material_id == catalog.material.id))
    assert movement.quantity == 48 and movement.movement_type == "receive"
    assert "Metal Co" in movement.reference

    again = await client.post(f"/api/purchase-requests/{draft.id}/receive", headers=headers, json={})
    assert again.status_code == 409  # never receive twice

    cancelled = await client.post(f"/api/purchase-requests/{other.id}/cancel", headers=headers)
    assert cancelled.json()["status"] == "cancelled"


async def test_old_sent_request_gets_an_estimated_late_arrival(catalog, db_session, client, auth_headers):
    supplier = await add_supplier(db_session, catalog, lead_days=2)
    old = PurchaseRequest(material_id=catalog.material.id, supplier_id=supplier.id, quantity=Decimal("5"), status="sent")
    db_session.add(old)
    await db_session.commit()
    await db_session.execute(PurchaseRequest.__table__.update().values(
        created_at=PurchaseRequest.created_at - timedelta(days=10)))
    await db_session.commit()
    rows = (await client.get(f"/api/purchase-requests?material_id={catalog.material.id}", headers=auth_headers("store"))).json()
    assert rows[0]["arrival_is_estimate"] is True
    assert rows[0]["is_late"] is True
    assert rows[0]["supplier_name"] == "Metal Co"


async def test_only_store_can_order(catalog, db_session, client, auth_headers):
    response = await client.post("/api/purchase-requests", headers=auth_headers("planner"), json={
        "material_id": str(catalog.material.id), "quantity": "5"})
    assert response.status_code == 403
    no_supplier = await client.post("/api/purchase-requests", headers=auth_headers("store"), json={
        "material_id": str(catalog.material.id), "quantity": "5", "send": True})
    assert no_supplier.status_code == 422


async def test_shows_who_made_it_and_arrival_if_sent_today(catalog, db_session, client, auth_headers):
    from app.core.audit import write_audit
    supplier = await add_supplier(db_session, catalog, lead_days=4)
    draft = PurchaseRequest(material_id=catalog.material.id, supplier_id=supplier.id, quantity=Decimal("9"))
    db_session.add(draft)
    await db_session.flush()
    await write_audit(db_session, "material", "create", "purchase_requests", draft.id, None, {})
    await db_session.commit()
    rows = (await client.get(f"/api/purchase-requests?material_id={catalog.material.id}", headers=auth_headers("store"))).json()
    assert rows[0]["made_by"] == "Ping"
    assert rows[0]["arrival_if_sent_today"] == (local_today() + timedelta(days=4)).isoformat()
    created = await client.post("/api/purchase-requests", headers=auth_headers("store"), json={
        "material_id": str(catalog.material.id), "supplier_id": str(supplier.id), "quantity": "3"})
    assert created.json()["made_by"]  # the store person's name


async def short_order(catalog, make_order, db_session, quantity=10):
    db_session.add(BomLine(part_id=catalog.part.id, material_id=catalog.material.id, quantity_per_part=1, scrap_rate=0))
    await db_session.commit()
    return await make_order(quantity, status="MATERIALS_WAITING")


async def arrival(db_session, order_id):
    """The arrival on the order page and in lists must be the same date."""
    one = await material_status(db_session, order_id)
    many = (await material_statuses(db_session, [order_id]))[order_id]
    assert one.needs[0].arrives == many.needs[0].arrives and one.material_ready_date == many.material_ready_date
    return one.needs[0].arrives


async def test_order_waits_for_the_date_the_supplier_gave(catalog, make_order, db_session):
    supplier = await add_supplier(db_session, catalog, lead_days=7)
    order = await short_order(catalog, make_order, db_session)
    today = local_today()
    purchase = PurchaseRequest(material_id=catalog.material.id, supplier_id=supplier.id, order_id=order.id,
                               quantity=Decimal("10"), status="draft")
    db_session.add(purchase)
    await db_session.commit()
    assert await arrival(db_session, order.id) == today + timedelta(days=7)  # not sent yet: ordered today at best

    purchase.status, purchase.expected_on = "sent", today + timedelta(days=28)
    await db_session.commit()
    assert await arrival(db_session, order.id) == today + timedelta(days=28)

    purchase.expected_on = today - timedelta(days=3)  # overdue and still not here
    await db_session.commit()
    assert await arrival(db_session, order.id) == today + timedelta(days=1)

    purchase.expected_on, purchase.quantity = today + timedelta(days=2), Decimal("4")  # covers only a part
    await db_session.commit()
    assert await arrival(db_session, order.id) == today + timedelta(days=7)

    purchase.expected_on, purchase.quantity = None, Decimal("10")
    purchase.sent_at = datetime.now(UTC) - timedelta(days=5)
    await db_session.commit()
    assert await arrival(db_session, order.id) == today + timedelta(days=2)


async def test_stock_purchases_help_every_order_but_other_orders_purchases_do_not(catalog, make_order, db_session):
    supplier = await add_supplier(db_session, catalog, lead_days=7)
    order = await short_order(catalog, make_order, db_session)
    other = await make_order(10)
    today = local_today()
    purchase = PurchaseRequest(material_id=catalog.material.id, supplier_id=supplier.id, order_id=other.id,
                               quantity=Decimal("50"), status="sent", expected_on=today + timedelta(days=3))
    db_session.add(purchase)
    await db_session.commit()
    assert await arrival(db_session, order.id) == today + timedelta(days=7)
    purchase.order_id = None
    await db_session.commit()
    assert await arrival(db_session, order.id) == today + timedelta(days=3)


async def test_an_arrival_date_in_the_past_is_refused(catalog, db_session, client, auth_headers):
    supplier = await add_supplier(db_session, catalog)
    draft = PurchaseRequest(material_id=catalog.material.id, supplier_id=supplier.id, quantity=Decimal("50"))
    db_session.add(draft)
    await db_session.commit()
    headers = auth_headers("store")
    url = f"/api/purchase-requests/{draft.id}/send"
    yesterday = (local_today() - timedelta(days=1)).isoformat()
    today = local_today().isoformat()

    refused = await client.post(url, headers=headers, json={"expected_on": yesterday})
    assert refused.status_code == 422 and "in the past" in refused.json()["detail"]
    assert (await client.post(url, headers=headers, json={"expected_on": today})).status_code == 200
    assert (await client.post(url, headers=headers, json={"expected_on": yesterday})).status_code == 422  # new date
    new = {"material_id": str(catalog.material.id), "supplier_id": str(supplier.id), "quantity": "5", "send": True}
    created = await client.post("/api/purchase-requests", headers=headers, json=new | {"expected_on": yesterday})
    assert created.status_code == 422


async def test_an_adjustment_cannot_take_stock_below_zero(catalog, client, auth_headers):
    headers = auth_headers("store")
    movement = {"material_id": str(catalog.material.id), "movement_type": "adjust", "reason": "Recount"}
    assert (await client.post("/api/stock-movements", headers=headers, json=movement | {"quantity": "10"})).status_code == 201
    typo = await client.post("/api/stock-movements", headers=headers, json=movement | {"quantity": "-999"})
    assert typo.status_code == 422 and "Only 10 in stock" in typo.json()["detail"]
    assert (await client.post("/api/stock-movements", headers=headers, json=movement | {"quantity": "-10"})).status_code == 201
