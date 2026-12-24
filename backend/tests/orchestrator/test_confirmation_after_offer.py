"""After the customer accepts a new date, a final order confirmation is drafted and the order can move on."""
from sqlalchemy import select

from app.agents.order.customer import draft_customer_reply
from app.models import CustomerMessage, WorkflowRun
from app.orchestrator import workflow

from .test_workflow import answer, decision, make_order, pending, state


async def draft(session, broker, order, option):
    drafted = await draft_customer_reply(session, order.id, option.id)
    await session.commit()
    await answer(broker, "draft_customer_reply", drafted.model_dump(), order.id)
    return await session.get(CustomerMessage, drafted.customer_message_id, populate_existing=True)


async def send(client, headers, order):
    base = f"/api/orders/{order.id}/customer-message"
    preview = (await client.get(base, headers=headers)).json()
    return await client.post(base + "/sent", headers=headers, json={
        "message_id": preview["id"], "recipient": preview["send_to"],
        "subject": preview["subject"], "draft_text": preview["draft_text"]})


async def test_accepting_a_new_date_drafts_a_final_confirmation(db_session, fake_broker, client, auth_headers):
    order = await make_order(db_session, po_number="PO-7781")
    approval, option = await pending(db_session, fake_broker, order)
    await decision(client, auth_headers("manager"), approval, decision="reject", reject_reason="counter_offer")
    offer = await draft(db_session, fake_broker, order, option)
    assert await state(db_session, order) == "WAITING_CUSTOMER"
    sales = auth_headers("sales")
    assert (await send(client, sales, order)).status_code == 200
    accepted = await client.post(f"/api/orders/{order.id}/customer-answer", headers=sales, json={"accepted": True})
    assert accepted.status_code == 200, accepted.text
    for action, payload in (("recheck_holds", {"valid": True, "changes": []}),
                            ("recheck_plan", {"valid": True, "changes": []}), ("confirm_holds", {}), ("lock_plan", {})):
        await answer(fake_broker, action, payload, order.id)
    order.promised_date = option.finish_date  # the real lock_plan step writes this
    await db_session.commit()
    run = await db_session.scalar(select(WorkflowRun).where(WorkflowRun.order_id == order.id).execution_options(populate_existing=True))
    if run.state != "CONFIRMED":
        await answer(fake_broker, "create_purchase_requests", {"purchase_request_ids": []}, order.id)
    assert await state(db_session, order) == "CONFIRMED"

    final = await draft(db_session, fake_broker, order, option)
    assert await state(db_session, order) == "REPLY_DRAFTED"
    assert final.id != offer.id and final.status == "draft"
    assert "We confirm delivery of purchase order PO-7781 by 02 December 2026." in final.draft_text
    assert (await draft_customer_reply(db_session, order.id, option.id)).customer_message_id == final.id
    await db_session.commit()  # frees the order row for the request below
    assert (await send(client, sales, order)).status_code == 200
    assert await state(db_session, order) == "CUSTOMER_REPLIED"
    await workflow.tick()
