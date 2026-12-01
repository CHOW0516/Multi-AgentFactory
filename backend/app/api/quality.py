import uuid

from fastapi import APIRouter, Depends, HTTPException

from app.agents.quality import get_plan, get_records, verify
from app.core.db import get_session
from app.core.permissions import require
from app.models import Order
from app.schemas.api import QcPlanOut, QcRecordOut

# The QC department was retired (migration 0009): QC history stays readable, nothing records new checks.
router = APIRouter(tags=["quality"])


@router.get("/qc/orders/{order_id}")
async def quality_order(order_id: uuid.UUID, session=Depends(get_session), user=Depends(require("orders.view"))):
    plan = await get_plan(session, order_id)
    if plan is None:
        if await session.get(Order, order_id) is None:
            raise HTTPException(404, "Order not found")
        return {"plan": None, "records": [], "missing": ["QC plan"]}
    return {
        "plan": QcPlanOut.model_validate(plan),
        "records": [QcRecordOut.model_validate(row) for row in await get_records(session, plan)],
        "missing": await verify(session, order_id),
    }

