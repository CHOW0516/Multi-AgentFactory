"""Create and verify production inspections."""

from datetime import UTC, datetime, timedelta

from sqlalchemy import func, select

from app.core.audit import write_audit
from app.models import OrderLine, Part, QcPlan, QcRecord
from app.orchestrator.workflow import lock_order


async def get_plan(session, order_id):
    return await session.scalar(
        select(QcPlan).where(QcPlan.order_id == order_id).order_by(QcPlan.created_at).limit(1)
    )


async def get_records(session, plan):
    return list(
        await session.scalars(
            select(QcRecord).where(QcRecord.qc_plan_id == plan.id).order_by(QcRecord.created_at, QcRecord.id)
        )
    )


async def create_plan(session, order_id):
    if await lock_order(session, order_id) is None:
        raise ValueError("Unknown order")
    plan = await get_plan(session, order_id)
    if plan:
        return plan
    lines = (
        await session.execute(
            select(OrderLine, Part)
            .outerjoin(Part)
            .where(OrderLine.order_id == order_id)
            .order_by(OrderLine.line_number)
        )
    ).all()
    checks = []
    for line, part in lines:
        interval = max(1, part.qc_sample_every or 50) if part else 50
        spec = part.qc_notes if part else None
        name = f"Line {line.line_number}"
        checks.append(dict(name=f"{name}: first piece", kind="first_piece", every_n=None, spec=spec))
        for piece in range(interval, int(line.quantity) + 1, interval):
            if piece != 1:
                checks.append(dict(name=f"{name}: piece {piece}", kind="sample", every_n=interval, spec=spec))
    if not checks:
        checks.append(dict(name="First piece", kind="first_piece", every_n=None, spec=None))
    plan = QcPlan(order_id=order_id, checks=checks)
    session.add(plan)
    await session.flush()
    await write_audit(
        session, "quality", "create_qc_plan", "order", order_id, after={"plan_id": str(plan.id)}
    )
    return plan


async def verify(session, order_id):
    plan = await get_plan(session, order_id)
    if plan is None:
        return ["QC plan"]
    latest = {record.check_name: record.result for record in await get_records(session, plan)}
    return [check["name"] for check in plan.checks if latest.get(check["name"]) != "pass"]


async def huddle_facts(session, order_ids) -> dict[str, list[str]]:
    """Per order: inspections failed on it, and failures on the same parts in the last 30 days."""
    since = datetime.now(UTC) - timedelta(days=30)
    facts = {}
    for order_id in order_ids:
        lines = []
        failed_here = await session.scalar(
            select(func.count()).where(QcRecord.order_id == order_id, QcRecord.result == "fail")
        )
        if failed_here:
            lines.append(f"{failed_here} failed inspection(s) on this order")
        parts = select(OrderLine.part_id).where(OrderLine.order_id == order_id, OrderLine.part_id.is_not(None))
        recent = (
            await session.execute(
                select(Part.part_number, func.count())
                .select_from(QcRecord)
                .join(OrderLine, OrderLine.order_id == QcRecord.order_id)
                .join(Part, Part.id == OrderLine.part_id)
                .where(
                    QcRecord.result == "fail",
                    QcRecord.created_at >= since,
                    QcRecord.order_id != order_id,
                    OrderLine.part_id.in_(parts),
                )
                .group_by(Part.part_number)
            )
        ).all()
        for part_number, count in recent:
            lines.append(f"part {part_number} failed {count} inspection(s) on other orders in 30 days")
        if await get_plan(session, order_id) is None:
            lines.append("no inspection plan yet")
        facts[str(order_id)] = lines or ["no quality problems recorded"]
    return facts
