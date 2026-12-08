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
    if (
        not record.drawings_reviewed
        or not all((record.manufacturing_steps, record.tooling, record.tolerances, record.finishes, record.inspection))
        or record.missing_information and not record.missing_resolved
        or record.proposed_changes and not record.customer_approved
        or not lines
        or any(line.part_id is None or line.quantity <= 0 for line in lines)
        or not parts.keys() <= {row.part_id for row in record.routes}
        or not record.materials
        or any(not row.grade or not row.size for row in record.materials)
    ):
        raise HTTPException(
            422, "Complete the manufacturing plan and material list, review the drawings, "
            "and resolve missing information or customer approvals before completing DFM.",
        )
    machine_types = set(await session.scalars(select(Machine.machine_type).distinct()))
    if any(row.machine_type not in machine_types for row in record.routes):
        raise HTTPException(422, "Each manufacturing step must use a configured machine type.")
    snapshot = record.model_dump(mode="json")
    workflow.update(run, approved_design=snapshot, design_draft=None)
    await write_audit(session, user, "complete_design", "orders", order.id, after={"design": snapshot})
    await workflow.check_material(session, order, run)
    return record
