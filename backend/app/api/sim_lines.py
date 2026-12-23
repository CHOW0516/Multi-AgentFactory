"""Saved lines for the machine line simulator.

The simulation itself runs in the desktop app. The server only stores the drawn line so it can be
opened again and shared. Departments with simulator.use (and admin) can read and edit. The assistant
can copy a saved line into a scenario with prepare_scenario; results are simulated, never live.
"""

import copy
import uuid
from datetime import datetime
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import write_audit
from app.core.db import get_session
from app.core.permissions import has, require
from app.models import SimLine, User

router = APIRouter(tags=["line simulator"])


class SimBlock(BaseModel):
    id: str = Field(min_length=1, max_length=40)
    kind: Literal["source", "machine", "sink"]
    name: str = Field(min_length=1, max_length=60)
    machineType: str = Field(max_length=40)
    x: float = Field(allow_inf_nan=False)
    y: float = Field(allow_inf_nan=False)
    cycleSeconds: float = Field(ge=0, le=86_400)
    setupMinutes: float = Field(ge=0, le=10_000)
    scrapPercent: float = Field(ge=0, le=100)
    breakdownsPerDay: float = Field(ge=0, le=100)
    repairMinutes: float = Field(ge=0, le=10_000)


class SimLink(BaseModel):
    id: str = Field(min_length=1, max_length=40)
    # "from" is a Python keyword, so the field is named from_id and read/written as "from".
    model_config = ConfigDict(populate_by_name=True)
    from_id: str = Field(alias="from", max_length=40)
    to: str = Field(max_length=40)


class SimJob(BaseModel):
    id: str = Field(min_length=1, max_length=40)
    name: str = Field(min_length=1, max_length=60)
    quantity: int = Field(ge=1, le=20_000)
    startHour: float = Field(ge=0, le=8_760)
    dueHour: float = Field(ge=0, le=8_760)


class SimDesign(BaseModel):
    blocks: list[SimBlock] = Field(max_length=100)
    links: list[SimLink] = Field(max_length=400)
    jobs: list[SimJob] = Field(max_length=100)

    @model_validator(mode="after")
    def joined_up(self):
        ids = {block.id for block in self.blocks}
        if len(ids) != len(self.blocks):
            raise ValueError("Two blocks have the same id")
        if any(link.from_id not in ids or link.to not in ids for link in self.links):
            raise ValueError("A link points to a block that is not in the line")
        return self


class SimLineIn(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    name: str = Field(min_length=1, max_length=120)
    design: SimDesign


class SimLineSummary(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: uuid.UUID
    name: str
    updated_at: datetime


class SimLineOut(SimLineSummary):
    design: dict


def design_json(body: SimLineIn) -> dict:
    return body.design.model_dump(by_alias=True)


async def get_line(session: AsyncSession, line_id: uuid.UUID) -> SimLine:
    line = await session.get(SimLine, line_id)
    if line is None:
        raise HTTPException(404, "Line not found")
    return line


@router.get("/sim-lines", response_model=list[SimLineSummary])
async def list_lines(session: AsyncSession = Depends(get_session), user: User = Depends(require("simulator.use"))):
    return (await session.scalars(select(SimLine).order_by(SimLine.name))).all()


@router.get("/sim-lines/{line_id}", response_model=SimLineOut)
async def read_line(line_id: uuid.UUID, session: AsyncSession = Depends(get_session), user: User = Depends(require("simulator.use"))):
    return await get_line(session, line_id)


@router.post("/sim-lines", response_model=SimLineOut, status_code=201)
async def create_line(body: SimLineIn, session: AsyncSession = Depends(get_session), user: User = Depends(require("simulator.use"))):
    line = SimLine(name=body.name.strip(), design=design_json(body), created_by=user.id)
    session.add(line)
    await session.flush()
    await write_audit(session, user, "create", "sim_line", line.id, after={"name": line.name})
    await session.commit()
    await session.refresh(line)
    return line


@router.put("/sim-lines/{line_id}", response_model=SimLineOut)
async def update_line(
    line_id: uuid.UUID, body: SimLineIn, session: AsyncSession = Depends(get_session), user: User = Depends(require("simulator.use"))
):
    line = await get_line(session, line_id)
    line.name = body.name.strip()
    line.design = design_json(body)
    await write_audit(session, user, "update", "sim_line", line.id, after={"name": line.name})
    await session.commit()
    await session.refresh(line)
    return line


@router.delete("/sim-lines/{line_id}", status_code=204)
async def delete_line(line_id: uuid.UUID, session: AsyncSession = Depends(get_session), user: User = Depends(require("simulator.use"))):
    line = await get_line(session, line_id)
    await write_audit(session, user, "delete", "sim_line", line.id, before={"name": line.name})
    await session.delete(line)
    await session.commit()


SCENARIO_NOTE = "Simulated only: the live schedule, orders and machines are not changed."


def _pick(items: list[dict], wanted: str, label: str) -> dict:
    key = str(wanted).strip().lower()
    found = [item for item in items if item["id"].lower() == key or item["name"].strip().lower() == key]
    if len(found) != 1:
        raise ValueError(f"Choose exactly one {label} named or numbered '{wanted}'.")
    return found[0]


async def prepare_scenario(session: AsyncSession, user: User, arguments: dict) -> dict:
    """Assistant tool: copy a saved line with the requested changes into a new scenario line.

    Reuses the line simulator's own validation (SimLineIn) and engine (run in the page). The original
    line is never modified, and nothing outside the simulator sandbox is written."""
    if not has(user, "simulator.use"):
        return {"error": "Your department cannot use the line simulator."}
    wanted = str(arguments.get("line", "")).strip()
    lines = list((await session.scalars(select(SimLine).order_by(SimLine.name))).all())
    matches = [line for line in lines if str(line.id) == wanted or line.name.strip().lower() == wanted.lower()]
    if len(matches) != 1:
        return {"error": "Name one saved line.", "saved_lines": [line.name for line in lines][:20]}
    source = matches[0]
    design = copy.deepcopy(source.design)
    changes = []
    try:
        for change in arguments.get("jobs") or []:
            job = _pick(design.get("jobs", []), change.get("job", ""), "job")
            for field, key in (("quantity", "quantity"), ("start_hour", "startHour"), ("due_hour", "dueHour")):
                if field in change:
                    changes.append(f"{job['name']}: {key} {job.get(key)} → {change[field]}")
                    job[key] = change[field]
        for change in arguments.get("machines") or []:
            block = _pick([b for b in design.get("blocks", []) if b.get("kind") == "machine"], change.get("machine", ""), "machine")
            for field, key in (("cycle_seconds", "cycleSeconds"), ("setup_minutes", "setupMinutes")):
                if field in change:
                    changes.append(f"{block['name']}: {key} {block.get(key)} → {change[field]}")
                    block[key] = change[field]
    except (ValueError, TypeError, AttributeError) as error:
        return {"error": str(error)}
    if not changes:
        return {"error": "Say what to change: job quantity/start/due hours or machine cycle/setup times."}
    name = str(arguments.get("scenario_name") or f"{source.name} — scenario")[:120]
    try:
        body = SimLineIn.model_validate({"name": name, "design": design})
    except ValidationError as error:
        return {"error": "The changed line is not valid: " + "; ".join(e["msg"] for e in error.errors()[:3])}
    design = design_json(body)
    # A repeated or replayed identical call (same turn, worker recovery) reuses the scenario instead of copying it.
    line = await session.scalar(
        select(SimLine).where(SimLine.created_by == user.id, SimLine.name == body.name.strip(), SimLine.design == design).limit(1)
    )
    if line is None:
        line = SimLine(name=body.name.strip(), design=design, created_by=user.id)
        session.add(line)
        await session.flush()
        await write_audit(
            session, user, "create", "sim_line", line.id, after={"name": line.name, "from": str(source.id), "changes": changes}
        )
        await session.commit()
    return {
        "scenario_line_id": line.id,
        "name": line.name,
        "based_on": source.name,
        "changes": changes,
        "open": f"/line-simulator?line={line.id}&autorun=1",
        "note": SCENARIO_NOTE,
    }
