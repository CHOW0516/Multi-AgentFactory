"""Confirm fields with empty optional fields, readable blocking errors, and Ping's diagnose_order tool."""

import json

from app.agents.order.extraction import explain_blocking, extract_document
from app.agents.order.intake import Attachment, store_documents
from app.api.chat import read_tool
from app.models import Order
from tests.domain.test_order import FILES, extraction


async def field_check_order(fake_ai, db_session, data):
    fake_ai.add_response(text=json.dumps(data))
    (order,) = await store_documents([Attachment(FILES[0].name, FILES[0].read_bytes())])
    result = await extract_document(order.source_document_id)
    saved = await db_session.get(Order, order.id)
    saved.status = "NEEDS_FIELD_CHECK"
    await db_session.commit()
    return saved, result


async def test_empty_po_revision_does_not_block_confirm(catalog, fake_ai, db_session, client, auth_headers, fake_broker, users):
    data = extraction()
    data["po_revision"] = {"value": None, "confidence": 0.0, "source_text": None}
    order, result = await field_check_order(fake_ai, db_session, data)
    assert result.fields_needing_check == ["po_revision"]

    diagnosis = await read_tool("diagnose_order", {"order_id": str(order.id)}, None, users["sales"], None)
    assert diagnosis["confirm_would_fail_because"] == []
    assert diagnosis["flagged_fields"][0]["field"] == "PO revision"
    assert diagnosis["flagged_fields"][0]["optional"] is True
    assert "will work now" in diagnosis["confirm_check"]

    confirmed = await client.post(f"/api/orders/{order.id}/fields/confirm", headers=auth_headers("sales"))
    assert confirmed.status_code == 200, confirmed.text
    assert len(fake_broker.published_to("event.order.fields_corrected")) == 1

    again = await read_tool("diagnose_order", {"order_id": str(order.id)}, None, users["sales"], None)
    assert again["confirm_check"] == "already confirmed"
    assert any("already confirmed" in problem for problem in again["problems"])


async def test_unknown_customer_gives_a_readable_reason(catalog, fake_ai, db_session, client, auth_headers, users):
    order, _ = await field_check_order(fake_ai, db_session, extraction(customer="Nobody Ltd"))

    diagnosis = await read_tool("diagnose_order", {"order_id": str(order.id)}, order.id, users["sales"], None)
    assert diagnosis["confirm_would_fail_because"][0].startswith("Customer name: Customer could not be matched (press “Add as new customer”")
    assert any(problem.startswith("Confirm fields is blocked") for problem in diagnosis["problems"])
    # The dry run must not change the order.
    await db_session.refresh(order)
    assert order.status == "NEEDS_FIELD_CHECK"

    response = await client.post(f"/api/orders/{order.id}/fields/confirm", headers=auth_headers("sales"))
    assert response.status_code == 422
    assert response.json()["detail"].startswith("Cannot confirm yet. Customer name: Customer could not be matched")


async def test_order_without_workflow_is_reported(catalog, fake_ai, db_session, users):
    order, _ = await field_check_order(fake_ai, db_session, extraction())
    diagnosis = await read_tool("diagnose_order", {"order_id": str(order.id)}, None, users["sales"], None)
    assert any("No background workflow" in problem for problem in diagnosis["problems"])


async def test_diagnose_needs_order_access(catalog, fake_ai, db_session, users):
    order, _ = await field_check_order(fake_ai, db_session, extraction())
    denied = await read_tool("diagnose_order", {"order_id": str(order.id)}, None, users["store"], None)
    assert denied == {"error": "Your department cannot see this information."}


def test_explain_blocking_names_line_fields():
    assert explain_blocking(["lines[1].part_number: Part could not be uniquely matched"]) == [
        "Line 2 part number: Part could not be uniquely matched "
        "(check the customer code and revision, then ask Ping to add the part for this customer if missing)"
    ]


async def test_diagnose_reports_dfm_choice_designing_and_schedule_blocked(db_session, users):
    from app.models import WorkflowRun

    order = Order(order_number="SO-DIAG-DFM-1", status="EXTRACTED")
    db_session.add(order)
    await db_session.flush()
    run = WorkflowRun(order_id=order.id, state="EXTRACTED", attempts={"po_review_complete": True})
    db_session.add(run)
    await db_session.commit()

    # There is no "is DFM needed?" choice any more (PR 40), so a confirmed PO is not reported as waiting for one.
    confirmed = await read_tool("diagnose_order", {"order_id": str(order.id)}, None, users["sales"], None)
    assert not any("Designing (DFM) is needed" in problem for problem in confirmed["problems"])

    order.status = run.state = "DESIGNING"
    run.attempts = {"po_review_complete": True, "dfm_needed": True, "design_draft": {"missing_information": "Need hole tolerance"}}
    await db_session.commit()
    designing = await read_tool("diagnose_order", {"order_id": str(order.id)}, None, users["sales"], None)
    assert any("missing design information" in problem for problem in designing["problems"])

    order.status = run.state = "SCHEDULE_BLOCKED"
    run.attempts = {"schedule_blockers": ["Required materials are no longer fully available."]}
    await db_session.commit()
    blocked = await read_tool("diagnose_order", {"order_id": str(order.id)}, None, users["sales"], None)
    assert blocked["schedule_blockers"] == ["Required materials are no longer fully available."]
    assert any("Schedule is blocked" in problem for problem in blocked["problems"])
