import json
from uuid import uuid4

import pytest
from sqlalchemy import func, select

from app.agents.order.extraction import PurchaseOrder, check_against_document, field_rows
from app.models import AuditLog, BomLine, ExtractedField, Material, OrderLine, WorkflowRun
from app.orchestrator.stated_material import compare, read_words
from tests.domain.test_order import extraction, field

STOCK = ["AL6061-RD-20", "AL6061-RD-30", "AL6061-PL-10", "AL6061-PL-20", "AL7075-PL-15", "SS304-RD-16", "SS304-RD-20",
         "SS304-PL-12", "SS316-RD-20", "BR-C360-RD-12", "POM-RD-25", "SPCC-SH-1.2", "SS304-SH-1.5", "GI-SH-1.0"]
CATALOG = [Material(id=uuid4(), code=code, name=code, unit="m" if "-RD-" in code else "kg") for code in STOCK]
ALLOYS = {"6061", "7075", "304", "316", "C360", "POM", "SPCC", "GI"}


def rows(*codes):
    return [row for row in CATALOG if row.code in codes]


@pytest.mark.parametrize(("text", "alloys", "form", "dimension", "size"), [
    ("Aluminium 6061-T6 round bar Ø20", {"6061"}, "RD", 20, ""),
    ("AL6061 T6 ROD DIA. 20 MM", {"6061"}, "RD", 20, ""),
    ("SUS304 plate 200 x 100 x 12 mm", {"304"}, "PL", 12, "200 x 100 x 12"),
    ("SUS304 plate t=12", {"304"}, "PL", 12, ""),
    ("SPCC sheet 1.2t", {"SPCC"}, "SH", 1.2, ""),
    ("Black acetal", {"POM"}, None, None, ""),
    ("Galvanized steel sheet 1.0mm", {"GI"}, "SH", 1, ""),
    ("SS316L round bar 20mm", set(), "RD", 20, ""),  # 316L is another grade than 316
    ("AL6061 or AL7075", {"6061", "7075"}, None, None, ""),
    ('AL6061 round bar 1" dia', {"6061"}, "RD", None, ""),  # inches are not compared with millimetres
    ("EN8 steel", set(), None, None, ""),
])
def test_read_words(text, alloys, form, dimension, size):
    words = read_words(text, ALLOYS)
    assert (words.alloys, words.form, words.size) == (alloys, form, size)
    assert (None if words.dimension is None else float(words.dimension)) == dimension


@pytest.mark.parametrize(("text", "saved", "status", "suggestion"), [
    ("AL 6061-T6", ["AL6061-RD-20"], "match", None),
    ("6061 round bar 20mm", ["AL6061-RD-20"], "match", None),
    ("SUS304", ["AL6061-RD-20"], "differs", "SS304-RD-20"),  # the same bar in the stated alloy
    ("AL6061 round bar Ø30", ["AL6061-RD-20"], "differs", "AL6061-RD-30"),
    ("AL6061 round bar Ø45", ["AL6061-RD-20"], "differs", None),
    ("SUS304 plate", ["AL6061-RD-20"], "differs", None),  # no 20 mm plate, so no guess
    ("EN8", ["AL6061-RD-20"], "unknown", None),
    ("AL6061 or AL7075", ["AL6061-RD-20"], "unknown", None),
    ("SS316 round bar 20mm", [], "differs", "SS316-RD-20"),
])
def test_compare(text, saved, status, suggestion):
    result = compare("po", text, "P-1", rows(*saved), CATALOG)
    assert result.status == status
    assert (result.suggestion.code if result.suggestion else None) == suggestion


def test_match_carries_the_stated_grade_and_size():
    bar = compare("po", "AL6061-T6", None, rows("AL6061-RD-20"), CATALOG).saved[0]
    assert (bar.grade, bar.size) == ("6061-T6", "20")
    plate = compare("po", "SUS304 plate 200 x 100 x 12", None, rows("SS304-PL-12"), CATALOG).saved[0]
    assert (plate.grade, plate.size) == ("304", "200 x 100 x 12")


def test_po_material_is_kept_only_when_printed():
    data = extraction()
    plain = field_rows(uuid4(), PurchaseOrder.model_validate(data))
    assert not any(row.field_name.endswith(".material") for row in plain)  # older readings have no material
    data["lines"][0]["material"] = field("AL6061-T6", confidence=0.4)
    for printed, kept in (("Material: AL6061-T6", "AL6061-T6"), ("Mounting plate", None)):
        saved = field_rows(uuid4(), PurchaseOrder.model_validate(data))
        check_against_document(saved, [{"type": "text", "text": printed}])
        row = next(row for row in saved if row.field_name == "lines[0].material")
        assert row.value == kept and not row.needs_check


@pytest.fixture
async def designing(db_session, catalog, make_order):
    catalog.material.code = "AL6061-RD-20"
    catalog.material.unit = "m"
    db_session.add_all([
        BomLine(part_id=catalog.part.id, material_id=catalog.material.id, quantity_per_part=1),
        Material(code="SS304-RD-20", name="Stainless 304 round bar 20mm", unit="m"),
    ])
    order = await make_order(status="DESIGNING", po_number=f"PO-{uuid4().hex[:8]}")
    db_session.add(WorkflowRun(order_id=order.id, state="DESIGNING", attempts={}))
    await db_session.commit()
    return order


async def test_po_material_fills_design_and_skips_the_drawing(client, auth_headers, db_session, designing, fake_ai):
    planner, base = auth_headers("planner"), f"/api/orders/{designing.id}/design"
    db_session.add(ExtractedField(order_id=designing.id, field_name="lines[0].material", value="AL6061-T6 round bar Ø20", confidence=1))
    await db_session.commit()
    plan = (await client.get(base, headers=planner)).json()
    assert (plan["materials"][0]["grade"], plan["materials"][0]["size"]) == ("6061-T6", "20")
    drawing = await client.post(base + "/drawings", headers=planner, files={"file": ("a.pdf", b"%PDF-1.4\n% a\n")})
    result = (await client.post(f"{base}/drawings/{drawing.json()['id']}/read-material", headers=planner)).json()
    assert not result["needs_drawing"] and [item["source"] for item in result["items"]] == ["po"]
    assert not fake_ai.requests  # the PO says it: nothing is paid


async def test_drawing_is_read_once_and_a_difference_is_only_shown(client, auth_headers, db_session, designing, fake_ai):
    planner, base = auth_headers("planner"), f"/api/orders/{designing.id}/design"
    before = (await client.get(base + "/stated-materials", headers=planner)).json()
    assert before == {"items": [], "needs_drawing": True, "drawing_read": False}
    drawing = (await client.post(base + "/drawings", headers=planner, files={"file": ("b.pdf", b"%PDF-1.4\n% b\n")})).json()
    path = f"{base}/drawings/{drawing['id']}/read-material"
    assert (await client.post(path, headers=auth_headers("sales"))).status_code == 403

    fake_ai.add_response("not json")
    failed = await client.post(path, headers=planner)
    assert failed.status_code == 503 and "by hand" in failed.json()["detail"]

    fake_ai.add_response(json.dumps({"material": "SUS304", "stock_size": None, "part_number": "OTHER"}))
    for _ in range(2):
        result = (await client.post(path, headers=planner)).json()
        item, = result["items"]
        assert (item["source"], item["status"], item["suggestion"]["code"]) == ("drawing", "differs", "SS304-RD-20")
    assert len(fake_ai.requests) == 2  # the failed try and one reading
    assert await db_session.scalar(select(func.count(AuditLog.id)).where(
        AuditLog.action == "read_drawing", AuditLog.entity_id == str(designing.id))) == 1
    assert (await client.get(base + "/stated-materials", params={"drawing_id": drawing["id"]}, headers=planner)).json() == result
    plan = (await client.get(base, headers=planner)).json()
    assert [row["code"] for row in plan["materials"]] == ["AL6061-RD-20"]  # never swapped by itself


async def test_a_drawing_without_material_leaves_the_form_alone(client, auth_headers, db_session, designing, fake_ai):
    planner, base = auth_headers("planner"), f"/api/orders/{designing.id}/design"
    drawing = (await client.post(base + "/drawings", headers=planner, files={"file": ("c.pdf", b"%PDF-1.4\n% c\n")})).json()
    fake_ai.add_response(json.dumps({"material": None, "stock_size": "Ø20", "part_number": None}))
    result = (await client.post(f"{base}/drawings/{drawing['id']}/read-material", headers=planner)).json()
    assert result == {"items": [], "needs_drawing": True, "drawing_read": True}


async def test_two_lines_compare_with_their_own_part(client, auth_headers, db_session, designing, catalog):
    db_session.add(OrderLine(order_id=designing.id, line_number=2, part_id=None, part_number_text="NEW-1", quantity=5))
    db_session.add_all(ExtractedField(order_id=designing.id, field_name=f"lines[{index}].material", value="AL6061", confidence=1)
                       for index in (0, 1))
    await db_session.commit()
    items = (await client.get(f"/api/orders/{designing.id}/design/stated-materials", headers=auth_headers("planner"))).json()["items"]
    assert [item["status"] for item in items] == ["match", "differs"] and items[1]["saved"] == []
