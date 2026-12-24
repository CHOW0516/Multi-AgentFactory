"""Master data CRUD: users, customers, parts (with BOM and routing), suppliers, machines, shifts, holidays.

Everyone logged in can read. Users are edited by admin; other master data by admin or planner.
"""

import asyncio
import uuid
from datetime import datetime, time
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import write_audit
from app.core.db import get_session
from app.core.permissions import can, require
from app.core.security import current_user, hash_password
from app.models import BomLine, Customer, Holiday, Machine, Order, Part, Routing, Shift, Supplier, User
from app.models.base import TableBase
from app.schemas.api import (
    BomLineIn,
    BomLineOut,
    CustomerIn,
    CustomerOut,
    HolidayIn,
    HolidayOut,
    MachineEnergyPatch,
    MachineIn,
    MachineOut,
    MachinePatch,
    PartIn,
    PartOut,
    RoutingStepIn,
    RoutingStepOut,
    ShiftIn,
    ShiftOut,
    SupplierIn,
    SupplierOut,
    UserCreate,
    UserOut,
    UserUpdate,
)

router = APIRouter(tags=["master data"])


def snapshot(row: TableBase) -> dict[str, Any]:
    """The row for the audit log, which managers can read and export: never the password hash."""
    return {
        column.key: str(getattr(row, column.key)) for column in row.__table__.columns if column.key != "password_hash"
    }


async def get_or_404[RowT: TableBase](session: AsyncSession, model: type[RowT], row_id: uuid.UUID) -> RowT:
    row = await session.get(model, row_id)
    if row is None:
        raise HTTPException(404, f"{model.__name__} not found")
    return row


async def flush_or_conflict(session: AsyncSession) -> None:
    try:
        await session.flush()
    except IntegrityError as error:
        await session.rollback()
        raise HTTPException(409, "This would create a duplicate or break a link to other data") from error


async def commit_or_conflict(session: AsyncSession) -> None:
    try:
        await session.commit()
    except IntegrityError as error:
        await session.rollback()
        raise HTTPException(409, "This would create a duplicate or break a link to other data") from error


async def create_row(session: AsyncSession, user: User, model: type[TableBase], values: dict) -> TableBase:
    row = model(**values)
    session.add(row)
    await flush_or_conflict(session)
    await write_audit(session, user, "create", model.__tablename__, row.id, None, snapshot(row))
    await commit_or_conflict(session)
    return row


async def update_row(session: AsyncSession, user: User, row: TableBase, values: dict) -> TableBase:
    before = snapshot(row)
    for key, value in values.items():
        setattr(row, key, value)
    await flush_or_conflict(session)
    # The flush expires server-set columns such as updated_at; load them again before the sync snapshot reads them.
    await session.refresh(row)
    await write_audit(session, user, "update", row.__tablename__, row.id, before,
                      snapshot(row) | ({"password": "changed"} if "password_hash" in values else {}))
    await commit_or_conflict(session)
    await session.refresh(row)
    return row


async def delete_row(session: AsyncSession, user: User, row: TableBase) -> None:
    await write_audit(session, user, "delete", row.__tablename__, row.id, snapshot(row), None)
    await session.delete(row)
    await commit_or_conflict(session)


async def refuse_twin(session: AsyncSession, model: type[TableBase], values: dict, message: str,
                      row: TableBase | None = None) -> None:
    """409 when another row has the same values, ignoring case: "Acme" and "ACME " are one customer."""
    if row is not None and all(getattr(row, key) == value for key, value in values.items()):
        return  # unchanged, so an old duplicate does not block other edits
    same = [
        func.lower(func.trim(getattr(model, key))) == func.lower(value)
        if isinstance(value, str) else getattr(model, key).is_not_distinct_from(value)
        for key, value in values.items()
    ]
    if row is not None:
        same.append(model.id != row.id)
    if await session.scalar(select(model.id).where(*same).limit(1)):
        raise HTTPException(409, message)


async def refuse_customer_twin(session: AsyncSession, body: CustomerIn, row: Customer | None = None) -> None:
    await refuse_twin(session, Customer, {"code": body.code}, "Another customer already uses this code.", row)
    await refuse_twin(session, Customer, {"name": body.name}, "A customer with this name already exists.", row)


async def refuse_part_twin(session: AsyncSession, body: PartIn, row: Part | None = None) -> None:
    await refuse_twin(session, Part, body.model_dump(include={"part_number", "revision", "customer_id"}),
                      "This customer already has this part number and revision.", row)


async def lock_part(session: AsyncSession, part_id: uuid.UUID) -> None:
    """One replacement of a part's materials or steps at a time, or two people's lists are both saved."""
    if await session.scalar(select(Part.id).where(Part.id == part_id).with_for_update(key_share=True)) is None:
        raise HTTPException(404, "Part not found")


def changed_values(body: BaseModel) -> dict:
    return body.model_dump(exclude_unset=True)


# ---- users ----
@router.get("/users", response_model=list[UserOut])
async def list_users(session: AsyncSession = Depends(get_session), user: User = Depends(current_user)):
    return (await session.scalars(select(User).order_by(User.name))).all()


@router.post("/users", response_model=UserOut, status_code=201)
async def create_user(
    body: UserCreate, session: AsyncSession = Depends(get_session), user: User = Depends(require("settings.manage"))
):
    values = body.model_dump(exclude={"password"}) | {
        "email": body.email.strip().lower(),
        "password_hash": await asyncio.to_thread(hash_password, body.password),
    }
    return await create_row(session, user, User, values)


@router.patch("/users/{user_id}", response_model=UserOut)
async def update_user(
    user_id: uuid.UUID,
    body: UserUpdate,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("settings.manage")),
):
    target = await get_or_404(session, User, user_id)
    # Only the backup approver can be cleared; null means "not changed" for the other fields.
    values = {key: value for key, value in changed_values(body).items() if value is not None or key == "backup_approver_id"}
    if (password := values.pop("password", None)) is not None:
        values["password_hash"] = await asyncio.to_thread(hash_password, password)
    if values.get("backup_approver_id") == user_id:
        raise HTTPException(422, "A user cannot be their own backup approver")
    if values.get("backup_approver_id"):
        backup = await session.get(User, values["backup_approver_id"])
        if backup is None or not await can(session, backup, "approvals.decide"):
            raise HTTPException(422, "The backup approver must be an active user who can decide approvals")
    if target.id == user.id and ("role" in values or values.get("is_active") is False):
        raise HTTPException(422, "You cannot change your own role or deactivate yourself")
    if target.role == "qc" and values.get("is_active") and values.get("role", "qc") == "qc":
        raise HTTPException(422, "The QC department was retired. Give this user another department first")
    losing_admin = target.role == "admin" and (
        values.get("role", "admin") != "admin" or values.get("is_active") is False
    )
    if losing_admin:
        await session.execute(select(User.id).where(User.role == "admin").with_for_update())
        admins = await session.scalar(
            select(func.count()).select_from(User).where(User.role == "admin", User.is_active, User.id != target.id)
        )
        if not admins:
            raise HTTPException(422, "Keep at least one active admin")
    return await update_row(session, user, target, values)


# ---- customers ----
@router.get("/customers", response_model=list[CustomerOut])
async def list_customers(session: AsyncSession = Depends(get_session), user: User = Depends(current_user)):
    return (await session.scalars(select(Customer).order_by(Customer.name))).all()


@router.post("/customers", response_model=CustomerOut, status_code=201)
async def create_customer(
    body: CustomerIn, session: AsyncSession = Depends(get_session), user: User = Depends(require("master_data.manage"))
):
    await refuse_customer_twin(session, body)
    return await create_row(session, user, Customer, body.model_dump())


@router.patch("/customers/{customer_id}", response_model=CustomerOut)
async def update_customer(
    customer_id: uuid.UUID,
    body: CustomerIn,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("master_data.manage")),
    confirm_rename: bool = False,
):
    customer = await get_or_404(session, Customer, customer_id)
    values = changed_values(body)
    renamed = {key for key in ("code", "name") if key in values and values[key] != getattr(customer, key)}
    if renamed and not confirm_rename:
        # Renaming a customer moves all its orders with it, and PO emails stop matching the old name.
        order_count = await session.scalar(select(func.count()).select_from(Order).where(Order.customer_id == customer.id))
        if order_count:
            raise HTTPException(
                409,
                f"{order_count} orders use {customer.code} ({customer.name}). Renaming changes the customer on all of "
                "them, and new POs with the old name will no longer match. To test with another customer, add a new "
                "one instead. To rename anyway, send confirm_rename=true.",
            )
    await refuse_customer_twin(session, body, customer)
    return await update_row(session, user, customer, values)


# ---- parts, BOM, routing ----
@router.get("/parts", response_model=list[PartOut])
async def list_parts(
    customer_id: uuid.UUID | None = None,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(current_user),
):
    query = select(Part).order_by(Part.part_number, Part.revision)
    if customer_id:
        query = query.where(Part.customer_id == customer_id)
    return (await session.scalars(query)).all()


@router.post("/parts", response_model=PartOut, status_code=201)
async def create_part(
    body: PartIn, session: AsyncSession = Depends(get_session), user: User = Depends(require("master_data.manage"))
):
    await refuse_part_twin(session, body)
    return await create_row(session, user, Part, body.model_dump())


@router.patch("/parts/{part_id}", response_model=PartOut)
async def update_part(
    part_id: uuid.UUID,
    body: PartIn,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("master_data.manage")),
):
    part = await get_or_404(session, Part, part_id)
    await refuse_part_twin(session, body, part)
    return await update_row(session, user, part, changed_values(body))


@router.get("/parts/{part_id}/bom", response_model=list[BomLineOut])
async def get_bom(
    part_id: uuid.UUID, session: AsyncSession = Depends(get_session), user: User = Depends(current_user)
):
    await get_or_404(session, Part, part_id)
    return (await session.scalars(select(BomLine).where(BomLine.part_id == part_id))).all()


@router.post("/parts/{part_id}/bom", response_model=list[BomLineOut])
async def replace_bom(
    part_id: uuid.UUID,
    body: Annotated[list[BomLineIn], Field(max_length=500)],
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("master_data.manage")),
):
    """Replaces the whole BOM of a part."""
    if len({line.material_id for line in body}) != len(body):
        raise HTTPException(422, "Each material can appear only once")
    await lock_part(session, part_id)
    old_lines = (await session.scalars(select(BomLine).where(BomLine.part_id == part_id))).all()
    before = [
        {"material_id": str(line.material_id), "quantity_per_part": str(line.quantity_per_part)}
        for line in old_lines
    ]
    await session.execute(delete(BomLine).where(BomLine.part_id == part_id))
    for line in body:
        session.add(BomLine(part_id=part_id, **line.model_dump()))
    await write_audit(
        session,
        user,
        "replace_bom",
        "parts",
        part_id,
        {"lines": before},
        {"lines": [line.model_dump(mode="json") for line in body]},
    )
    await commit_or_conflict(session)
    return (await session.scalars(select(BomLine).where(BomLine.part_id == part_id))).all()


@router.get("/parts/{part_id}/routing", response_model=list[RoutingStepOut])
async def get_routing(
    part_id: uuid.UUID, session: AsyncSession = Depends(get_session), user: User = Depends(current_user)
):
    await get_or_404(session, Part, part_id)
    query = select(Routing).where(Routing.part_id == part_id).order_by(Routing.step_number)
    return (await session.scalars(query)).all()


@router.post("/parts/{part_id}/routing", response_model=list[RoutingStepOut])
async def replace_routing(
    part_id: uuid.UUID,
    body: Annotated[list[RoutingStepIn], Field(max_length=50)],
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("master_data.manage")),
):
    """Replaces the whole routing of a part."""
    await lock_part(session, part_id)
    step_numbers = [step.step_number for step in body]
    if len(step_numbers) != len(set(step_numbers)):
        raise HTTPException(422, "Step numbers must be unique")
    await session.execute(delete(Routing).where(Routing.part_id == part_id))
    for step in body:
        session.add(Routing(part_id=part_id, **step.model_dump()))
    await write_audit(
        session,
        user,
        "replace_routing",
        "parts",
        part_id,
        None,
        {"steps": [step.model_dump(mode="json") for step in body]},
    )
    await commit_or_conflict(session)
    query = select(Routing).where(Routing.part_id == part_id).order_by(Routing.step_number)
    return (await session.scalars(query)).all()


# ---- suppliers ----
@router.get("/suppliers", response_model=list[SupplierOut])
async def list_suppliers(session: AsyncSession = Depends(get_session), user: User = Depends(current_user)):
    return (await session.scalars(select(Supplier).order_by(Supplier.name))).all()


@router.post("/suppliers", response_model=SupplierOut, status_code=201)
async def create_supplier(
    body: SupplierIn, session: AsyncSession = Depends(get_session), user: User = Depends(require("master_data.manage"))
):
    await refuse_twin(session, Supplier, {"name": body.name}, "A supplier with this name already exists.")
    return await create_row(session, user, Supplier, body.model_dump())


@router.patch("/suppliers/{supplier_id}", response_model=SupplierOut)
async def update_supplier(
    supplier_id: uuid.UUID,
    body: SupplierIn,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("master_data.manage")),
):
    supplier = await get_or_404(session, Supplier, supplier_id)
    await refuse_twin(session, Supplier, {"name": body.name}, "A supplier with this name already exists.", supplier)
    return await update_row(session, user, supplier, changed_values(body))


# ---- machines ----
@router.get("/machines", response_model=list[MachineOut])
async def list_machines(session: AsyncSession = Depends(get_session), user: User = Depends(current_user)):
    return (await session.scalars(select(Machine).order_by(Machine.code))).all()


@router.post("/machines", response_model=MachineOut, status_code=201)
async def create_machine(
    body: MachineIn, session: AsyncSession = Depends(get_session), user: User = Depends(require("settings.manage"))
):
    raise HTTPException(409, "Add and place machines in Edit Floor")


@router.patch("/machines/{machine_id}", response_model=MachineOut)
async def update_machine(
    machine_id: uuid.UUID,
    body: MachinePatch,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("settings.manage")),
):
    raise HTTPException(409, "Edit machine properties and placement in Edit Floor")


@router.patch("/machines/{machine_id}/energy", response_model=MachineOut)
async def update_machine_energy(
    machine_id: uuid.UUID,
    body: MachineEnergyPatch,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("settings.manage")),
):
    """Running and idle power use in kW. Machine names and placement stay in Edit Floor."""
    machine = await session.get(Machine, machine_id)
    if machine is None:
        raise HTTPException(404, "Machine not found")
    before = {"running_kw": machine.running_kw, "idle_kw": machine.idle_kw}
    before = {key: None if value is None else str(value) for key, value in before.items()}
    machine.running_kw, machine.idle_kw = body.running_kw, body.idle_kw
    await write_audit(
        session, user, "update_energy", "machine", machine.id, before, body.model_dump(mode="json")
    )
    await session.commit()
    await session.refresh(machine)
    return machine


# ---- shifts and holidays ----
def parse_clock(value: str) -> time:
    try:
        return datetime.strptime(value, "%H:%M").time()
    except ValueError as error:
        raise HTTPException(422, f"Time must be HH:MM, got {value!r}") from error


def shift_out(shift: Shift) -> ShiftOut:
    return ShiftOut(
        id=shift.id,
        name=shift.name,
        weekday=shift.weekday,
        start_time=shift.start_time.strftime("%H:%M"),
        end_time=shift.end_time.strftime("%H:%M"),
    )


async def shift_values(session: AsyncSession, body: ShiftIn, row: Shift | None = None) -> dict:
    if not 0 <= body.weekday <= 6:
        raise HTTPException(422, "weekday must be 0 (Monday) to 6 (Sunday)")
    start, end = parse_clock(body.start_time), parse_clock(body.end_time)
    if start == end:
        raise HTTPException(422, "A shift cannot start and end at the same time")
    times = {"weekday": body.weekday, "start_time": start, "end_time": end}
    await refuse_twin(session, Shift, times, "This shift already exists.", row)
    return {"name": body.name, **times}


@router.get("/shifts", response_model=list[ShiftOut])
async def list_shifts(session: AsyncSession = Depends(get_session), user: User = Depends(current_user)):
    rows = (await session.scalars(select(Shift).order_by(Shift.weekday, Shift.start_time))).all()
    return [shift_out(row) for row in rows]


@router.post("/shifts", response_model=ShiftOut, status_code=201)
async def create_shift(
    body: ShiftIn, session: AsyncSession = Depends(get_session), user: User = Depends(require("master_data.manage"))
):
    return shift_out(await create_row(session, user, Shift, await shift_values(session, body)))


@router.patch("/shifts/{shift_id}", response_model=ShiftOut)
async def update_shift(
    shift_id: uuid.UUID,
    body: ShiftIn,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("master_data.manage")),
):
    row = await get_or_404(session, Shift, shift_id)
    return shift_out(await update_row(session, user, row, await shift_values(session, body, row)))


@router.delete("/shifts/{shift_id}", status_code=204)
async def delete_shift(
    shift_id: uuid.UUID,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("master_data.manage")),
):
    # All rows are locked, so two people cannot each delete one of the last two shifts.
    rows = (await session.scalars(select(Shift).order_by(Shift.id).with_for_update())).all()
    row = next((shift for shift in rows if shift.id == shift_id), None)
    if row is None:
        raise HTTPException(404, "Shift not found")
    if len(rows) == 1:
        raise HTTPException(409, "This is the only shift. Without a shift, no order can be planned. Add another shift first.")
    await delete_row(session, user, row)


@router.get("/holidays", response_model=list[HolidayOut])
async def list_holidays(session: AsyncSession = Depends(get_session), user: User = Depends(current_user)):
    return (await session.scalars(select(Holiday).order_by(Holiday.holiday_date))).all()


@router.post("/holidays", response_model=HolidayOut, status_code=201)
async def create_holiday(
    body: HolidayIn, session: AsyncSession = Depends(get_session), user: User = Depends(require("master_data.manage"))
):
    return await create_row(session, user, Holiday, body.model_dump())


@router.patch("/holidays/{holiday_id}", response_model=HolidayOut)
async def update_holiday(
    holiday_id: uuid.UUID,
    body: HolidayIn,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("master_data.manage")),
):
    return await update_row(
        session, user, await get_or_404(session, Holiday, holiday_id), changed_values(body)
    )


@router.delete("/holidays/{holiday_id}", status_code=204)
async def delete_holiday(
    holiday_id: uuid.UUID,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("master_data.manage")),
):
    row = await session.get(Holiday, holiday_id, with_for_update=True)
    if row is None:
        raise HTTPException(404, "Holiday not found")
    await delete_row(session, user, row)
