import csv
import json
import uuid
from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
from sqlalchemy import String, cast, func, or_, select

from app.core.audit import write_audit
from app.core.config import settings
from app.core.db import get_session, session_scope
from app.core.permissions import require
from app.core.security import current_user
from app.messaging.describe import alert_agent, notice_template
from app.models import AuditLog, Notification, User
from app.orchestrator.outbox import OUTBOX
from app.schemas.api import AuditEntryOut, NotificationOut, Page

router = APIRouter(tags=["history", "notifications"])


def audit_query(actor=None, agent=None, user_id=None, entity=None, start=None, end=None, text=None):
    query = select(AuditLog).where(AuditLog.entity != OUTBOX, AuditLog.entity != "p3_machine_replan")
    if actor:
        people = select(User.id).where(
            or_(User.name.icontains(actor, autoescape=True), User.email.icontains(actor, autoescape=True))
        )
        query = query.where(
            or_(AuditLog.agent.icontains(actor, autoescape=True), AuditLog.user_id.in_(people))
        )
    if agent:
        query = query.where(AuditLog.agent == agent)
    if user_id:
        query = query.where(AuditLog.user_id == user_id)
    if entity:
        query = query.where(or_(AuditLog.entity == entity, AuditLog.entity_id == entity))
    if start:
        query = query.where(AuditLog.created_at >= history_time(start))
    if end:
        if isinstance(end, datetime):
            query = query.where(AuditLog.created_at <= history_time(end))
        else:
            query = query.where(AuditLog.created_at < history_time(end + timedelta(days=1)))
    if text:
        query = query.where(
            or_(
                *(
                    column.icontains(text, autoescape=True)
                    for column in (
                        AuditLog.action,
                        AuditLog.entity,
                        cast(AuditLog.before, String),
                        cast(AuditLog.after, String),
                    )
                )
            )
        )
    return query.order_by(AuditLog.created_at.desc(), AuditLog.id)


def history_time(value):
    timezone = ZoneInfo(settings.app_timezone)
    if not isinstance(value, datetime):
        value = datetime.combine(value, time.min)
    # Convert here: a date near year 1 or 9999 must fail before an export starts to answer.
    return (value if value.tzinfo else value.replace(tzinfo=timezone)).astimezone(UTC)


@router.get("/history", response_model=Page[AuditEntryOut])
async def history(
    actor: str | None = None,
    agent: str | None = None,
    user_id: uuid.UUID | None = None,
    entity: str | None = None,
    start: date | datetime | None = Query(None, alias="from"),
    end: date | datetime | None = Query(None, alias="to"),
    q: str | None = None,
    text: str | None = None,
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200),
    session=Depends(get_session),
    user=Depends(require("history.view")),
):
    query = audit_query(actor, agent, user_id, entity, start, end, q or text)
    total = await session.scalar(select(func.count()).select_from(query.order_by(None).subquery()))
    items = list(await session.scalars(query.offset((page - 1) * page_size).limit(page_size)))
    return dict(items=items, total=total, page=page, page_size=page_size)


def csv_value(value):
    if isinstance(value, (dict, list)):
        return json.dumps(value, ensure_ascii=False, default=str)
    text = str(value) if value is not None else ""
    return "'" + text if text.lstrip().startswith(("=", "+", "-", "@")) else text


class Echo:
    """csv.writer needs a file; this one hands each line straight back."""

    write = staticmethod(str)


def csv_lines(rows) -> str:
    writer = csv.writer(Echo)
    return "".join(writer.writerow(row) for row in rows)


@router.get("/history/export.csv")
async def export_csv(
    actor: str | None = None,
    agent: str | None = None,
    user_id: uuid.UUID | None = None,
    entity: str | None = None,
    start: date | datetime | None = Query(None, alias="from"),
    end: date | datetime | None = Query(None, alias="to"),
    q: str | None = None,
    text: str | None = None,
    user=Depends(require("history.view")),
):
    fields = list(AuditEntryOut.model_fields)
    # Plain columns, sent in parts: the log grows without limit, so never hold all of it in memory.
    # PostgreSQL writes JSON as json.dumps does, so take it as text instead of parsing and dumping every row.
    query = audit_query(actor, agent, user_id, entity, start, end, q or text).with_only_columns(
        *(
            func.nullif(cast(getattr(AuditLog, field), String), "null")
            if field in ("before", "after") else getattr(AuditLog, field)
            for field in fields
        )
    )

    async def parts():
        yield csv_lines([fields])
        async with session_scope() as session:
            async for rows in (await session.stream(query)).partitions(1000):
                yield csv_lines([csv_value(value) for value in row] for row in rows)

    return StreamingResponse(
        parts(),
        media_type="text/csv",
        headers={"Content-Disposition": "attachment; filename=audit-log.csv"},
    )


def show_notification(row) -> NotificationOut:
    return NotificationOut.model_validate(row).model_copy(update={
        "agent": alert_agent(row.kind), "message_template": notice_template(row.title),
        "detail_template": notice_template(row.body, detail=True),
    })


@router.get("/notifications", response_model=list[NotificationOut])
async def notifications(
    unread: bool = False,
    limit: int = Query(100, ge=1, le=200),
    session=Depends(get_session),
    user=Depends(current_user),
):
    query = select(Notification).where(Notification.user_id == user.id)
    if unread:
        query = query.where(Notification.read_at.is_(None))
    rows = await session.scalars(query.order_by(Notification.created_at.desc()).limit(limit))
    return [show_notification(row) for row in rows]


@router.post("/notifications/{notification_id}/read", response_model=NotificationOut)
async def mark_read(notification_id: uuid.UUID, session=Depends(get_session), user=Depends(current_user)):
    row = await session.scalar(
        select(Notification)
        .where(Notification.id == notification_id, Notification.user_id == user.id)
        .with_for_update()
    )
    if row is None:
        raise HTTPException(404, "Notification not found")
    if not row.read_at:
        row.read_at = datetime.now(UTC)
        await write_audit(session, user, "read", "notification", row.id)
        await session.commit()
    return show_notification(row)


@router.post("/notifications/read-all")
async def mark_all_read(session=Depends(get_session), user=Depends(current_user)) -> dict[str, int]:
    from sqlalchemy import update

    now = datetime.now(UTC)
    result = await session.execute(
        update(Notification)
        .where(Notification.user_id == user.id, Notification.read_at.is_(None))
        .values(read_at=now)
    )
    count = int(result.rowcount or 0)
    if count > 0:
        await write_audit(session, user, "read_all", "notification", None, after={"count": count})
        await session.commit()
    return {"marked_read": count}
