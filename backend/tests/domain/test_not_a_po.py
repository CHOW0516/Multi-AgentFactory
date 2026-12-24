"""Only real purchase orders from the mailbox become orders. Fake AI only."""

import json

from sqlalchemy import select

from app.agents.order.extraction import extract_document
from app.agents.order.intake import Attachment, EmailMetadata, store_documents
from app.agents.order.po_filter import is_po_email
from app.models import AuditLog, Notification, Order, SourceDocument, WorkflowRun
from app.orchestrator import workflow
from tests.domain.test_order import FILES, extraction

KNOWN_SENDER = "Buyer <purchasing@example.test>"


def email(subject="Order", body="", sender=KNOWN_SENDER, message_id="<m-1@example.test>"):
    return EmailMetadata(message_id=message_id, sender=sender, subject=subject, body=body)


def pdf(name="scan.pdf"):
    return Attachment(name, FILES[0].read_bytes())


def body_only(text):
    return Attachment("email-body.txt", text.encode())


def test_rules_keep_po_words_or_real_files_and_skip_the_rest():
    for body in ("Live PO notifications", "PO notes", "PO novelty"):
        assert not is_po_email(email("Release", body), [body_only(body)])
    assert is_po_email(email("", ""), [pdf("ACME-PO-261216-7354.pdf")])
    assert is_po_email(email("", "PO No1234, qty 10"), [body_only("PO No1234, qty 10")])
    # The words, or a number alone, are no order: there is nothing to read.
    for text in ("PO", "Test PO", "PO No1234", "Purchase order"):
        assert not is_po_email(email(text, ""), []) and not is_po_email(email("", text), [body_only(text)])
    phone_ad = "Your new Redmi Note 12 5G is waiting. Shop now."
    assert not is_po_email(email("Redmi Note 12 5G", phone_ad, "Google <no-reply@accounts.google.com>"), [body_only(phone_ad)])
    assert not is_po_email(email("Thanks!", "Thank you, received."), [body_only("Thank you, received.")])
    # A file from a machine sender (receipt, invoice from a shop) is skipped.
    assert not is_po_email(email("Your receipt", "", "notifications@shop.example"), [Attachment("receipt.pdf", b"scan")])
    # A small logo in a signature is not a document.
    assert not is_po_email(email("Hi", "See you."), [Attachment("logo.png", b"x" * 2_000)])

    assert is_po_email(email("Purchase Order 4501"), [body_only("Please supply")])
    assert is_po_email(email("Order", "PO No: 7788, qty 10"), [body_only("PO No: 7788")])
    assert is_po_email(email("New order", "Please see attached"), [pdf()])  # a file from a person
    assert is_po_email(email("Scan", ""), [Attachment("page1.jpg", b"x" * 60_000)])
    assert is_po_email(email("订单", "附件是采购订单"), [pdf()])
    # A real PO file wins even from a machine sender (some ERPs send POs from noreply@).
    assert is_po_email(email("PO-1234 from ERP", "", "noreply@erp.example"), [pdf("PO-1234.pdf")])


async def test_skipped_email_makes_no_order(catalog, db_session):
    orders = await store_documents(
        [body_only("Your new Redmi Note 12 5G is waiting.")],
        email=email("Redmi Note 12 5G", "Your new Redmi Note 12 5G is waiting.", "Google <no-reply@accounts.google.com>"),
    )
    assert orders == []
    assert await db_session.scalar(select(Order)) is None


async def test_upload_without_email_is_never_filtered(catalog, db_session):
    (order,) = await store_documents([pdf("anything.pdf")])
    assert order.status == "RECEIVED"


async def read(fake_ai, db_session, data, mail):
    fake_ai.add_response(text=json.dumps(data))
    (order,) = await store_documents([pdf()], email=mail)
    await extract_document(order.source_document_id)
    order = await db_session.get(Order, order.id)
    await db_session.refresh(order)
    run = WorkflowRun(order_id=order.id, state="EXTRACTED", attempts={})
    order.status = "EXTRACTED"
    db_session.add(run)
    await workflow.apply_result(db_session, order, run, "extract_document", {
        "order_id": str(order.id), "fields_needing_check": ["po_number"], "quotation_mismatches": [],
    })
    await db_session.commit()
    return order, run


async def test_ai_finds_no_po_number_and_no_lines_so_not_a_po(catalog, fake_ai, db_session, client, auth_headers, users):
    data = extraction(po=None, part=None)
    order, run = await read(fake_ai, db_session, data, email("Hello", "Invoice attached"))
    assert order.status == "NOT_PO" and run.state == "NOT_PO"
    assert await db_session.scalar(select(Notification).where(Notification.kind == "field_check")) is None

    detail = (await client.get(f"/api/orders/{order.id}", headers=auth_headers("sales"))).json()
    assert detail["progress"]["outcome"] == "not_po"
    assert "treat_as_po" in {action["code"] for action in detail["progress"]["actions"]}

    back = await client.post(f"/api/orders/{order.id}/treat-as-po", headers=auth_headers("sales"))
    assert back.status_code == 200, back.text
    assert back.json()["status"] == "NEEDS_FIELD_CHECK"
    assert await db_session.scalar(select(AuditLog).where(AuditLog.action == "treat_as_po")) is not None
    again = await client.post(f"/api/orders/{order.id}/treat-as-po", headers=auth_headers("sales"))
    assert again.status_code == 409


async def test_po_number_alone_keeps_it_a_po(catalog, fake_ai, db_session, users):
    order, _ = await read(fake_ai, db_session, extraction(part=None), email("Hello", "see file"))
    assert order.status == "NEEDS_FIELD_CHECK"
    assert await db_session.scalar(select(Notification).where(Notification.kind == "field_check")) is not None


async def test_uploaded_file_with_nothing_found_still_goes_to_review(catalog, fake_ai, db_session):
    fake_ai.add_response(text=json.dumps(extraction(po=None, part=None)))
    (order,) = await store_documents([pdf()])
    await extract_document(order.source_document_id)
    order = await db_session.get(Order, order.id)
    await db_session.refresh(order)
    run = WorkflowRun(order_id=order.id, state="EXTRACTED", attempts={})
    db_session.add(run)
    await workflow.apply_result(db_session, order, run, "extract_document", {
        "order_id": str(order.id), "fields_needing_check": ["po_number"], "quotation_mismatches": [],
    })
    assert order.status == "NEEDS_FIELD_CHECK"


async def junk_order(db_session, make_order, *, sender, subject, body, file_name="email-body.txt", status="SENDER_REVIEW"):
    order = await make_order(status=status)
    document = SourceDocument(
        file_path="/tmp/x", file_name=file_name, mime_type="text/plain", email_message_id=f"<{order.id}@x>",
        email_from=sender, email_subject=subject, email_body=body,
    )
    db_session.add(document)
    await db_session.flush()
    order.source_document_id = document.id
    await db_session.commit()
    return order


async def test_cleanup_moves_only_junk_and_treat_as_po_brings_it_back(
    catalog, db_session, make_order, client, auth_headers, fake_broker
):
    junk = await junk_order(
        db_session, make_order, sender="Google <no-reply@accounts.google.com>", subject="Redmi Note 12 5G",
        body="Shop now",
    )
    real = await junk_order(
        db_session, make_order, sender=KNOWN_SENDER, subject="Purchase order 4501", body="Please supply",
    )
    github = await junk_order(
        db_session, make_order, sender="notifications@github.com", subject="Release v0.2.2",
        body="Live PO notifications. Purchase order review.",
    )
    with_file = await junk_order(
        db_session, make_order, sender=KNOWN_SENDER, subject="", body="", file_name="ACME-PO-261216-7354.pdf",
    )
    upload = await make_order(status="SENDER_REVIEW")  # no email: never touched

    assert (await client.post("/api/orders/not-po-cleanup", headers=auth_headers("sales"))).status_code == 403
    response = await client.post("/api/orders/not-po-cleanup", headers=auth_headers("admin"))
    assert response.status_code == 200, response.text
    assert response.json()["moved"] == 2
    assert set(response.json()["orders"]) == {junk.order_number, github.order_number}
    for order, status in ((junk, "NOT_PO"), (real, "SENDER_REVIEW"), (with_file, "SENDER_REVIEW"), (upload, "SENDER_REVIEW")):
        await db_session.refresh(order)
        assert order.status == status
    assert (await client.post("/api/orders/not-po-cleanup", headers=auth_headers("admin"))).json()["moved"] == 0

    back = await client.post(f"/api/orders/{junk.id}/treat-as-po", headers=auth_headers("sales"))
    assert back.status_code == 200, back.text
    assert back.json()["status"] == "RECEIVED"
    assert fake_broker.published_to("event.order.received")


async def test_treat_as_po_needs_review_permission(catalog, db_session, make_order, client, auth_headers):
    order = await make_order(status="NOT_PO")
    assert (await client.post(f"/api/orders/{order.id}/treat-as-po", headers=auth_headers("store"))).status_code == 403


async def test_new_orders_get_short_running_numbers(catalog, db_session, make_order):
    from datetime import datetime

    year = datetime.now().year
    old = await make_order()
    old.order_number = f"SO-{year}-1306A23032A4441F"  # an older random number is ignored
    await db_session.commit()
    first, second = await store_documents([pdf("a.pdf"), pdf("b.pdf")])
    (third,) = await store_documents([pdf("c.pdf")])
    assert [first.order_number, second.order_number, third.order_number] == [
        f"SO-{year}-0001", f"SO-{year}-0002", f"SO-{year}-0003",
    ]
