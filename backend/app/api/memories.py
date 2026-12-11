"""Read-only API for active cited factory memories."""

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_session
from app.core.permissions import require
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
    return [FactoryMemoryOut.model_validate(row) for row in rows]
