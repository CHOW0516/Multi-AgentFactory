"""Agent huddles: read-only. The orchestrator runs them (app/orchestrator/huddles.py)."""

import uuid

from fastapi import APIRouter, Depends, Query
from sqlalchemy import select

from app.core.db import get_session
from app.core.permissions import require
from app.models import Huddle, Order
from app.schemas.api import HuddleOut

router = APIRouter(tags=["huddles"])


@router.get("/huddles", response_model=list[HuddleOut])
async def list_huddles(
    order_id: uuid.UUID | None = None,
    limit: int = Query(20, ge=1, le=100),
    session=Depends(get_session),
    user=Depends(require("orders.view")),
):
    """Newest first. With order_id, only the huddles about that order."""
    query = select(Huddle).order_by(Huddle.created_at.desc(), Huddle.id).limit(limit)
    if order_id:
        query = query.where(Huddle.order_ids.contains([str(order_id)]))
    huddles = list(await session.scalars(query))
    identifiers = {uuid.UUID(identifier) for huddle in huddles for identifier in huddle.order_ids}
    numbers = dict(
        (await session.execute(select(Order.id, Order.order_number).where(Order.id.in_(identifiers)))).all()
    )
    return [
        HuddleOut(
            id=huddle.id,
            created_at=huddle.created_at,
            finished_at=huddle.finished_at,
            reason=huddle.reason,
            status=huddle.status,
            orders=[
                dict(order_id=identifier, order_number=numbers.get(uuid.UUID(identifier), "Removed order"))
                for identifier in huddle.order_ids
            ],
            views=huddle.views,
            picks=huddle.picks,
            summary=huddle.summary,
            localizations=huddle.localizations,
            rounds=huddle.rounds,
        )
        for huddle in huddles
    ]
