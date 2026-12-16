"""Ping's "Add part" card: add a part that a PO line names but master data lacks.

A part needs routing (machine steps) and a bill of materials before it can be planned. The email does
not say how a part is made, so the card copies both from a similar existing part that the user checks."""

from difflib import SequenceMatcher
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.order.extraction import LINE_FIELD, match_customer, match_part, same_value
from app.api.orders import field_rows
from app.core.audit import write_audit
from app.models import BomLine, Customer, Material, Order, Part, Routing

# A suggestion below this name likeness is too far off to offer.
MIN_LIKENESS = 0.6
MAX_ALTERNATIVES = 3


def field_value(row) -> str | None:
    raw = row.corrected_value if row.corrected_value is not None else row.value
    return raw.strip() if raw and raw.strip() else None


async def order_customer(session: AsyncSession, values: dict) -> Customer | None:
    # A saved correction can supersede the customer from initial extraction.
    # Resolve the same field Confirm fields will use, even before it updates the order.
    return await match_customer(session, values.get("customer_name"))


async def missing_parts(session: AsyncSession, customer: Customer, values: dict) -> list[dict]:
    """PO lines whose part number does not match master data, in line order."""
    line_indices = sorted({int(match[1]) for name in values if (match := LINE_FIELD.fullmatch(name))})
    missing = []
    for index in line_indices:
        part_number = values.get(f"lines[{index}].part_number")
        revision = values.get(f"lines[{index}].revision")
        if not part_number:
            continue
        part, _ = await match_part(session, customer.id, part_number, revision)
        # A known part number with a new revision (rev C when only rev B exists) is missing too.
        if part is None or (revision and not same_value(part.revision, revision)):
            missing.append({"line": index + 1, "part_number": part_number, "revision": revision or "A"})
    return missing


async def part_recipe(session: AsyncSession, part: Part) -> dict:
    routing = list(
        await session.scalars(select(Routing).where(Routing.part_id == part.id).order_by(Routing.step_number))
    )
    materials = (
        await session.execute(
            select(BomLine, Material).join(Material, Material.id == BomLine.material_id)
            .where(BomLine.part_id == part.id).order_by(Material.code)
        )
    ).all()
    return {
        "part_id": str(part.id),
        "part_number": part.part_number,
        "revision": part.revision,
        "routing": [
            {
                "step_number": step.step_number, "machine_type": step.machine_type,
                "setup_minutes": step.setup_minutes, "cycle_seconds_per_part": str(step.cycle_seconds_per_part),
            }
            for step in routing
        ],
        "materials": [
            {
                "material_id": str(line.material_id), "code": material.code, "unit": material.unit,
                "quantity_per_part": str(line.quantity_per_part), "scrap_rate": str(line.scrap_rate),
            }
            for line, material in materials
        ],
    }


async def similar_parts(session: AsyncSession, customer: Customer, part_number: str) -> list[tuple[float, Part]]:
    """Existing parts that have routing, most alike first. Parts of the same customer get a small lead."""
    with_routing = select(Routing.part_id).distinct()
    parts = list(await session.scalars(select(Part).where(
        Part.id.in_(with_routing), (Part.customer_id == customer.id) | Part.customer_id.is_(None)
    )))
    scored = []
    for part in parts:
        likeness = SequenceMatcher(None, part.part_number.upper(), part_number.upper()).ratio()
        if part.customer_id == customer.id:
            likeness += 0.1
        scored.append((likeness, part))
    # Ties (other revisions of the same part number) go to the newest revision.
    scored.sort(key=lambda pair: pair[1].revision, reverse=True)
    scored.sort(key=lambda pair: (-pair[0], pair[1].part_number))
    return scored


async def find_copy_source(session: AsyncSession, customer: Customer, number: str, revision: str | None) -> Part:
    query = select(Part).where(func.lower(func.trim(Part.part_number)) == number.strip().lower(),
                               (Part.customer_id == customer.id) | Part.customer_id.is_(None))
    if revision:
        query = query.where(func.lower(Part.revision) == revision.strip().lower())
    parts = list(await session.scalars(query.order_by(Part.revision.desc())))
    if not parts:
        raise ValueError(f"No part {number} in master data to copy from.")
    if len(parts) > 1 and not revision:
        # Several revisions: the newest is the usual choice.
        return parts[0]
    if len(parts) > 1:
        raise ValueError(f"More than one part {number} rev {revision}. Ask which customer it belongs to.")
    return parts[0]


async def preview_add_part(session: AsyncSession, order: Order, request) -> tuple[dict, dict]:
    if order.status != "NEEDS_FIELD_CHECK":
        raise ValueError(f"{order.order_number} is not waiting for a field check (it is {order.status}).")
    values = {row.field_name: field_value(row) for row in await field_rows(session, order.id)}
    customer = await order_customer(session, values)
    if customer is None:
        raise ValueError(
            "The customer of this order is not in master data yet. Fix the customer first "
            "(tap Confirm fields once: it adds a new customer from the email), then ask again."
        )
    missing = await missing_parts(session, customer, values)
    if request.line is not None:
        missing = [line for line in missing if line["line"] == request.line]
    if not missing:
        raise ValueError("Every part on this order is already in master data." if request.line is None
                         else f"Line {request.line} has no missing part.")
    target = missing[0]
    if len(target["part_number"]) > 60 or len(target["revision"]) > 10:
        raise ValueError("The part number or revision is too long for master data. Correct it in the field check first.")

    alternatives = []
    if request.copy_from:
        source = await find_copy_source(session, customer, request.copy_from, request.copy_from_revision)
    else:
        scored = await similar_parts(session, customer, target["part_number"])
        good = [part for likeness, part in scored if likeness >= MIN_LIKENESS]
        source = good[0] if good else None
        alternatives = [f"{part.part_number} rev {part.revision}" for part in good[1:1 + MAX_ALTERNATIVES]]
    recipe = await part_recipe(session, source) if source else None

    change = {
        "line": target["line"],
        "part_number": target["part_number"],
        "revision": target["revision"],
        "customer": customer.code,
        "customer_id": str(customer.id),
        "copy_from": recipe,
        "alternatives": alternatives,
        "other_missing": [f"{line['part_number']} rev {line['revision']}" for line in missing[1:]],
    }
    baseline = {"status": order.status, "copy_from": recipe}
    return baseline, change


async def apply_add_part(session: AsyncSession, proposal, user) -> dict:
    change = proposal.change
    order = await session.get(Order, proposal.target_id, with_for_update=True, populate_existing=True)
    if order is None or order.status != proposal.baseline["status"]:
        raise ValueError("The order changed after the preview.")
    values = {row.field_name: field_value(row) for row in await field_rows(session, order.id)}
    customer = await order_customer(session, values)
    prefix = f"lines[{change['line'] - 1}]."
    if (customer is None or customer.id != UUID(change["customer_id"])
            or values.get(prefix + "part_number") != change["part_number"]
            or (values.get(prefix + "revision") or "A") != change["revision"]):
        raise ValueError("The customer, part or revision changed. Ask Ping for a new preview.")
    duplicate, matched = await match_part(session, customer.id, change["part_number"], change["revision"])
    if duplicate and matched:
        raise ValueError(f"Part {change['part_number']} rev {change['revision']} is already in master data.")
    source = None
    recipe = change["copy_from"]
    if recipe:
        source = await session.get(Part, recipe["part_id"])
        if (source is None or source.customer_id not in (None, customer.id)
                or await part_recipe(session, source) != proposal.baseline["copy_from"]):
            raise ValueError("The part to copy from changed after the preview. Ask Ping again.")
    part = Part(
        part_number=change["part_number"],
        revision=change["revision"],
        description=f"Added from order {order.order_number}"
        + (f", copied from {source.part_number} rev {source.revision}" if source else ""),
        customer_id=customer.id,
        qc_sample_every=source.qc_sample_every if source else 50,
        qc_notes=source.qc_notes if source else None,
    )
    session.add(part)
    try:
        await session.flush()
    except IntegrityError as exc:
        if getattr(exc.orig, "sqlstate", None) != "23505":
            raise
        raise ValueError("This part was already added. Check the current PO fields.") from exc
    resolved, _ = await match_part(session, customer.id, part.part_number, values.get(prefix + "revision"))
    if resolved is None or resolved.id != part.id:
        raise ValueError("The part is still ambiguous. Enter the exact revision on the PO and ask Ping again.")
    for step in recipe["routing"] if recipe else []:
        session.add(Routing(
            part_id=part.id, step_number=step["step_number"], machine_type=step["machine_type"],
            setup_minutes=step["setup_minutes"], cycle_seconds_per_part=step["cycle_seconds_per_part"],
        ))
    for line in recipe["materials"] if recipe else []:
        session.add(BomLine(
            part_id=part.id, material_id=line["material_id"],
            quantity_per_part=line["quantity_per_part"], scrap_rate=line["scrap_rate"],
        ))
    await session.flush()
    await write_audit(
        session, user, "create", "parts", part.id, None,
        {
            "part_number": part.part_number, "revision": part.revision, "customer": change["customer"],
            "copied_from": recipe["part_id"] if recipe else None, "source": "chat_add_part",
        },
    )
    return {"part_id": str(part.id)}
