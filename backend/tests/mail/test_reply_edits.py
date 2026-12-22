import asyncio
import uuid

from sqlalchemy import select

from app.models import CustomerMessage
from tests.mail.test_outbound import proposal
from tests.mail.test_reply_send import SEND, TEXT, drafted, reviewed_post


async def test_edit_creates_new_reviewable_revision(client, db_session, auth_headers, mail_order, connection, gmail):
    draft = await drafted(db_session, mail_order, inbound=True)
    url = f"/api/orders/{mail_order.id}/customer-message"
    sales = auth_headers("sales")
    old = (await client.get(url, headers=sales)).json()
    edits = {"message_id": str(draft.id), "opening": "您好，感谢您的订单。", "closing": "Regards,\nSales"}
    assert (await client.patch(url, json=edits, headers=auth_headers("store"))).status_code == 403
    results = await asyncio.gather(*(client.patch(url, json={**edits, "closing": name}, headers=sales)
                                     for name in ("Sales", "Customer service")))
    assert sorted(r.status_code for r in results) == [200, 409], [r.text for r in results]
    saved = next(r.json() for r in results if r.status_code == 200)
    assert saved["id"] != old["id"] and saved["draft_text"].startswith("您好")
    assert TEXT.split("\n\n")[-2] in saved["draft_text"] and not gmail.calls.count(SEND)
    stale = {"message_id": old["id"], "recipient": old["send_to"], "subject": old["subject"], "draft_text": TEXT}
    assert (await client.post(url + "/send", json=stale, headers=sales)).status_code == 409
    assert (await reviewed_post(client, url + "/send", sales)).status_code == 200
    assert gmail.calls.count(SEND) == 1
    assert (await client.patch(url, json={**edits, "message_id": saved["id"]}, headers=sales)).status_code == 409
    assert await db_session.scalar(select(CustomerMessage.draft_text).where(CustomerMessage.id == draft.id)) == TEXT


async def test_unknown_delivery_blocks_edit(client, db_session, auth_headers, mail_order, connection, gmail):
    draft = await drafted(db_session, mail_order)
    url = f"/api/orders/{mail_order.id}/customer-message"
    gmail.routes[SEND] = {}
    sales = auth_headers("sales")
    assert (await reviewed_post(client, url + "/send", sales)).status_code == 409
    result = await client.patch(url, json={"message_id": str(draft.id), "opening": "Hi", "closing": "Sales"}, headers=sales)
    assert result.status_code == 409 and gmail.calls.count(SEND) == 1


async def test_stale_proposal_and_bundled_email_cannot_send(client, db_session, auth_headers, mail_order, users, connection, gmail):
    row, first = await proposal(db_session, users, mail_order)
    _, second = await proposal(db_session, users, mail_order)
    first.bundle_id = second.bundle_id = uuid.uuid4()
    row.subject = "Changed after approval preview"
    await db_session.commit()
    sales = auth_headers("sales")
    base = "/api/action-proposals"
    body = {"decision": "approve"}
    response = await client.post(f"{base}/bundles/{first.bundle_id}/decision", headers=sales, json=body)
    assert response.status_code == 409
    result = await client.post(f"{base}/{first.id}/decision", headers=sales, json=body)
    await db_session.refresh(first)
    assert result.status_code == 409 and first.status == "stale" and SEND not in gmail.calls
