import json
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select

from app.agents.material.__main__ import handle as material
from app.agents.order.__main__ import handle as ordering
from app.agents.order.intake import document_path
from app.agents.planning.__main__ import handle as planning
from app.api.chat import read_tool
from app.models import (
    AuditLog,
    BomLine,
    ChatEntry,
    CustomerMessage,
    OrderLine,
    PurchaseRequest,
    SourceDocument,
    StockHold,
    WorkflowRun,
)
from app.orchestrator import workflow
from app.orchestrator.design import normalized_revision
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

    async def chat_updates():
        return list(await db_session.scalars(
            select(ChatEntry.kind).where(ChatEntry.order_id == order.id).order_by(ChatEntry.position)
        ))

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

    data = await progress()
    assert data["current_stage"] == "designing"
    assert data["design_matches"] == []
    assert [row["key"] for row in data["stages"]] == [
        "po_review", "designing", "materials", "schedule", "production",
    ]
    design_path = base + "/design/drawings"
    sample = b"%PDF-1.4\n% sample engineering drawing\n"
    assert (await client.post(design_path, headers=planner, files={"file": ("fake.pdf", b"fake")})).status_code == 422
    drawing = await client.post(design_path, headers=planner, files={"file": ("drawing.pdf", sample)})
    assert drawing.status_code == 201, drawing.text
    repeated = await client.post(design_path, headers=planner, files={"file": ("drawing.pdf", sample)})
    assert repeated.status_code == 201 and repeated.json() == drawing.json()
    listing = (await client.get(design_path, headers=planner)).json()
    assert listing == [drawing.json()]
    assert (await client.get(design_path + "/" + listing[0]["id"], headers=planner)).content == sample
    proposal = (await client.get(base + "/design", headers=planner)).json()
    # Two windows on one design: quick saves from one window are fine, the other window cannot overwrite them.
    mine, theirs = dict(proposal, editor=str(uuid4())), dict(proposal, editor=str(uuid4()))
    codes = [(await client.patch(base + "/design", headers=planner, json=body)).status_code for body in (mine, mine, theirs)]
    assert codes == [200, 200, 409]
    newest = (await client.get(base + "/design", headers=planner)).json()["version"]
    theirs["version"] = newest
    assert (await client.patch(base + "/design", headers=planner, json=theirs)).status_code == 200
    proposal.update(tooling="Soft jaws", tolerances="±0.02 mm", finishes="Deburr", inspection="Gauge each part",
                    drawings_reviewed=True, proposed_changes="Use a larger starting blank", complete=True,
                    drawing_id=listing[0]["id"], drawing_revision="A")
    proposal["materials"][0].update(grade="6061", size="25 × 25 mm", quantity="15.000")
    proposal["routes"][0]["setup_minutes"] = 5
    refused = await client.patch(base + "/design", headers=planner, json=proposal)
    assert refused.status_code == 422
    assert refused.json()["detail"] == "Before completing DFM: tick \"Customer approval has been recorded\" (or clear the customer changes)."
    assert (await progress())["current_stage"] == "designing"
    empty = dict(proposal, tooling="", customer_approved=True)
    empty["routes"] = [dict(proposal["routes"][0], machine_type="laser")]
    detail = (await client.patch(base + "/design", headers=planner, json=empty)).json()["detail"]
    assert "Tooling" not in detail and "no machine of type laser is on the factory floor" in detail
    proposal["customer_approved"] = True
    finished = await client.patch(base + "/design", headers=planner, json=proposal)
    assert finished.status_code == 200, finished.text
    assert await chat_updates() == ["po_received", "dfm_completed"]

    await perform("check_and_hold", material)
    await perform("create_purchase_requests", material)
    waiting = await progress()
    assert waiting["current_stage"] == "materials"
    assert waiting["task"] is None
    assert "material_shortage" in {blocker["code"] for blocker in waiting["blockers"]}
    request = await db_session.scalar(select(PurchaseRequest).where(PurchaseRequest.order_id == order.id))
    assert request.quantity == Decimal(5)
    status = (await client.get(base + "/material-status", headers=planner)).json()
    if status["material_ready_date"]:  # a known arrival date gives a predicted completion on the order page
        assert status["predicted_finish_date"] >= status["material_ready_date"]
    assert await chat_updates() == ["po_received", "dfm_completed"]

    await make_stock(5)
    await workflow.tick(datetime.now(UTC) + timedelta(seconds=16))
    await perform("check_and_hold", material)
    await perform("confirm_holds", material)
    assert (await progress())["current_stage"] == "schedule"
    hold = await db_session.scalar(select(StockHold).where(StockHold.order_id == order.id))
    assert hold.hold_type == "firm" and hold.quantity == Decimal(15)
    assert await chat_updates() == ["po_received", "dfm_completed", "materials_ready"]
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
    preview = (await client.get(base + "/customer-message", headers=auth_headers("sales"))).json()
    sent = await client.post(base + "/customer-message/sent", headers=auth_headers("sales"), json={
        "message_id": preview["id"], "recipient": preview["send_to"],
        "subject": preview["subject"], "draft_text": preview["draft_text"],
    })
    assert sent.status_code == 200 and sent.json()["status"] == "sent_by_sales"
    assert (await progress())["current_stage"] == "production"

    async def master(po):
        result = await client.get("/api/master-sheet", params={"search": po}, headers=manager)
        assert result.status_code == 200, result.text
        assert result.json()["total"] == 1
        row, = result.json()["items"]
        return row

    saved = await master("PO-DFM")
    assert saved["order_id"] == str(order.id) and saved["lines"][0]["quantity"] == "10.000"
    assert saved["design_method"] == "new_dfm" and saved["drawing_revision"] == "A"
    assert saved["drawing_id"] == listing[0]["id"] and saved["source_order_id"] is None
    assert Decimal(saved["materials"][0]["held"]) == Decimal(15)
    assert saved["purchase_requests"] == ["draft"] and saved["approval_status"] == "decided"
    assert saved["reply_status"] == "sent_by_sales" and saved["production_slots"] > 0 and not saved["issues"]

    async def draft_order(po):
        next_order = await make_order(quantity=20, status="NEEDS_FIELD_CHECK", po_number=po)
        pending_run = WorkflowRun(order_id=next_order.id, state=next_order.status, attempts={})
        db_session.add(pending_run)
        await db_session.commit()
        await workflow.handle_order_message(Envelope(
            type="event", from_agent="api", action="event.order.fields_corrected",
            payload={"order_id": str(next_order.id)},
        ))
        return next_order

    reuse = await draft_order("PO-REUSE")
    path = f"/api/orders/{reuse.id}"
    matching_order = (await client.get(path, headers=manager)).json()
    assert matching_order["status"] == "DESIGNING"
    assert matching_order["progress"]["current_stage"] == "designing"
    match, = matching_order["progress"]["design_matches"]
    assert match == {"source_order_id": str(order.id), "drawing_id": listing[0]["id"],
                     "source_order_number": order.order_number, "revision": "A", "file_name": "drawing.pdf"}
    identity = {"drawing_id": match["drawing_id"], "source_order_id": match["source_order_id"]}
    preview = await client.get(path + "/design/reuse/drawing", params=identity, headers=manager)
    assert preview.status_code == 200 and preview.content == sample
    decision = {"reuse": True, **identity}
    for _ in range(2):
        answer = await client.post(path + "/design/reuse", headers=manager, json=decision)
        assert answer.status_code == 200 and answer.json()["status"] == "DESIGNING"
    selected = await master("PO-REUSE")
    assert selected["design_method"] == "reuse_selected" and selected["drawing_revision"] == "A"
    staged = (await client.get(path, headers=manager)).json()["progress"]
    assert staged["design_selection"] == match and staged["design_matches"] == [] and staged["task"] is None
    prefilled = (await client.get(path + "/design", headers=manager)).json()
    assert prefilled["tooling"] == "Soft jaws" and prefilled["drawing_id"] == match["drawing_id"]
    assert Decimal(prefilled["materials"][0]["quantity"]) == Decimal(30)
    for _ in range(2):
        answer = await client.post(path + "/design/reuse/complete", headers=manager)
        assert answer.status_code == 200 and answer.json()["status"] == "VERIFIED"
    reused = await master("PO-REUSE")
    assert reused["design_method"] == "reused_design" and reused["drawing_id"] == saved["drawing_id"]
    assert reused["drawing_revision"] == "A" and reused["source_order_id"] == str(order.id)
    assert Decimal(reused["materials"][0]["needed"]) == Decimal(30)
    carried = (await client.get(path + "/design/drawings", headers=manager)).json()
    assert carried == listing
    assert await db_session.scalar(select(func.count(AuditLog.id)).where(
        AuditLog.entity_id == str(reuse.id), AuditLog.action == "reuse_design",
    )) == 1

    declined = await draft_order("PO-DECLINE-DFM")
    path = f"/api/orders/{declined.id}"
    answer = await client.post(path + "/design/reuse", headers=manager, json=decision | {"reuse": False})
    assert answer.status_code == 200 and answer.json()["status"] == "DESIGNING"
    assert (await master("PO-DECLINE-DFM"))["design_method"] == "new_dfm_pending"
    new_file = await client.post(path + "/design/drawings", headers=planner, files={"file": ("new.pdf", sample)})
    assert new_file.status_code == 201
    new_plan = proposal | {"drawing_id": new_file.json()["id"]}
    answer = await client.patch(path + "/design", headers=planner, json=new_plan)
    assert answer.status_code == 200, answer.text
    declined_record = await master("PO-DECLINE-DFM")
    assert declined_record["design_method"] == "new_dfm"
    assert declined_record["drawing_id"] == new_file.json()["id"] and declined_record["source_order_id"] is None

    reopened = await draft_order("PO-REOPEN-DFM")
    reopen_path = f"/api/orders/{reopened.id}"
    assert (await client.post(reopen_path + "/design/reuse", headers=manager, json=decision | {"reuse": False})).status_code == 200
    draft = proposal | {"drawing_id": None, "drawing_revision": "", "tooling": "Keep this draft", "complete": False}
    assert (await client.patch(reopen_path + "/design", headers=planner, json=draft)).status_code == 200
    recovered = await client.get(reopen_path + "/design/reuse/matches", headers=manager)
    assert recovered.status_code == 200 and match in recovered.json()
    assert (await client.get(reopen_path + "/design/reuse/drawing", headers=manager, params=identity)).content == sample
    assert (await client.get(reopen_path + "/design", headers=manager)).json()["tooling"] == "Keep this draft"
    assert (await master("PO-REOPEN-DFM"))["design_method"] == "new_dfm_pending"
    assert (await client.post(reopen_path + "/design/reuse", headers=manager, json=decision)).status_code == 200
    assert (await client.post(reopen_path + "/design/reuse/complete", headers=manager)).json()["status"] == "VERIFIED"
    reopened_record = await master("PO-REOPEN-DFM")
    assert reopened_record["design_method"] == "reused_design"
    assert (reopened_record["drawing_id"], reopened_record["drawing_revision"]) == (match["drawing_id"], "A")
    assert (await client.get(reopen_path + "/design/reuse/matches", headers=manager)).json() == []

    offered = await draft_order("PO-DRAWING-REMOVED")
    offered_path = f"/api/orders/{offered.id}"
    matches = (await client.get(offered_path, headers=manager)).json()["progress"]["design_matches"]
    assert {item["drawing_id"] for item in matches} == {saved["drawing_id"], declined_record["drawing_id"]}
    second = next(item for item in matches if item["source_order_id"] == str(declined.id))
    chosen = {"drawing_id": second["drawing_id"], "source_order_id": second["source_order_id"], "reuse": True}
    # Choosing the non-default source pre-fills exactly that drawing, before any stock step.
    alternate = await draft_order("PO-ALT-REUSE")
    alternate_path = f"/api/orders/{alternate.id}"
    answer = await client.post(alternate_path + "/design/reuse", headers=manager, json=chosen)
    assert answer.status_code == 200 and answer.json()["status"] == "DESIGNING"
    assert (await master("PO-ALT-REUSE"))["drawing_id"] == new_file.json()["id"]
    # Both saved drawings become unavailable. A previous offer must also move to DFM.
    for document_id in (saved["drawing_id"], declined_record["drawing_id"]):
        document = await db_session.get(SourceDocument, UUID(document_id))
        document_path(document.file_path).unlink()
        document.file_content = None  # Remove the durable copy too, simulating actual loss.
    await db_session.commit()
    await workflow.tick(datetime.now(UTC) + timedelta(seconds=31))
    refreshed = (await client.get(offered_path, headers=manager)).json()
    assert refreshed["status"] == "DESIGNING" and refreshed["progress"]["design_matches"] == []
    answer = await client.post(alternate_path + "/design/reuse/complete", headers=manager)
    assert answer.status_code == 200 and answer.json()["status"] == "DESIGNING"
    assert (await master("PO-ALT-REUSE"))["design_method"] == "new_dfm_pending"
    fallback = await draft_order("PO-UNVERIFIED")
    result = await client.get(f"/api/orders/{fallback.id}", headers=manager)
    assert result.json()["status"] == "DESIGNING" and result.json()["progress"]["design_matches"] == []
    assert (await master("PO-UNVERIFIED"))["design_method"] == "not_recorded"

    # A lost legacy upload does not erase the DFM. A different file cannot restore it.
    path = f"/api/orders/{fallback.id}"
    assert "could not verify" in result.json()["progress"]["blockers"][0]["message"]
    upload = await client.post(path + "/design/drawings", headers=planner,
                               files={"file": ("different.pdf", sample + b"changed")})
    assert upload.status_code == 201
    assert (await client.get(path, headers=manager)).json()["progress"]["design_matches"] == []
    upload = await client.post(path + "/design/drawings", headers=planner,
                               files={"file": ("restored.pdf", sample)})
    assert upload.status_code == 201
    matches = (await client.get(path, headers=manager)).json()["progress"]["design_matches"]
    assert {item["drawing_id"] for item in matches} == {saved["drawing_id"], declined_record["drawing_id"]}
    assert (await client.post(path + "/design/reuse", headers=manager, json=decision)).status_code == 200
    assert (await client.get(path + "/design", headers=manager)).json()["tooling"] == "Soft jaws"

    # Existing orders that entered DFM before recovery was enabled get a fresh lookup.
    from app.orchestrator.design import order_lines

    old_line, = await order_lines(db_session, order.id)
    old_line.revision_text = None
    pending = await make_order(quantity=25, status="DESIGNING", po_number="PO-LEGACY-LOOKUP")
    earlier = WorkflowRun(order_id=pending.id, state=pending.status, attempts={"reuse_candidates": []})
    db_session.add(earlier)
    await db_session.commit()
    await workflow.tick()
    await db_session.refresh(earlier)
    assert match in earlier.attempts["reuse_candidates"]
    old_line.revision_text = "B"
    await db_session.commit()
    await workflow.tick(datetime.now(UTC) + timedelta(seconds=31))
    await db_session.refresh(earlier)
    assert match not in earlier.attempts["reuse_candidates"]

    from tests.domain.test_chat_actions import decide
    from tests.domain.test_chat_approvals import proposal_of

    async def ping(message):
        response = await client.post("/api/chat", headers=manager | {"Accept": "application/x-ndjson"},
                                     json={"message": message, "order_id": str(pending.id)})
        assert response.status_code == 200, response.text
        return [json.loads(line) for line in response.text.splitlines()]

    card = proposal_of(await ping("select the drawing and proceed"))
    assert card["kind"] == "reuse_design" and card["status"] == "pending"
    assert card["change"]["source_order_number"] == declined.order_number
    assert card["change"]["plan"]["tooling"] == "Soft jaws"
    assert (await decide(client, auth_headers("store"), card["id"])).status_code == 403
    old_line.revision_text = "A"
    await db_session.commit()
    assert (await decide(client, manager, card["id"])).json()["status"] == "stale"
    choices = await ping("reuse drawing")
    assert not any(frame["type"] == "proposal" for frame in choices)
    assert order.order_number in str(choices) and declined.order_number in str(choices)
    chosen = proposal_of(await ping(f"Reuse from {order.order_number}"))
    await db_session.refresh(pending)
    assert pending.status == "DESIGNING"
    for _ in range(2):
        applied = await decide(client, manager, chosen["id"])
        assert applied.json()["status"] == "applied", applied.text
    await db_session.refresh(earlier)
    assert earlier.state == "VERIFIED" and earlier.attempts["task"]["action"] == "check_and_hold"
    assert earlier.attempts["design_record"]["source_order_id"] == str(order.id)
    assert Decimal(earlier.attempts["approved_design"]["materials"][0]["quantity"]) == Decimal("37.5")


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


async def test_design_lookup_waits_for_existing_field_review(client, auth_headers, db_session, make_order):
    order = await make_order(status="NEEDS_FIELD_CHECK")
    run = WorkflowRun(order_id=order.id, state=order.status, attempts={})
    db_session.add(run)
    await db_session.commit()
    base = f"/api/orders/{order.id}"
    sales = auth_headers("sales")
    before = await client.get(base, headers=sales)
    assert before.json()["status"] == "NEEDS_FIELD_CHECK" and before.json()["progress"]["design_matches"] == []
    await db_session.refresh(run)
    assert not run.attempts.get("task")
    await workflow.handle_order_message(Envelope(
        type="event", from_agent="api", action="event.order.fields_corrected",
        payload={"order_id": str(order.id)},
    ))
    result = await client.get(base, headers=sales)
    assert result.status_code == 200, result.text
    progress = result.json()["progress"]
    assert progress["current_stage"] == "designing" and progress["design_matches"] == []
    assert progress["task"] is None


async def test_replan_that_finds_material_short_stays_in_schedule(db_session, make_order):
    order = await make_order(status="REPLAN_NEEDED")
    run = WorkflowRun(order_id=order.id, state=order.status, attempts={})
    db_session.add(run)
    await workflow.apply_result(db_session, order, run, "check_and_hold", {
        "shortages": [{"material_id": "m1"}], "material_ready_date": None,
    })
    assert order.status == run.state == "SCHEDULE_BLOCKED"
    assert not run.attempts.get("task")
    assert run.attempts["schedule_blockers"]


@pytest.mark.parametrize(("entered", "expected"), [
    ("Rev B", "b"), ("rev. b", "b"), ("Revision: B", "b"), ("REVB", "b"), ("rev-02", "02"), (" b ", "b"),
    ("Rev", "rev"), ("Revision", "revision"), ("Reverse", "reverse"), ("", ""), (None, ""),
])
def test_revision_wording_is_ignored(entered, expected):
    assert normalized_revision(entered) == expected


async def test_drawing_revision_mismatch_is_explained_and_rev_prefix_is_accepted(
    client, auth_headers, capacity, catalog, db_session, make_order, users,
):
    await capacity(cycle_seconds=60)
    db_session.add(BomLine(part_id=catalog.part.id, material_id=catalog.material.id, quantity_per_part=1))
    order = await make_order(status="DESIGNING", po_number="PO-REVISION")
    line = await db_session.scalar(select(OrderLine).where(OrderLine.order_id == order.id))
    line.revision_text = "B"
    db_session.add(WorkflowRun(order_id=order.id, state="DESIGNING", attempts={}))
    await db_session.commit()
    planner = auth_headers("planner")
    base = f"/api/orders/{order.id}"
    drawing = await client.post(base + "/design/drawings", headers=planner,
                                files={"file": ("drawing.pdf", b"%PDF-1.4\n% revision test\n")})
    plan = (await client.get(base + "/design", headers=planner)).json()
    plan.update(drawings_reviewed=True, drawing_id=drawing.json()["id"], drawing_revision="C")
    plan["materials"][0].update(grade="A", size="25")

    saved = await client.patch(base + "/design", headers=planner, json=plan | {"complete": False})
    assert saved.status_code == 200, saved.text
    refused = await client.patch(base + "/design", headers=planner, json=plan | {"complete": True})
    reason = ('The Revision box says "C", but PO review confirmed "B". '
              "Check the drawing, then correct the Revision box or upload the right drawing.")
    assert refused.status_code == 422
    assert refused.json()["detail"] == f"Before completing DFM: {reason}"
    guide = (await client.get(base + "/guide", headers=planner)).json()
    assert guide["fix"] == f"{reason} Then press Continue to Materials."
    assert guide["glow"] == ["design-revision"]
    answer = await read_tool("diagnose_order", {"order_id": str(order.id)}, None, users["planner"], None)
    assert any(reason in problem for problem in answer["problems"])

    accepted = await client.patch(base + "/design", headers=planner,
                                  json=plan | {"drawing_revision": "Rev B", "complete": True})
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["drawing_revision"] == "B"
