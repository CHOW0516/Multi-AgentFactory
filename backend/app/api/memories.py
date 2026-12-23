"""List the active factory memories and remove wrong ones."""

import uuid

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import write_audit
from app.core.db import get_session
from app.core.permissions import require
from app.models import FactoryMemory, User
from app.orchestrator.memory import search_memories
from app.schemas.api import FactoryMemoryOut

router = APIRouter(tags=["memories"])


@router.get("/memories", response_model=list[FactoryMemoryOut])
async def list_memories(
    scope_type: str | None = None,
    q: str | None = None,
    limit: int = Query(20, ge=1, le=50),
    session: AsyncSession = Depends(get_session),
    user=Depends(require("orders.view")),
):
    rows = await search_memories(session, scope_type=scope_type, query=q, limit=limit)
    writers = {row.created_by for row in rows if row.created_by}
    names = dict((await session.execute(select(User.id, User.name).where(User.id.in_(writers)))).all())
    return [
        FactoryMemoryOut.model_validate(row).model_copy(update={"created_by_name": names.get(row.created_by)})
        for row in rows
    ]


@router.delete("/memories/{memory_id}", status_code=204)
async def remove_memory(
    memory_id: uuid.UUID,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("settings.manage")),
):
    """Hides the memory from Ping and the agents. The row stays for the audit trail."""
    row = await session.get(FactoryMemory, memory_id, with_for_update=True)
    if row is None or not row.active:
        raise HTTPException(404, "This memory was already removed.")
    row.active = False
    text = {"scope": f"{row.scope_type}:{row.scope_key}", "summary": row.summary}
    await write_audit(session, user, "update", "factory_memories", row.id, text | {"active": True}, text | {"active": False})
    await session.commit()
