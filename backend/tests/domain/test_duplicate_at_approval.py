"""The approval page names the other order when the same PO was sent twice."""

import pytest

from app.models import Approval


@pytest.mark.parametrize("status, revision, number, shown", [
    ("PLANNED", None, "po-7 ", True),
    ("COMPLETED", None, "PO-7", True),
    ("CANCELLED", None, "PO-7", False),
    ("REJECTED", None, "PO-7", False),
    ("PLANNED", "B", "PO-7", False),
    ("PLANNED", None, "PO-8", False),
])
async def test_approval_names_the_first_order_of_a_duplicate_po(
    catalog, make_order, db_session, client, auth_headers, status, revision, number, shown
):
    first = await make_order(status=status, po_number=number)
    first.po_revision = revision
    second = await make_order(status="WAITING_APPROVAL", po_number="PO-7")
    approval = Approval(order_id=second.id, approval_type="order")
    db_session.add(approval)
    await db_session.commit()
    pack = await client.get(f"/api/approvals/{approval.id}", headers=auth_headers("manager"))
    assert pack.status_code == 200, pack.text
    expected = [{"id": str(first.id), "order_number": first.order_number, "status": status}] if shown else []
    assert pack.json()["duplicate_orders"] == expected
