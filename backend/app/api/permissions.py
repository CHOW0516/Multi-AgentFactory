"""Admin screen for department permissions. Only admins; nobody can grant admin-only capabilities."""

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import delete, select, text

from app.core.audit import write_audit
from app.core.db import get_session
from app.core.permissions import ADMIN_ONLY, CAPABILITIES, DEPARTMENTS, require
from app.models import DepartmentPermission, User
from app.orchestrator.outbox import emit

router = APIRouter(tags=["permissions"])


class CapabilityOut(BaseModel):
    key: str
    description: str
    admin_only: bool


class PermissionsOut(BaseModel):
    capabilities: list[CapabilityOut]
    departments: list[str]
    grants: dict[str, list[str]]


class GrantsIn(BaseModel):
    capabilities: list[str] = Field(max_length=len(CAPABILITIES))


async def current_grants(session) -> dict[str, list[str]]:
    grants: dict[str, list[str]] = {role: [] for role in DEPARTMENTS}
    rows = await session.execute(select(DepartmentPermission.role, DepartmentPermission.capability))
    for role, capability in rows:
        if role in grants and capability in CAPABILITIES:
            grants[role].append(capability)
    return {role: sorted(caps, key=list(CAPABILITIES).index) for role, caps in grants.items()}


@router.get("/admin/permissions", response_model=PermissionsOut)
async def read_permissions(session=Depends(get_session), user: User = Depends(require("permissions.manage"))):
    return PermissionsOut(
        capabilities=[
            CapabilityOut(key=key, description=text_, admin_only=key in ADMIN_ONLY)
            for key, text_ in CAPABILITIES.items()
        ],
        departments=list(DEPARTMENTS),
        grants=await current_grants(session),
    )


@router.put("/admin/permissions/{role}", response_model=PermissionsOut)
async def update_permissions(
    role: str,
    body: GrantsIn,
    session=Depends(get_session),
    user: User = Depends(require("permissions.manage")),
):
    if role not in DEPARTMENTS:
        raise HTTPException(404, "Unknown department")
    wanted = set(body.capabilities)
    unknown = sorted(wanted - set(CAPABILITIES))
    if unknown:
        raise HTTPException(422, f"Unknown capability: {', '.join(unknown)}")
    fixed = sorted(wanted & ADMIN_ONLY)
    if fixed:
        raise HTTPException(422, f"Only admins can have: {', '.join(fixed)}")
    # Serialise edits so two admins saving at once cannot interleave their diffs.
    await session.execute(text("SELECT pg_advisory_xact_lock(hashtextextended('department_permissions', 0))"))
    before = set((await current_grants(session))[role])
    if before != wanted:
        await session.execute(delete(DepartmentPermission).where(DepartmentPermission.role == role))
        session.add_all(DepartmentPermission(role=role, capability=cap) for cap in sorted(wanted))
        await write_audit(
            session,
            user,
            "update_permissions",
            "department",
            role,
            {"capabilities": sorted(before)},
            {
                "capabilities": sorted(wanted),
                "added": sorted(wanted - before),
                "removed": sorted(before - wanted),
            },
        )
        emit(session, "event.permissions.changed", {"role": role})
        await session.commit()
    return await read_permissions(session, user)
