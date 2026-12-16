"""Ping's "Add part" card: add a missing PO part, copying routing and materials from a similar part."""

from decimal import Decimal
from uuid import uuid4

import pytest
from sqlalchemy import select

from app.api.action_proposals import draft
from app.models import AuditLog, BomLine, Customer, ExtractedField, OrderLine, Part, Routing, User
from tests.domain.test_chat_actions import ask, decide
from tests.domain.test_chat_approvals import field_check_order, proposal_of
from tests.domain.test_order import extraction


async def give_recipe(db_session, catalog):
    db_session.add_all([
        Routing(part_id=catalog.part.id, step_number=1, machine_type="cnc_mill", setup_minutes=30,
                cycle_seconds_per_part=Decimal("90")),
        Routing(part_id=catalog.part.id, step_number=2, machine_type="qc_station", setup_minutes=0,
                cycle_seconds_per_part=Decimal("20")),
        BomLine(part_id=catalog.part.id, material_id=catalog.material.id, quantity_per_part=Decimal("0.5"),
                scrap_rate=Decimal("0.02")),
    ])
    await db_session.commit()


async def test_add_part_card_copies_the_most_similar_part(catalog, fake_ai, db_session, client, auth_headers):
    await give_recipe(db_session, catalog)
    order = await field_check_order(fake_ai, db_session, extraction(part="PX-15"))
    admin = auth_headers("admin")

    proposal = proposal_of(await ask(client, fake_ai, admin, "add_part", {}, order_id=str(order.id)))
    change = proposal["change"]
    assert proposal["kind"] == "add_part" and proposal["status"] == "pending"
    assert change["part_number"] == "PX-15" and change["revision"] == "A" and change["customer"] == "ACME"
    assert change["copy_from"]["part_number"] == "PX-14"
    assert [step["machine_type"] for step in change["copy_from"]["routing"]] == ["cnc_mill", "qc_station"]
    assert not await db_session.scalar(select(Part.id).where(Part.part_number == "PX-15"))  # drafting adds nothing

    assert (await decide(client, auth_headers("manager"), proposal["id"])).status_code == 403  # no master_data.manage
    applied = await decide(client, admin, proposal["id"])
    assert applied.json()["status"] == "applied", applied.text

    part = await db_session.scalar(select(Part).where(Part.part_number == "PX-15"))
    assert part.customer_id == catalog.customer.id and part.revision == "A"
    steps = list(await db_session.scalars(select(Routing).where(Routing.part_id == part.id).order_by(Routing.step_number)))
    assert [(step.machine_type, step.setup_minutes) for step in steps] == [("cnc_mill", 30), ("qc_station", 0)]
    bom = (await db_session.scalars(select(BomLine).where(BomLine.part_id == part.id))).one()
    assert bom.material_id == catalog.material.id and bom.quantity_per_part == Decimal("0.5")
    assert await db_session.scalar(
        select(AuditLog.id).where(AuditLog.entity == "parts", AuditLog.entity_id == str(part.id))
    )


    # Now the field check passes.
    confirm = proposal_of(await ask(client, fake_ai, admin, "confirm_fields", {}, order_id=str(order.id)))
    assert (await decide(client, admin, confirm["id"])).json()["status"] == "applied"


async def test_chow_part_can_be_added_and_confirmed_without_changing_acme(catalog, fake_ai, db_session, client, auth_headers):
    catalog.part.part_number = "ACME-1210"
    chow = Customer(code="CHOWENGINE", name="Chow Engineering")
    db_session.add(chow)
    await give_recipe(db_session, catalog)
    order = await field_check_order(fake_ai, db_session, extraction(
        po="CHOW-PO-002", customer=chow.name, part="ACME-1210", quantity="200", price="54.37"
    ))
    url = f"/api/orders/{order.id}/fields/confirm"
    sales, admin = auth_headers("sales"), auth_headers("admin")
    blocked = await client.post(url, headers=sales)
    assert blocked.status_code == 422
    assert "ACME-1210 rev A" in blocked.text and "CHOWENGINE" in blocked.text
    proposal = proposal_of(await ask(client, fake_ai, admin, "add_part", {}, order_id=str(order.id)))
    assert proposal["change"]["customer"] == chow.code
    assert proposal["change"]["copy_from"] is None
    applied = await decide(client, admin, proposal["id"])
    assert applied.json()["status"] == "applied", applied.text
    confirmed = await client.post(url, headers=sales)
    assert confirmed.status_code == 200, confirmed.text
    line = await db_session.scalar(select(OrderLine).where(OrderLine.order_id == order.id))
    part = await db_session.get(Part, line.part_id)
    assert part.customer_id == chow.id and part.revision == "A"
    await db_session.refresh(catalog.part)
    assert catalog.part.customer_id == catalog.customer.id and part.id != catalog.part.id


async def test_saved_customer_correction_invalidates_pending_part(catalog, fake_ai, db_session, client, auth_headers):
    chow = Customer(code="CHOWENGINE", name="Chow Engineering")
    db_session.add(chow)
    await db_session.commit()
    order = await field_check_order(fake_ai, db_session, extraction(part="NEW-1210"))
    admin = auth_headers("admin")
    proposal = proposal_of(await ask(client, fake_ai, admin, "add_part", {}, order_id=str(order.id)))
    field = await db_session.scalar(select(ExtractedField).where(
        ExtractedField.order_id == order.id, ExtractedField.field_name == "customer_name"))
    field.corrected_value = chow.code
    await db_session.commit()
    stale = await decide(client, admin, proposal["id"])
    assert stale.json()["status"] == "stale"
    assert not await db_session.scalar(select(Part.id).where(Part.part_number == "NEW-1210"))
    fresh = proposal_of(await ask(client, fake_ai, admin, "add_part", {}, order_id=str(order.id)))
    assert fresh["change"]["customer"] == chow.code

async def test_add_part_card_copies_a_named_part(catalog, fake_ai, db_session, users):
    await give_recipe(db_session, catalog)
    order = await field_check_order(fake_ai, db_session, extraction(part="ZZ-900"))
    admin = await db_session.get(User, users["admin"].id)
    proposal = await draft(db_session, admin, "add_part", {"copy_from": "px-14"}, order.id, order.id)
    assert proposal.change["copy_from"]["part_number"] == "PX-14"
    with pytest.raises(ValueError, match="No part NOPE"):
        await draft(db_session, admin, "add_part", {"copy_from": "NOPE"}, order.id, uuid4())


async def test_add_part_card_without_a_similar_part(catalog, fake_ai, db_session, users):
    # PX-14 has no routing, so there is nothing to copy.
    order = await field_check_order(fake_ai, db_session, extraction(part="PX-15"))
    admin = await db_session.get(User, users["admin"].id)
    proposal = await draft(db_session, admin, "add_part", {}, order.id, order.id)
    assert proposal.change["copy_from"] is None


async def test_add_part_card_when_nothing_is_missing(catalog, fake_ai, db_session, users):
    order = await field_check_order(fake_ai, db_session, extraction())
    admin = await db_session.get(User, users["admin"].id)
    with pytest.raises(ValueError, match="already in master data"):
        await draft(db_session, admin, "add_part", {}, order.id, order.id)


async def test_add_part_card_needs_the_customer(catalog, fake_ai, db_session, users):
    order = await field_check_order(fake_ai, db_session, extraction(customer="Nobody Ltd", part="PX-15"))
    admin = await db_session.get(User, users["admin"].id)
    with pytest.raises(ValueError, match="customer of this order is not in master data"):
        await draft(db_session, admin, "add_part", {}, order.id, order.id)


async def test_add_part_card_goes_stale_if_part_added_elsewhere(catalog, fake_ai, db_session, client, auth_headers):
    order = await field_check_order(fake_ai, db_session, extraction(part="PX-15"))
    admin = auth_headers("admin")
    proposal = proposal_of(await ask(client, fake_ai, admin, "add_part", {}, order_id=str(order.id)))
    db_session.add(Part(part_number="PX-15", revision="A", customer_id=catalog.customer.id))
    await db_session.commit()
    stale = (await decide(client, admin, proposal["id"])).json()
    assert stale["status"] == "stale" and "already in master data" in stale["result"]["reason"]


async def test_add_part_card_adds_a_new_revision_of_a_known_part(catalog, fake_ai, db_session, client, auth_headers):
    # Master data has PX-14 rev A; the PO asks for rev C. Rev C counts as missing and copies rev A's recipe.
    from tests.domain.test_order import field

    await give_recipe(db_session, catalog)
    new_revision = extraction()
    new_revision["lines"][0]["revision"] = field("C")
    order = await field_check_order(fake_ai, db_session, new_revision)
    admin = auth_headers("admin")

    proposal = proposal_of(await ask(client, fake_ai, admin, "add_part", {}, order_id=str(order.id)))
    change = proposal["change"]
    assert change["part_number"] == "PX-14" and change["revision"] == "C"
    assert (change["copy_from"]["part_number"], change["copy_from"]["revision"]) == ("PX-14", "A")
    assert (await decide(client, admin, proposal["id"])).json()["status"] == "applied"
    assert await db_session.scalar(select(Part.id).where(Part.part_number == "PX-14", Part.revision == "C"))

    confirm = proposal_of(await ask(client, fake_ai, admin, "confirm_fields", {}, order_id=str(order.id)))
    assert (await decide(client, admin, confirm["id"])).json()["status"] == "applied"
