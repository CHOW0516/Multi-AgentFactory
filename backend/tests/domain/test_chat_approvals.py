"""Ping's one-tap cards: confirm an order's fields, approve its plan."""

import json

import pytest
from sqlalchemy import select

from app.agents.order.extraction import extract_document
from app.agents.order.intake import Attachment, store_documents
from app.api.action_proposals import draft
from app.models import AuditLog, Order, User
from tests.domain.test_chat_actions import ask, decide
from tests.domain.test_order import FILES, extraction
from tests.orchestrator.test_workflow import decision, make_order, pending, state


def proposal_of(frames):
    return next(frame["data"] for frame in frames if frame["type"] == "proposal")


async def test_approve_plan_card_applies_the_recommended_option(db_session, fake_broker, fake_ai, client, auth_headers):
    order = await make_order(db_session)
    approval, option = await pending(db_session, fake_broker, order)
    manager = auth_headers("manager")

    proposal = proposal_of(await ask(client, fake_ai, manager, "approve_plan", {"order_number": order.order_number}))
    assert proposal["kind"] == "approve_plan" and proposal["status"] == "pending"
    assert proposal["change"]["option_type"] == "delay" and proposal["change"]["recommended"] is True
    assert await state(db_session, order) == "WAITING_APPROVAL"  # drafting changes nothing

    assert (await decide(client, auth_headers("sales"), proposal["id"])).status_code == 403
    applied = await decide(client, manager, proposal["id"])
    assert applied.json()["status"] == "applied", applied.text
    await db_session.refresh(approval)
    assert approval.status == "decided" and approval.chosen_option_id == option.id
    assert await state(db_session, order) == "RECHECKING"


async def test_approve_plan_card_goes_stale_if_decided_elsewhere(db_session, fake_broker, fake_ai, client, auth_headers):
    order = await make_order(db_session)
    approval, _ = await pending(db_session, fake_broker, order)
    manager = auth_headers("manager")
    proposal = proposal_of(await ask(client, fake_ai, manager, "approve_plan", {"order_number": order.order_number}))
    assert (await decision(client, manager, approval, decision="reject", reject_reason="replan")).status_code == 200
    stale = (await decide(client, manager, proposal["id"])).json()
    assert stale["status"] == "stale" and "changed" in stale["result"]["reason"]


async def test_approve_plan_needs_a_waiting_plan(db_session, users):
    order = await make_order(db_session)
    with pytest.raises(ValueError, match="no plan waiting"):
        await draft(db_session, await db_session.get(User, users["manager"].id), "approve_plan",
                    {"order_number": order.order_number}, None, order.id)


async def field_check_order(fake_ai, db_session, data):
    fake_ai.add_response(text=json.dumps(data))
    (order,) = await store_documents([Attachment(FILES[0].name, FILES[0].read_bytes())])
    await extract_document(order.source_document_id)
    saved = await db_session.get(Order, order.id)
    saved.status = "NEEDS_FIELD_CHECK"
    await db_session.commit()
    return saved


async def test_confirm_fields_card_confirms_with_empty_po_revision(catalog, fake_ai, db_session, client, auth_headers, fake_broker):
    data = extraction()
    data["po_revision"] = {"value": None, "confidence": 0.0, "source_text": None}
    order = await field_check_order(fake_ai, db_session, data)
    admin = auth_headers("admin")

    proposal = proposal_of(await ask(client, fake_ai, admin, "confirm_fields", {}, order_id=str(order.id)))
    assert proposal["kind"] == "confirm_fields" and proposal["target_label"] == order.order_number
    assert (await decide(client, auth_headers("manager"), proposal["id"])).status_code == 403  # no orders.review

    applied = await decide(client, admin, proposal["id"])
    assert applied.json()["status"] == "applied", applied.text
    assert await db_session.scalar(
        select(AuditLog.id).where(AuditLog.action == "confirm_fields", AuditLog.entity_id == str(order.id))
    )
    assert len(fake_broker.published_to("event.order.fields_corrected")) == 1


async def test_confirm_fields_card_explains_blockers(catalog, fake_ai, db_session, users):
    order = await field_check_order(fake_ai, db_session, extraction(customer="Nobody Ltd"))
    order_id, number = order.id, order.order_number
    admin = await db_session.get(User, users["admin"].id)
    with pytest.raises(ValueError, match="Confirm fields would fail: Customer name: Customer could not be matched"):
        await draft(db_session, admin, "confirm_fields", {"order_number": number}, None, order_id)
    await db_session.rollback()
    assert await db_session.scalar(select(Order.status).where(Order.id == order_id)) == "NEEDS_FIELD_CHECK"
