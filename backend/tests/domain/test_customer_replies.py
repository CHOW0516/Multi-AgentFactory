"""Customer replies to counter-offers become replies, not new orders. Fake AI only."""

import json
from email.message import EmailMessage
from pathlib import Path

import pytest
from sqlalchemy import func, select

from app.agents.order import mail
from app.agents.order.intake import Attachment, store_documents
from app.agents.order.replies import mentions
from app.core.config import get_settings
from app.models import CustomerMessage, CustomerReply, Notification, Order, WorkflowRun
from app.models.mail import InboundMessage
from app.orchestrator.attention import attention_items


@pytest.fixture(autouse=True)
def _force_imap_source(monkeypatch):
    monkeypatch.setattr(get_settings(), "mail_source", "imap")
    monkeypatch.setattr(get_settings(), "imap_host", "mock.invalid")

PO_FILE = Path(__file__).parent / "fixtures" / "pos" / "01-standard.pdf"


class Mailbox:
    """Serves the same email under two UIDs, like test_order.Mailbox."""

    def __init__(self, raw):
        self.raw = raw
        self.seen = []

    def uid(self, command, *args):
        if command == "SEARCH":
            return "OK", [b"1 2"]
        if command == "FETCH":
            return "OK", [(b"metadata", self.raw)]
        self.seen.append(args[0])
        return "OK", [b""]

    def logout(self):
        return "BYE", []


PO = "PO-7788"


def reply_email(
    body="Yes, the new date of 20 December is fine for us.",
    *,
    sender="purchasing@example.test",
    subject=f"Re: Purchase order {PO}",
    message_id="<reply-1@example.test>",
    with_pdf=False,
    quoted=True,
):
    message = EmailMessage()
    message["Message-ID"] = message_id
    message["From"] = sender
    message["Subject"] = subject
    quote = "\n\n> We can deliver purchase order PO-7788 by 20 December 2026." if quoted else ""
    message.set_content(body + quote)
    if with_pdf:
        message.add_attachment(
            PO_FILE.read_bytes(), maintype="application", subtype="pdf", filename=PO_FILE.name
        )
    return message.as_bytes()


def verdict(value="accepts", quote="Yes, the new date of 20 December is fine for us.", confidence=0.93):
    return json.dumps({"verdict": value, "confidence": confidence, "quote": quote})


async def waiting(db_session, make_order):
    order = await make_order(status="WAITING_CUSTOMER", po_number=PO)
    db_session.add(
        CustomerMessage(
            order_id=order.id,
            subject=f"Purchase order {PO}",
            draft_text="We can deliver purchase order PO-7788 by 20 December 2026.",
        )
    )
    await db_session.commit()
    return order


async def poll(monkeypatch, raw):
    mailbox = Mailbox(raw)
    monkeypatch.setattr(mail, "open_mailbox", lambda: mailbox)
    await mail.poll_once()
    return mailbox


async def count(db_session, model):
    return await db_session.scalar(select(func.count()).select_from(model))


async def test_reply_is_saved_not_turned_into_an_order(
    catalog, make_order, monkeypatch, db_session, fake_ai, fake_broker, users
):
    order = await waiting(db_session, make_order)
    orders_before = await count(db_session, Order)
    fake_ai.add_response(text=verdict())
    mailbox = await poll(monkeypatch, reply_email())
    # The same email shows up twice (Mailbox returns two UIDs): saved once, and both marked seen.
    assert mailbox.seen == [b"1", b"2"]
    assert await count(db_session, Order) == orders_before
    (reply,) = list(await db_session.scalars(select(CustomerReply)))
    assert reply.order_id == order.id and reply.verdict == "accepts" and reply.status == "open"
    assert reply.quote.startswith("Yes, the new date")
    prompt = fake_ai.requests[0]["messages"][-1]["content"]
    assert "We can deliver purchase order PO-7788" in prompt  # our offer, given separately
    assert "> We can deliver" not in prompt  # quoted lines are not sent as the customer's words
    note = await db_session.scalar(select(Notification).where(Notification.kind == "customer_reply"))
    assert note.user_id == users["sales"].id and note.link == f"/orders/{order.id}"
    assert "accepts the new date" in note.title
    items = await attention_items(db_session)
    assert [item["kind"] for item in items if order.order_number in item["title"]] == ["customer_replied"]


async def test_unknown_sender_or_no_reference_goes_through_intake(
    catalog, make_order, monkeypatch, db_session, fake_ai, fake_broker, users
):
    await waiting(db_session, make_order)
    before = await count(db_session, Order)
    await poll(monkeypatch, reply_email(sender="someone@other.test", message_id="<a@x>"))
    await poll(
        monkeypatch, reply_email(body="Hello", subject="Another matter", message_id="<b@x>", quoted=False)
    )
    assert await count(db_session, CustomerReply) == 0
    # The first email only answers about a PO and "Hello" says nothing: neither carries an order.
    assert await count(db_session, Order) == before
    # The customer's "Hello" still shows in Factory Mail, also with an IMAP mailbox.
    row = await db_session.scalar(select(InboundMessage).where(InboundMessage.subject == "Another matter"))
    assert row.status == "processed" and row.order_id is None
    assert not fake_ai.requests


async def test_reply_with_a_po_file_still_goes_through_intake(
    catalog, make_order, monkeypatch, db_session, fake_ai, fake_broker, users
):
    await waiting(db_session, make_order)
    before = await count(db_session, Order)
    fake_ai.add_response(text=verdict("question", "Revised PO attached."))
    await poll(monkeypatch, reply_email("Revised PO attached.", with_pdf=True))
    assert await count(db_session, CustomerReply) == 1
    assert await count(db_session, Order) == before + 1
    assert len(fake_broker.published_to("event.order.received")) == 1


async def test_ai_failure_leaves_the_reply_unread(
    catalog, make_order, monkeypatch, db_session, fake_ai, fake_broker, users
):
    await waiting(db_session, make_order)
    fake_ai.add_response(text="not json")
    await poll(monkeypatch, reply_email())
    reply = await db_session.scalar(select(CustomerReply))
    assert reply.verdict == "unread" and reply.quote is None and reply.status == "open"


async def test_short_po_number_does_not_match_other_text(
    catalog, make_order, monkeypatch, db_session, fake_ai, fake_broker, users
):
    order = await make_order(status="WAITING_CUSTOMER", po_number="12")
    await poll(monkeypatch, reply_email(body="We need 12 more parts", subject="New request", quoted=False))
    assert await count(db_session, CustomerReply) == 0
    # A longer number that only contains the PO number is not a match either.
    order.po_number = "7788"
    await db_session.commit()
    await poll(
        monkeypatch, reply_email(body="About PO-77881", subject="Hi", message_id="<c@x>", quoted=False)
    )
    assert await count(db_session, CustomerReply) == 0


async def handle(client, headers, reply, action):
    return await client.post(
        f"/api/customer-replies/{reply.id}/handle", headers=headers, json={"action": action}
    )


async def test_sales_confirms_accept_and_the_order_moves_on(
    catalog, make_order, monkeypatch, db_session, fake_ai, fake_broker, client, auth_headers
):
    order = await waiting(db_session, make_order)
    fake_ai.add_response(text=verdict())
    await poll(monkeypatch, reply_email())
    listed = await client.get(f"/api/orders/{order.id}/customer-replies", headers=auth_headers("sales"))
    assert listed.status_code == 200, listed.text
    (item,) = listed.json()
    assert item["verdict"] == "accepts" and item["confidence"] == 0.93
    assert (
        await client.get(f"/api/orders/{order.id}/customer-replies", headers=auth_headers("store"))
    ).status_code == 403
    reply = await db_session.scalar(select(CustomerReply))
    assert (await handle(client, auth_headers("manager"), reply, "accept")).status_code == 403
    response = await handle(client, auth_headers("sales"), reply, "accept")
    assert response.status_code == 200, response.text
    assert response.json()["status"] == "accepted"
    await db_session.refresh(order)
    assert order.status == "RECHECKING"
    assert (await handle(client, auth_headers("sales"), reply, "ignore")).status_code == 409


async def test_ignore_leaves_the_order_waiting(
    catalog, make_order, monkeypatch, db_session, fake_ai, fake_broker, client, auth_headers
):
    order = await waiting(db_session, make_order)
    fake_ai.add_response(text=verdict("not_about_order", "Can you send the invoice?"))
    await poll(monkeypatch, reply_email("Can you send the invoice?"))
    reply = await db_session.scalar(select(CustomerReply))
    response = await handle(client, auth_headers("sales"), reply, "ignore")
    assert response.status_code == 200, response.text
    await db_session.refresh(order)
    assert order.status == "WAITING_CUSTOMER"
    run = await db_session.scalar(select(WorkflowRun).where(WorkflowRun.order_id == order.id))
    assert run is None or run.state == "WAITING_CUSTOMER"


async def test_reject_cancels_the_order(
    catalog, make_order, monkeypatch, db_session, fake_ai, fake_broker, client, auth_headers
):
    order = await waiting(db_session, make_order)
    fake_ai.add_response(text=verdict("rejects", "We cannot wait that long."))
    await poll(monkeypatch, reply_email("We cannot wait that long."))
    reply = await db_session.scalar(select(CustomerReply))
    assert (await handle(client, auth_headers("sales"), reply, "reject")).status_code == 200
    await db_session.refresh(order)
    assert order.status == "CANCELLED"


async def test_upload_is_not_treated_as_a_reply(catalog, make_order, db_session, fake_broker):
    await waiting(db_session, make_order)
    (order,) = await store_documents([Attachment(PO_FILE.name, PO_FILE.read_bytes())])
    assert order.status == "RECEIVED"


def test_reference_matching():
    assert mentions("7788", "Re: PO-7788 new date")
    assert mentions("po-7788", "about PO-7788.")
    assert not mentions("7788", "PO-77881")
    assert not mentions("12", "PO 12")  # too short to trust
    assert not mentions(None, "anything")
