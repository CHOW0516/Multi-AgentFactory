from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

from sqlalchemy import select

from app.agents.material.__main__ import handle as material
from app.agents.order.__main__ import handle as ordering
from app.agents.planning.__main__ import handle as planning
from app.models import BomLine, CustomerMessage, PurchaseRequest, StockHold, WorkflowRun
from app.orchestrator import workflow
from app.schemas.envelope import Envelope


async def test_dfm_stock_gate_and_schedule_reply(
    client, auth_headers, capacity, catalog, db_session, make_order, make_stock, fake_broker,
):
    await capacity(cycle_seconds=60)
    db_session.add(BomLine(part_id=catalog.part.id, material_id=catalog.material.id, quantity_per_part=1))
    await db_session.commit()
    order = await make_order(status="EXTRACTED", due_date=date(2027, 1, 15), po_number="PO-DFM")
    run = WorkflowRun(order_id=order.id, state=order.status, attempts={})
    db_session.add(run)
    await workflow.apply_result(db_session, order, run, "extract_document", {
        "order_id": str(order.id), "fields_needing_check": [], "quotation_mismatches": [],
    })
    await db_session.commit()
    await make_stock(10)
    base = f"/api/orders/{order.id}"
    planner = auth_headers("planner")
    manager = auth_headers("manager")

    async def progress():
        result = await client.get(base, headers=manager)
        assert result.status_code == 200, result.text
        return result.json()["progress"]

    async def perform(action, handler):
        fake_broker.published.clear()
        await workflow.tick()
        task, = [
            Envelope.model_validate_json(item.body) for item in fake_broker.published_to("task.*")
            if Envelope.model_validate_json(item.body).action == action
        ]
        await handler(task)
        result = Envelope.model_validate_json(fake_broker.published_to("result.orchestrator")[-1].body)
        await workflow.handle_order_message(result)

    waiting = await progress()
    assert waiting["current_stage"] == "po_review"
    assert "dfm_choice_required" in {row["code"] for row in waiting["blockers"]}
    choice = await client.post(base + "/dfm-needed", headers=manager, json={"needed": True})
    assert choice.status_code == 200, choice.text
    data = await progress()
    assert data["current_stage"] == "designing"
    assert [row["key"] for row in data["stages"]] == [
        "po_review", "designing", "materials", "schedule", "simulation", "production",
    ]
    assert next(row for row in data["stages"] if row["key"] == "simulation")["state"] == "not_required"
    design_path = base + "/design/drawings"
    sample = b"%PDF-1.4\n% sample engineering drawing\n"
    assert (await client.post(design_path, headers=planner, files={"file": ("fake.pdf", b"fake")})).status_code == 422
    drawing = await client.post(design_path, headers=planner, files={"file": ("drawing.pdf", sample)})
    assert drawing.status_code == 201, drawing.text
    listing = (await client.get(design_path, headers=planner)).json()
    assert listing == [drawing.json()]
    assert (await client.get(design_path + "/" + listing[0]["id"], headers=planner)).content == sample
    proposal = (await client.get(base + "/design", headers=planner)).json()
    proposal.update(tooling="Soft jaws", tolerances="±0.02 mm", finishes="Deburr", inspection="Gauge each part",
                    drawings_reviewed=True, proposed_changes="Use a larger starting blank", complete=True)
    proposal["materials"][0].update(grade="6061", size="25 × 25 mm", quantity="15.000")
    proposal["routes"][0]["setup_minutes"] = 5
    refused = await client.patch(base + "/design", headers=planner, json=proposal)
    assert refused.status_code == 422
    assert refused.json()["detail"] == "Before completing DFM: tick \"Customer approval has been recorded\" (or clear the customer changes)."
    assert (await progress())["current_stage"] == "designing"
    empty = dict(proposal, tooling="", customer_approved=True)
    empty["routes"] = [dict(proposal["routes"][0], machine_type="laser")]
    detail = (await client.patch(base + "/design", headers=planner, json=empty)).json()["detail"]
    assert "fill in Tooling or fixtures" in detail and "no machine of type laser is on the factory floor" in detail
    proposal["customer_approved"] = True
    finished = await client.patch(base + "/design", headers=planner, json=proposal)
    assert finished.status_code == 200, finished.text

    await perform("check_and_hold", material)
    await perform("create_purchase_requests", material)
    waiting = await progress()
    assert waiting["current_stage"] == "materials"
    assert waiting["task"] is None
    assert "material_shortage" in {blocker["code"] for blocker in waiting["blockers"]}
    request = await db_session.scalar(select(PurchaseRequest).where(PurchaseRequest.order_id == order.id))
    assert request.quantity == Decimal(5)

    await make_stock(5)
    await workflow.tick(datetime.now(UTC) + timedelta(seconds=16))
    await perform("check_and_hold", material)
    await perform("confirm_holds", material)
    assert (await progress())["current_stage"] == "schedule"
    hold = await db_session.scalar(select(StockHold).where(StockHold.order_id == order.id))
    assert hold.hold_type == "firm" and hold.quantity == Decimal(15)
    await perform("plan_order", planning)
    approval = next(action["approval_id"] for action in (await progress())["actions"]
                    if action["code"] == "approve_plan")
    result = await client.post(f"/api/approvals/{approval}/decision", headers=manager, json={"decision": "approve"})
    assert result.status_code == 200, result.text
    for action, handler in [("recheck_holds", material), ("recheck_plan", planning),
                            ("confirm_holds", material), ("lock_plan", planning)]:
        assert (await progress())["current_stage"] == "schedule"
        await perform(action, handler)
    await perform("draft_customer_reply", ordering)

    draft = await db_session.scalar(select(CustomerMessage).where(CustomerMessage.order_id == order.id))
    assert draft.status == "draft" and "PO-DFM" in draft.draft_text
    assert (await progress())["current_stage"] == "schedule"
    sent = await client.post(base + "/customer-message/sent", headers=auth_headers("sales"))
    assert sent.status_code == 200 and sent.json()["status"] == "sent_by_sales"
    assert (await progress())["current_stage"] == "production"


async def test_failed_schedule_recheck_replans_by_itself(db_session, make_order, users):
    order = await make_order(status="RECHECKING")
    run = WorkflowRun(order_id=order.id, state=order.status, attempts={"recheck_invalid": True})
    db_session.add(run)
    await workflow.apply_result(db_session, order, run, "recheck_plan", {"valid": True, "changes": []})
    assert order.status == run.state == "REPLAN_NEEDED"
    assert run.attempts["task"]["action"] == "release_plan" and run.attempts["auto_replans"] == 1


async def test_failed_recheck_after_two_auto_replans_waits_in_schedule(db_session, make_order):
    order = await make_order(status="RECHECKING")
    run = WorkflowRun(order_id=order.id, state=order.status, attempts={"recheck_invalid": True, "auto_replans": 2})
    db_session.add(run)
    await workflow.apply_result(db_session, order, run, "recheck_plan", {"valid": True, "changes": []})
    assert order.status == run.state == "SCHEDULE_BLOCKED"
    assert not run.attempts.get("task")
    assert run.attempts["schedule_blockers"]


async def test_no_dfm_waits_for_existing_field_review(client, auth_headers, db_session, make_order):
    order = await make_order(status="NEEDS_FIELD_CHECK")
    run = WorkflowRun(order_id=order.id, state=order.status, attempts={})
    db_session.add(run)
    await db_session.commit()
    base = f"/api/orders/{order.id}"
    sales = auth_headers("sales")
    choice = await client.post(base + "/dfm-needed", headers=sales, json={"needed": False})
    assert choice.status_code == 200 and choice.json()["status"] == "NEEDS_FIELD_CHECK"
    await db_session.refresh(run)
    assert not run.attempts.get("task")
    await workflow.handle_order_message(Envelope(
        type="event", from_agent="api", action="event.order.fields_corrected",
        payload={"order_id": str(order.id)},
    ))
    result = await client.get(base, headers=sales)
    assert result.status_code == 200, result.text
    progress = result.json()["progress"]
    assert progress["current_stage"] == "materials"
    assert progress["dfm_needed"] is False
    assert progress["task"]["action"] == "check_and_hold"
    assert next(row for row in progress["stages"] if row["key"] == "designing")["summary"] == "DFM not needed."


async def test_replan_that_finds_material_short_waits_for_supplies(db_session, make_order):
    order = await make_order(status="REPLAN_NEEDED")
    run = WorkflowRun(order_id=order.id, state=order.status, attempts={})
    db_session.add(run)
    await workflow.apply_result(db_session, order, run, "check_and_hold", {
        "shortages": [{"material_id": "m1"}], "material_ready_date": None,
    })
    assert order.status == run.state == "MATERIALS_WAITING"
    assert run.attempts["task"]["action"] == "create_purchase_requests"
