"""Prepare and approve the order-specific inputs for Materials and Schedule."""

import asyncio
import re
from datetime import UTC, datetime
from decimal import ROUND_CEILING, Decimal
from hashlib import sha256
from typing import Annotated
from uuid import UUID

from fastapi import HTTPException
from pydantic import BaseModel, Field, StringConstraints, ValidationError
from sqlalchemy import and_, or_, select

from app.agents.order.documents import ensure_document, restore
from app.agents.order.intake import MAX_DOCUMENT_BYTES, document_path
from app.core.audit import write_audit
from app.models import Machine, Material, Order, OrderLine, Part, Routing, SourceDocument, WorkflowRun

Note = Annotated[str, StringConstraints(strip_whitespace=True, max_length=4000)]
Specification = Annotated[str, StringConstraints(strip_whitespace=True, max_length=200)]


class DesignMaterial(BaseModel):
    material_id: UUID
    code: str
    unit: str
    grade: Specification = ""
    size: Specification = ""
    quantity: Decimal = Field(gt=0, max_digits=14, decimal_places=3)


class DesignStep(BaseModel):
    part_id: UUID
    part_number: str
    step_number: int = Field(gt=0)
    machine_type: Specification
    setup_minutes: int = Field(ge=0)
    cycle_seconds_per_part: Decimal = Field(ge=0, max_digits=10, decimal_places=2)


class DesignPlan(BaseModel):
    manufacturing_steps: Note = ""
    tooling: Note = ""
    tolerances: Note = ""
    finishes: Note = ""
    inspection: Note = ""
    missing_information: Note = ""
    proposed_changes: Note = ""
    missing_resolved: bool = False
    customer_approved: bool = False
    drawings_reviewed: bool = False
    drawing_id: UUID | None = None
    drawing_revision: Specification = ""
    materials: list[DesignMaterial] = Field(default_factory=list, max_length=200)
    routes: list[DesignStep] = Field(default_factory=list, max_length=200)
    version: int = 0  # goes up with every save


class SaveDesign(DesignPlan):
    complete: bool = False
    editor: UUID | None = None  # one open form; its own quick saves may overlap


def approved_design(run):
    return (run.attempts or {}).get("approved_design") if run else None


async def design_for_order(session, order_id):
    run = await session.scalar(select(WorkflowRun).where(WorkflowRun.order_id == order_id))
    return approved_design(run)


def design_requirements(design):
    return {UUID(row["material_id"]): Decimal(row["quantity"]) for row in design["materials"]}


def design_routes(design):
    return [DesignStep.model_validate(row) for row in design["routes"]]


async def order_lines(session, order_id):
    return list(await session.scalars(
        select(OrderLine).where(OrderLine.order_id == order_id).order_by(OrderLine.line_number)
    ))


REVISION_PREFIX = re.compile(r"^rev(?:ision)?(?:[\s.:#-]+(?=\S)|(?=[a-z0-9]{1,2}$))")
DRAWING_MIME_TYPES = ("application/pdf", "image/png", "image/jpeg")


async def drawing_documents(session, order, run, *, include_email, document_id=None):
    meta = run.attempts or {} if run else {}
    ids = {UUID(identifier) for identifier in meta.get("design_documents", [])}
    if drawing := ((approved_design(run) or {}).get("drawing_id")
                   or (meta.get("reuse_selection") or {}).get("drawing_id")):
        ids.add(UUID(drawing))
    belongs = SourceDocument.id.in_(ids)
    if include_email and order.source_document_id:
        source = await session.get(SourceDocument, order.source_document_id)
        if source and source.email_message_id and source.email_from:
            belongs = or_(belongs, and_(
                SourceDocument.email_message_id == source.email_message_id,
                SourceDocument.email_from == source.email_from,
                SourceDocument.id != source.id,
            ))
    query = select(SourceDocument).where(belongs, SourceDocument.mime_type.in_(DRAWING_MIME_TYPES))
    if document_id:
        query = query.where(SourceDocument.id == document_id)
    return list(await session.scalars(query.order_by(SourceDocument.file_name, SourceDocument.id)))


def file_digest(file_path):
    with document_path(file_path).open("rb") as drawing:
        content = drawing.read(MAX_DOCUMENT_BYTES + 1)
    if not content or len(content) > MAX_DOCUMENT_BYTES:
        raise ValueError("Invalid drawing size.")
    return sha256(content).hexdigest()


async def verify_drawing(document, expected=None):
    if not document or document.mime_type not in DRAWING_MIME_TYPES:
        return None
    try:
        # Preserve mismatched drawings for review. file_digest verifies the approved hash below.
        await ensure_document(document, verify_cache=False)
        digest = await asyncio.to_thread(file_digest, document.file_path)
    except (OSError, ValueError):
        return None
    return digest if expected is None or digest == expected else None


def normalized_revision(value):
    """"Rev B", "Revision: b" and "B" are the same revision. Keep in step with revisionCode in DesignReview.tsx."""
    return REVISION_PREFIX.sub("", (value or "").strip().casefold())


def confirmed_revision(lines) -> str | None:
    """The revision confirmed in PO review, when all order lines that name one agree."""
    revisions = {normalized_revision(line.revision_text): line.revision_text.strip()
                 for line in lines if normalized_revision(line.revision_text)}
    return next(iter(revisions.values())) if len(revisions) == 1 else None


def revision_problem(drawing_revision, lines) -> str | None:
    confirmed = confirmed_revision(lines)
    entered = (drawing_revision or "").strip()
    if not confirmed or not entered or normalized_revision(entered) == normalized_revision(confirmed):
        return None
    return (f'The Revision box says "{entered}", but PO review confirmed "{confirmed}". '
            "Check the drawing, then correct the Revision box or upload the right drawing")


def product_key(lines, *, reviewed_revision=None):
    """Only reuse automatically when every line refers to the same verified part and revision."""
    products = {(line.part_id, normalized_revision(line.revision_text) or normalized_revision(reviewed_revision))
                for line in lines}
    if len(products) != 1 or any(line.quantity <= 0 for line in lines):
        return None
    part_id, revision = next(iter(products))
    return (part_id, revision) if part_id and revision else None


async def recover_drawing(session, customer_id, drawing, digest):
    """An old cloud upload can be gone even though another order saved identical bytes."""
    if not drawing or not digest or drawing.mime_type not in DRAWING_MIME_TYPES:
        return False
    try:
        path = document_path(drawing.file_path)
    except ValueError:
        return False
    if path.exists():  # Never replace a file that failed its integrity check.
        return False
    ids = await session.scalars(
        select(WorkflowRun.attempts["design_upload_hashes"][digest].as_string())
        .join(Order, Order.id == WorkflowRun.order_id)
        .where(Order.customer_id == customer_id,
               WorkflowRun.attempts["design_upload_hashes"][digest].as_string().is_not(None))
    )
    for identifier in ids:
        copy = await session.get(SourceDocument, UUID(identifier))
        if not copy or copy.id == drawing.id or copy.mime_type != drawing.mime_type:
            continue
        try:
            copy_path = await ensure_document(copy)
            data = await asyncio.to_thread(copy_path.read_bytes)
            if sha256(data).hexdigest() == digest:
                await asyncio.to_thread(restore, path, data)
                return True
        except (ValueError, OSError):
            continue
    return False


async def reusable_plan(session, order, candidate, lines=None, *, unavailable=None):
    lines = await order_lines(session, order.id) if lines is None else lines
    key = product_key(lines)
    source_order = await session.get(Order, UUID(candidate["source_order_id"]))
    if (
        not key or not order.customer_id or not source_order or source_order.customer_id != order.customer_id
        or source_order.status in {"CANCELLED", "DECLINED", "REJECTED", "FAILED"}
    ):
        return None
    source_run = await session.scalar(select(WorkflowRun).where(WorkflowRun.order_id == source_order.id))
    design = approved_design(source_run)
    origin = (source_run.attempts or {}).get("design_record") if source_run else None
    if (
        not design or not origin or origin.get("method") != "new_dfm"
        or not design.get("drawings_reviewed") or design.get("drawing_id") != candidate["drawing_id"]
        or design.get("drawing_revision") != candidate["revision"]
        or normalized_revision(candidate["revision"]) != key[1]
    ):
        return None
    previous = await order_lines(session, source_order.id)
    # An older PO may omit a revision which the engineer supplied at DFM sign-off.
    # Never infer the new order's revision or override an explicit disagreement.
    if product_key(previous, reviewed_revision=design["drawing_revision"]) != key:
        return None
    drawing = await session.get(SourceDocument, UUID(candidate["drawing_id"]))
    digest = origin.get("drawing_sha256")
    if not digest or not await verify_drawing(drawing, digest):
        if not await recover_drawing(session, order.customer_id, drawing, digest):
            if unavailable is not None and drawing and digest:
                unavailable.append({"order": source_order.order_number, "revision": candidate["revision"],
                                    "file": drawing.file_name})
            return None
    try:
        plan = DesignPlan.model_validate(design)
    except ValidationError:
        return None
    if not plan.materials or not plan.routes or any(route.part_id != key[0] for route in plan.routes):
        return None
    machine_types = set(await session.scalars(select(Machine.machine_type).distinct()))
    if any(route.machine_type not in machine_types for route in plan.routes):
        return None
    materials = {row.id: row for row in await session.scalars(
        select(Material).where(Material.id.in_({row.material_id for row in plan.materials}))
    )}
    if any(row.material_id not in materials or materials[row.material_id].unit != row.unit for row in plan.materials):
        return None
    ratio = sum(row.quantity for row in lines) / sum(row.quantity for row in previous)
    try:
        plan.materials = [
            DesignMaterial.model_validate(row.model_dump() | {
                "code": materials[row.material_id].code,
                "quantity": (row.quantity * ratio).quantize(Decimal("0.001"), rounding=ROUND_CEILING),
            })
            for row in plan.materials
        ]
    except ValidationError:
        return None
    return plan, drawing, origin["drawing_sha256"]


async def find_reusable_designs(session, order, *, unavailable=None):
    lines = await order_lines(session, order.id)
    key = product_key(lines)
    if not key or not order.customer_id:
        return []
    rows = await session.execute(
        select(WorkflowRun, Order.order_number).join(Order, Order.id == WorkflowRun.order_id)
        .where(
            Order.id != order.id,
            Order.customer_id == order.customer_id,
            WorkflowRun.attempts["design_record"]["method"].as_string() == "new_dfm",
            select(OrderLine.id).where(OrderLine.order_id == Order.id, OrderLine.part_id == key[0]).exists(),
        )
        .order_by(WorkflowRun.attempts["design_record"]["recorded_at"].as_string().desc(), Order.id)
    )
    matches = []
    for previous, order_number in rows:
        design = approved_design(previous)
        if not design or not design.get("drawing_id") or normalized_revision(design.get("drawing_revision")) != key[1]:
            continue
        candidate = {"source_order_id": str(previous.order_id), "source_order_number": order_number,
                     "drawing_id": design["drawing_id"], "revision": design["drawing_revision"]}
        if resolved := await reusable_plan(session, order, candidate, lines, unavailable=unavailable):
            matches.append(candidate | {"file_name": resolved[1].file_name})
    return matches


def drawing_issue(meta):
    missing = meta.get("missing_design_file")
    if missing and not meta.get("reuse_decision") and not meta.get("design_documents"):
        return (f"Found a matching DFM from {missing['order']} for revision {missing['revision']}. "
                f"Ping could not verify {missing['file']}. Upload the original file to check for a match.")
    return None


async def record_design_handoff(session, order, run, user, plan, *, method, digest, source_order_id=None):
    from . import workflow
    from .chat_threads import record_po_update

    provenance = {"method": method, "drawing_sha256": digest, "source_order_id": source_order_id,
                  "recorded_at": datetime.now(UTC)}
    workflow.update(run, approved_design=plan, design_record=provenance, design_draft=None,
                    reuse_candidates=[], reuse_selection=None)
    await write_audit(session, user, "reuse_design" if method == "reused_design" else "complete_design",
                      "orders", order.id, after={
                          "drawing_id": str(plan.drawing_id), "revision": plan.drawing_revision,
                          "source_order_id": source_order_id,
                      })
    await record_po_update(session, order, "dfm_completed")
    await workflow.check_material(session, order, run)


async def catalog_inputs(session, lines):
    from app.agents.material.service import requirements

    quantities = await requirements(session, [(line.part_id, line.quantity) for line in lines if line.part_id])
    materials = list(await session.scalars(
        select(Material).where(Material.id.in_(quantities)).order_by(Material.code)
    ))
    route_rows = await session.execute(
        select(Routing, Part.part_number)
        .join(Part, Part.id == Routing.part_id)
        .where(Routing.part_id.in_({line.part_id for line in lines}))
        .order_by(Routing.part_id, Routing.step_number)
    )
    routes = [
        DesignStep(
            part_id=row.part_id,
            part_number=part_number,
            step_number=row.step_number,
            machine_type=row.machine_type,
            setup_minutes=row.setup_minutes,
            cycle_seconds_per_part=row.cycle_seconds_per_part,
        )
        for row, part_number in route_rows
    ]
    return [
        DesignMaterial(material_id=row.id, code=row.code, unit=row.unit, quantity=quantities[row.id])
        for row in materials
    ], routes


async def read_design(session, order, run):
    plan = await design_plan(session, order, run)
    if plan and order.status == "DESIGNING" and any(not row.grade or not row.size for row in plan.materials):
        from .stated_material import stated_materials

        stated = await stated_materials(session, order.id, await order_lines(session, order.id))
        known = {row.material_id: row for item in stated.items if item.status == "match" for row in item.saved}
        for row in plan.materials:
            if fits := known.get(row.material_id):
                row.grade, row.size = row.grade or fits.grade, row.size or fits.size
    return plan


async def design_plan(session, order, run):
    meta = run.attempts or {} if run else {}
    version = (meta.get("design_saved") or {}).get("version", 0)
    if record := meta.get("approved_design") or meta.get("design_draft"):
        return DesignPlan.model_validate(record).model_copy(update={"version": version})
    if not run or run.state != "DESIGNING":
        return None
    materials, routes = await catalog_inputs(session, await order_lines(session, order.id))
    steps = "\n".join(f"{row.part_number} · {row.step_number}. {row.machine_type}" for row in routes)
    return DesignPlan(manufacturing_steps=steps, materials=materials, routes=routes, version=version)


DESIGN_NOTES = (
    ("manufacturing_steps", "Manufacturing steps"), ("tooling", "Tooling or fixtures"),
    ("tolerances", "Critical tolerances"), ("finishes", "Finishes"), ("inspection", "Inspection requirements"),
)


async def design_problems(session, record, lines, parts) -> list[str]:
    """Each thing that stops Continue to Materials, in plain words, so the person knows exactly what to fix."""
    # The note fields (steps, tooling, tolerances, finishes, inspection) are optional.
    problems = []
    if not record.drawings_reviewed:
        problems.append("tick \"I reviewed the drawings and specifications\"")
    if record.missing_information.strip() and not record.missing_resolved:
        problems.append("tick \"Missing information has been resolved\" (or clear Missing information)")
    if record.proposed_changes.strip() and not record.customer_approved:
        problems.append("tick \"Customer approval has been recorded\" (or clear the customer changes)")
    if problem := revision_problem(record.drawing_revision, lines):
        problems.append(problem)
    if not lines:
        problems.append("the order has no lines")
    elif any(line.part_id is None for line in lines):
        problems.append("a line has a part that is not in master data")
    elif any(line.quantity <= 0 for line in lines):
        problems.append("a line has no quantity")
    routed = {row.part_id for row in record.routes}
    problems += [f"add at least one routing step for {number or 'a part'}" for part_id, number in parts.items()
                 if part_id not in routed]
    machine_types = set(await session.scalars(select(Machine.machine_type).distinct()))
    for row in record.routes:
        if not row.machine_type:
            problems.append(f"choose a machine type for {row.part_number} step {row.step_number}")
        elif row.machine_type not in machine_types:
            problems.append(f"{row.part_number} step {row.step_number}: no machine of type {row.machine_type} "
                            "is on the factory floor")
    if not record.materials:
        problems.append("add at least one material")
    for row in record.materials:
        missing = [name for name, value in (("grade", row.grade), ("size", row.size)) if not value]
        if missing:
            problems.append(f"enter {' and '.join(missing)} for material {row.code}")
    return problems


async def save_design(session, order, run, body, user):
    from . import workflow

    if not run or order.status != "DESIGNING" or run.state != "DESIGNING":
        raise HTTPException(409, "This order is no longer in Designing (DFM).")
    meta = run.attempts or {}
    if meta.get("reuse_candidates") or meta.get("reuse_selection"):
        raise HTTPException(409, "Finish the previous design review or choose to start a new DFM.")
    last = meta.get("design_saved") or {"editor": None, "version": 0}
    if body.editor and str(body.editor) != last["editor"] and body.version != last["version"]:
        raise HTTPException(
            409, "Someone else changed this design. Reload the page to see the newest version, then add your changes again."
        )
    lines = await order_lines(session, order.id)
    parts = {line.part_id: line.part_number_text or "" for line in lines if line.part_id}
    submitted = {row.material_id: row for row in body.materials}
    catalog = list(await session.scalars(
        select(Material).where(Material.id.in_(submitted)).order_by(Material.code)
    ))
    if len(submitted) != len(body.materials) or len(catalog) != len(submitted):
        raise HTTPException(422, "Choose a different inventory material for each row.")
    record = DesignPlan.model_validate(body.model_dump())
    record.materials = [
        submitted[row.id].model_copy(update={"code": row.code, "unit": row.unit})
        for row in catalog
    ]
    submitted_steps = {(row.part_id, row.step_number): row for row in record.routes}
    if len(submitted_steps) != len(record.routes) or any(row.part_id not in parts for row in record.routes):
        raise HTTPException(422, "Each part must belong to this order and have unique manufacturing step numbers.")
    record.routes = [
        row.model_copy(update={"part_number": parts[row.part_id] or row.part_number})
        for row in sorted(record.routes, key=lambda step: (step.part_id, step.step_number))
    ]
    record.version = last["version"] + 1
    workflow.update(run, design_saved={"editor": str(body.editor) if body.editor else None, "version": record.version})
    if not body.complete:
        workflow.update(run, design_draft=record)
        return record
    problems = await design_problems(session, record, lines, parts)
    if problems:
        raise HTTPException(422, "Before completing DFM: " + "; ".join(problems) + ".")
    if not record.drawing_id:
        raise HTTPException(422, "Select the reviewed drawing.")
    # Revision is optional: take the one confirmed in PO review, if there is exactly one.
    record.drawing_revision = confirmed_revision(lines) or record.drawing_revision.strip() or "Not recorded"
    drawings = await drawing_documents(session, order, run, include_email=True, document_id=record.drawing_id)
    digest = await verify_drawing(drawings[0] if drawings else None)
    if not digest:
        raise HTTPException(422, "The selected drawing is unavailable. Upload it again.")
    await record_design_handoff(session, order, run, user, record, method="new_dfm", digest=digest)
    return record
