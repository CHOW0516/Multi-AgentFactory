"""Prepare and approve the order-specific inputs for Materials and Schedule."""

from decimal import Decimal
from typing import Annotated
from uuid import UUID

from fastapi import HTTPException
from pydantic import BaseModel, Field, StringConstraints
from sqlalchemy import select

from app.core.audit import write_audit
from app.models import Machine, Material, OrderLine, Part, Routing, WorkflowRun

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
    materials: list[DesignMaterial] = Field(default_factory=list, max_length=200)
    routes: list[DesignStep] = Field(default_factory=list, max_length=200)


class SaveDesign(DesignPlan):
    complete: bool = False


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
    meta = run.attempts or {} if run else {}
    if record := meta.get("approved_design") or meta.get("design_draft"):
        return DesignPlan.model_validate(record)
    if not run or run.state != "DESIGNING":
        return None
    materials, routes = await catalog_inputs(session, await order_lines(session, order.id))
    steps = "\n".join(f"{row.part_number} · {row.step_number}. {row.machine_type}" for row in routes)
    return DesignPlan(manufacturing_steps=steps, materials=materials, routes=routes)


DESIGN_NOTES = (
    ("manufacturing_steps", "Manufacturing steps"), ("tooling", "Tooling or fixtures"),
    ("tolerances", "Critical tolerances"), ("finishes", "Finishes"), ("inspection", "Inspection requirements"),
)


async def design_problems(session, record, lines, parts) -> list[str]:
    """Each thing that stops Complete DFM, in plain words, so the person knows exactly what to fix."""
    problems = [f"fill in {label}" for key, label in DESIGN_NOTES if not getattr(record, key).strip()]
    if not record.drawings_reviewed:
        problems.append("tick \"I reviewed the drawings and specifications\"")
    if record.missing_information.strip() and not record.missing_resolved:
        problems.append("tick \"Missing information has been resolved\" (or clear Missing information)")
    if record.proposed_changes.strip() and not record.customer_approved:
        problems.append("tick \"Customer approval has been recorded\" (or clear the customer changes)")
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
    if not body.complete:
        workflow.update(run, design_draft=record)
        return record
    problems = await design_problems(session, record, lines, parts)
    if problems:
        raise HTTPException(422, "Before completing DFM: " + "; ".join(problems) + ".")
    snapshot = record.model_dump(mode="json")
    workflow.update(run, approved_design=snapshot, design_draft=None)
    await write_audit(session, user, "complete_design", "orders", order.id, after={"design": snapshot})
    await workflow.check_material(session, order, run)
    return record
