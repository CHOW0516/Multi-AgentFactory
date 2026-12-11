"""Auditable, cited cross-thread operational memory for Ping and Agent Huddles."""

from __future__ import annotations

import uuid
from decimal import Decimal

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Customer, FactoryMemory, Machine, Order, OrderLine, Part

VALID_SCOPES = ("customer", "machine", "part", "policy", "general")


async def record_memory(
    session: AsyncSession,
    *,
    scope_type: str,
    scope_key: str,
    summary: str,
    source_type: str,
    source_id: uuid.UUID | None = None,
    confidence: float = 0.85,
    created_by: uuid.UUID | None = None,
) -> FactoryMemory:
    scope_type = scope_type if scope_type in VALID_SCOPES else "general"
    scope_key = scope_key.strip()[:80] or "factory"
    summary = summary.strip()[:600]
    if source_id is not None:
        existing = await session.scalar(
            select(FactoryMemory).where(
                FactoryMemory.scope_type == scope_type,
                FactoryMemory.scope_key == scope_key,
                FactoryMemory.source_type == source_type,
                FactoryMemory.source_id == source_id,
                FactoryMemory.active.is_(True),
            )
        )
        if existing is not None:
            existing.summary = summary
            return existing
    row = FactoryMemory(
        scope_type=scope_type,
        scope_key=scope_key,
        summary=summary,
        source_type=source_type,
        source_id=source_id,
        confidence=Decimal(f"{max(0.0, min(1.0, confidence)):.3f}"),
        created_by=created_by,
        active=True,
    )
    session.add(row)
    await session.flush()
    return row


async def search_memories(
    session: AsyncSession,
    *,
    scope_type: str | None = None,
    scope_key: str | None = None,
    query: str | None = None,
    limit: int = 10,
) -> list[FactoryMemory]:
    stmt = select(FactoryMemory).where(FactoryMemory.active.is_(True))
    if scope_type:
        stmt = stmt.where(FactoryMemory.scope_type == scope_type)
    if scope_key:
        stmt = stmt.where(FactoryMemory.scope_key.ilike(f"%{scope_key.strip()}%"))
    if query:
        like = f"%{query.strip()}%"
        stmt = stmt.where(or_(FactoryMemory.scope_key.ilike(like), FactoryMemory.summary.ilike(like)))
    stmt = stmt.order_by(FactoryMemory.created_at.desc(), FactoryMemory.id).limit(max(1, min(limit, 30)))
    return list(await session.scalars(stmt))


async def relevant_memories_for(
    session: AsyncSession,
    *,
    order_id: uuid.UUID | None = None,
    customer_keys: set[str] | None = None,
    machine_codes: set[str] | None = None,
    part_numbers: set[str] | None = None,
    limit: int = 6,
) -> list[dict]:
    """Fetch cited factory memories matching the current order, customer, machine, or part."""
    c_keys = set(customer_keys or ())
    m_keys = set(machine_codes or ())
    p_keys = set(part_numbers or ())
    if order_id is not None:
        order = await session.get(Order, order_id)
        if order is not None:
            if order.customer_id:
                cust = await session.get(Customer, order.customer_id)
                if cust:
                    c_keys.update({cust.code, cust.name})
            lines = list(await session.scalars(select(OrderLine).where(OrderLine.order_id == order.id)))
            part_ids = {line.part_id for line in lines if line.part_id}
            if part_ids:
                for part in await session.scalars(select(Part).where(Part.id.in_(part_ids))):
                    p_keys.add(part.part_number)
    filters = []
    if c_keys:
        filters.append((FactoryMemory.scope_type == "customer") & (FactoryMemory.scope_key.in_(c_keys)))
    if m_keys:
        filters.append((FactoryMemory.scope_type == "machine") & (FactoryMemory.scope_key.in_(m_keys)))
    if p_keys:
        filters.append((FactoryMemory.scope_type == "part") & (FactoryMemory.scope_key.in_(p_keys)))
    filters.append(FactoryMemory.scope_type == "policy")

    rows = list(
        await session.scalars(
            select(FactoryMemory)
            .where(FactoryMemory.active.is_(True), or_(*filters))
            .order_by(FactoryMemory.created_at.desc(), FactoryMemory.id)
            .limit(limit)
        )
    )
    return [
        {
            "id": str(row.id),
            "scope": f"{row.scope_type}:{row.scope_key}",
            "summary": row.summary,
            "source": row.source_type,
            "recorded_at": row.created_at.date().isoformat() if row.created_at else None,
        }
        for row in rows
    ]


async def machine_codes_for_ids(session: AsyncSession, machine_ids: list[uuid.UUID]) -> set[str]:
    if not machine_ids:
        return set()
    return set(await session.scalars(select(Machine.code).where(Machine.id.in_(machine_ids))))
