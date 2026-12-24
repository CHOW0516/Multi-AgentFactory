"""A PO email from an accepted new sender adds the customer to master data; review then continues."""

import json

from sqlalchemy import func, select

from app.agents.order.extraction import extract_document, new_customer_code
from app.agents.order.intake import Attachment, EmailMetadata, store_documents
from app.models import Customer, ExtractedField, Order, SourceDocument
from tests.domain.test_order import FILES, extraction


def email(sender, message_id="<po-1@example.invalid>"):
    return EmailMetadata(message_id=message_id, sender=sender, subject="PO", body="Please see the attached PO.")


async def read_po(fake_ai, db_session, data, *, mail=None):
    fake_ai.add_response(text=json.dumps(data))
    (order,) = await store_documents([Attachment(FILES[0].name, FILES[0].read_bytes())], email=mail)
    result = await extract_document(order.source_document_id)
    saved = await db_session.get(Order, order.id)
    await db_session.refresh(saved)
    customer_row = await db_session.scalar(
        select(ExtractedField).where(ExtractedField.order_id == order.id, ExtractedField.field_name == "customer_name")
    )
    return saved, result, customer_row


async def test_new_sender_is_added_to_master_data(catalog, fake_ai, db_session, client, auth_headers):
    sender = "Ali <ali@newbuyer.example>"
    order, result, customer_row = await read_po(
        fake_ai, db_session, extraction(customer="New Buyer Sdn Bhd"), mail=email(sender)
    )
    assert order.status == "SENDER_REVIEW"  # store_documents only; the sender check still comes first

    customer = await db_session.scalar(select(Customer).where(Customer.name == "New Buyer Sdn Bhd"))
    assert customer.code == "NEWBUYERSD" and customer.email == "ali@newbuyer.example"
    assert customer.address == "42 Industrial Way"
    assert order.customer_id == customer.id
    assert "customer_name" in result.fields_needing_check
    assert customer_row.check_reason.startswith("New customer NEWBUYERSD added from this email")

    order.status = "NEEDS_FIELD_CHECK"
    await db_session.commit()
    confirm = await client.post(f"/api/orders/{order.id}/fields/confirm", headers=auth_headers("sales"))
    # The customer no longer blocks. Its parts are not in master data yet (PX-14 belongs to ACME).
    assert confirm.status_code == 422
    assert "Customer" not in confirm.json()["detail"] and "part number" in confirm.json()["detail"]

    # The next PO from the same address is trusted and matched, with no second customer.
    fake_ai.add_response(text=json.dumps(extraction(po="PO-200", customer="New Buyer Sdn Bhd")))
    (second,) = await store_documents(
        [Attachment(FILES[0].name, FILES[0].read_bytes())], email=email(sender, "<po-2@example.invalid>")
    )
    assert second.status == "RECEIVED"
    await extract_document(second.source_document_id)
    assert await db_session.scalar(select(func.count()).select_from(Customer).where(Customer.name == "New Buyer Sdn Bhd")) == 1


async def test_known_sender_with_a_different_printed_name_is_matched(catalog, fake_ai, db_session):
    order, result, customer_row = await read_po(
        fake_ai, db_session, extraction(customer="Acme Industries Sdn Bhd"),
        mail=email("Buyer <purchasing@example.test>"),
    )
    assert order.customer_id == catalog.customer.id
    assert customer_row.corrected_value == "ACME"
    assert customer_row.check_reason.startswith("Matched by sender email to customer ACME")
    assert await db_session.scalar(select(func.count()).select_from(Customer)) == 1


async def test_existing_customer_name_changes_nothing(catalog, fake_ai, db_session):
    order, result, customer_row = await read_po(
        fake_ai, db_session, extraction(), mail=email("Someone <someone@elsewhere.example>")
    )
    assert order.customer_id == catalog.customer.id
    assert "customer" not in (customer_row.check_reason or "").lower()
    assert await db_session.scalar(select(func.count()).select_from(Customer)) == 1


async def test_upload_without_email_never_adds_a_customer(catalog, fake_ai, db_session):
    order, result, _ = await read_po(fake_ai, db_session, extraction(customer="Walk In Ltd"))
    assert order.customer_id is None and "customer_name" in result.fields_needing_check
    assert await db_session.scalar(select(func.count()).select_from(Customer)) == 1


def test_new_customer_code_is_unique():
    assert new_customer_code("ACME QA Sdn Bhd", set()) == "ACMEQASDNB"
    assert new_customer_code("Acme", {"ACME", "ACME-2"}) == "ACME-3"
    assert new_customer_code("株式会社", set()) == "CUSTOMER"


async def test_confirm_adds_the_customer_for_an_order_read_before_the_update(
    catalog, fake_ai, db_session, client, auth_headers
):
    # Read without the new step (an upload), then give it a sender like an older email order.
    order, _, _ = await read_po(fake_ai, db_session, extraction(customer="Old Buyer Bhd"))
    document = await db_session.get(SourceDocument, order.source_document_id)
    document.email_from = "Old Buyer <buyer@oldbuyer.example>"
    order.status = "NEEDS_FIELD_CHECK"
    order_id = order.id
    await db_session.commit()

    response = await client.post(f"/api/orders/{order_id}/fields/confirm", headers=auth_headers("sales"))
    # The new customer has no parts yet, so Confirm still stops at the part, but no longer at the customer.
    assert response.status_code == 422
    assert "Customer" not in response.json()["detail"] and "part number" in response.json()["detail"]
    customer = await db_session.scalar(select(Customer).where(Customer.name == "Old Buyer Bhd"))
    assert customer is not None and customer.email == "buyer@oldbuyer.example"  # kept despite the 422


async def test_confirm_adds_no_customer_when_the_order_already_has_one(catalog, fake_ai, db_session, client, auth_headers):
    # The order was read for ACME; then ACME was renamed in master data (as the Gmail test setup did to CORAL).
    order, _, _ = await read_po(fake_ai, db_session, extraction(customer="ACME"))
    assert order.customer_id == catalog.customer.id
    document = await db_session.get(SourceDocument, order.source_document_id)
    document.email_from = "Buyer <buyer@acme-real.example>"
    order.status = "NEEDS_FIELD_CHECK"
    catalog.customer.code, catalog.customer.name = "LOUIS", "Louis Precision"
    order_id = order.id
    await db_session.commit()

    response = await client.post(f"/api/orders/{order_id}/fields/confirm", headers=auth_headers("sales"))
    assert response.status_code == 422 and "Customer" in response.json()["detail"]
    assert await db_session.scalar(select(func.count()).select_from(Customer)) == 1  # no second customer
    row = await db_session.scalar(
        select(ExtractedField).where(ExtractedField.order_id == order_id, ExtractedField.field_name == "customer_name")
    )
    await db_session.refresh(row)
    assert "linked to LOUIS (Louis Precision) but the PO names ACME" in row.check_reason


async def test_sales_adds_the_customer_of_an_uploaded_po(catalog, fake_ai, db_session, client, auth_headers):
    order, _, _ = await read_po(fake_ai, db_session, extraction(customer="Walk In Ltd"))
    order.status = "NEEDS_FIELD_CHECK"
    order_id = order.id
    await db_session.commit()
    path = f"/api/orders/{order_id}/new-customer"
    confirm = f"/api/orders/{order_id}/fields/confirm"
    blocked = await client.post(confirm, headers=auth_headers("sales"))
    assert blocked.status_code == 422 and "Add as new customer" in blocked.json()["detail"]

    assert (await client.post(path, headers=auth_headers("store"), json={"name": "Walk In Ltd"})).status_code == 403
    assert (await client.post(path, headers=auth_headers("sales"), json={"name": "  "})).status_code == 422
    added = await client.post(path, headers=auth_headers("sales"), json={"name": " Walk In Ltd "})
    assert added.status_code == 201, added.text
    assert (added.json()["name"], added.json()["code"]) == ("Walk In Ltd", "WALKINLTD")
    for name in ("walk in ltd", "WALKINLTD", "ACME"):  # never a second customer for the same name or code
        assert (await client.post(path, headers=auth_headers("sales"), json={"name": name})).status_code == 409

    # The customer no longer blocks. The part of this new customer is still missing.
    still = await client.post(confirm, headers=auth_headers("sales"))
    assert still.status_code == 422
    assert "Customer name" not in still.json()["detail"] and "part number" in still.json()["detail"]


async def test_no_customer_is_added_outside_the_field_check(catalog, make_order, client, auth_headers):
    order = await make_order(status="PLANNED")
    answer = await client.post(f"/api/orders/{order.id}/new-customer", headers=auth_headers("sales"), json={"name": "New Ltd"})
    assert answer.status_code == 409


async def test_a_colleague_who_forwards_a_po_is_not_the_customer(catalog, fake_ai, db_session, client, auth_headers):
    order, _, _ = await read_po(  # the test users are all @test.local
        fake_ai, db_session, extraction(customer="Forwarded Buyer"), mail=email("Mei <mei@test.local>")
    )
    assert order.customer_id is None
    assert await db_session.scalar(select(func.count()).select_from(Customer)) == 1
    order.status = "NEEDS_FIELD_CHECK"
    order_id = order.id
    await db_session.commit()
    added = await client.post(
        f"/api/orders/{order_id}/new-customer", headers=auth_headers("sales"), json={"name": "Forwarded Buyer"}
    )
    customer = await db_session.scalar(select(Customer).where(Customer.name == "Forwarded Buyer"))
    assert added.status_code == 201 and customer.email is None


async def test_a_claimed_customer_name_from_another_address_is_flagged(catalog, fake_ai, db_session):
    order, result, customer_row = await read_po(
        fake_ai, db_session, extraction(), mail=email("Acme <x@evil.example>")
    )
    assert "customer_name" in result.fields_needing_check
    assert customer_row.check_reason.startswith("Sent from x@evil.example, which is not on file for ACME")
    _, _, customer_row = await read_po(
        fake_ai, db_session, extraction(), mail=email("Bob <bob@example.test>", "<po-2@example.invalid>")
    )
    assert "not on file" not in (customer_row.check_reason or "")  # a second contact on the customer's own domain


async def test_the_button_keeps_the_address_of_an_emailed_po(catalog, fake_ai, db_session, client, auth_headers):
    order, _, _ = await read_po(fake_ai, db_session, extraction(customer=""), mail=email("Ali <Ali@NewBuyer.example>"))
    order.status = "NEEDS_FIELD_CHECK"
    order_id = order.id
    await db_session.commit()
    added = await client.post(
        f"/api/orders/{order_id}/new-customer", headers=auth_headers("sales"), json={"name": "New Buyer"}
    )
    assert added.status_code == 201, added.text
    customer = await db_session.scalar(select(Customer).where(Customer.name == "New Buyer"))
    assert customer.email == "ali@newbuyer.example"


async def test_lists_say_who_an_unmatched_order_is_from(catalog, db_session, client, auth_headers):
    (order,) = await store_documents(
        [Attachment(FILES[0].name, FILES[0].read_bytes())], email=email("Ali <ali@newbuyer.example>")
    )
    assert order.status == "SENDER_REVIEW"
    headers = auth_headers("sales")
    for path in ("/api/orders", "/api/orders?search=newbuyer"):
        page = (await client.get(path, headers=headers)).json()
        assert page["total"] == 1, path
        assert (page["items"][0]["customer_name"], page["items"][0]["customer_hint"]) == (None, "Ali <ali@newbuyer.example>")
    assert (await client.get(f"/api/orders/{order.id}", headers=headers)).json()["customer_hint"] == "Ali <ali@newbuyer.example>"
    sheet = (await client.get("/api/master-sheet?search=newbuyer", headers=headers)).json()
    assert [row["customer_hint"] for row in sheet["items"]] == ["Ali <ali@newbuyer.example>"]
