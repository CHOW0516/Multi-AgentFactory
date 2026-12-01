"""Apply the team approval timing policy to proposals from chat."""

from datetime import UTC, datetime, timedelta

from sqlalchemy import or_, select

from app.api.settings import effective_settings
from app.core.db import session_scope
from app.core.permissions import can, users_with
from app.models import ActionProposal, User
from app.orchestrator.outbox import notify


async def advance(now=None):
    now = now or datetime.now(UTC)
    async with session_scope() as session:
        policy = await effective_settings(session)
        remind_by = now - timedelta(hours=policy["approval_reminder_hours"])
        escalate_by = now - timedelta(hours=policy["approval_escalation_hours"])
        rows = await session.scalars(
            select(ActionProposal)
            .where(
                ActionProposal.status == "pending",
                or_(
                    (ActionProposal.reminded_at.is_(None)) & (ActionProposal.created_at <= remind_by),
                    (ActionProposal.escalated_at.is_(None)) & (ActionProposal.created_at <= escalate_by),
                ),
            )
            .order_by(ActionProposal.created_at, ActionProposal.id)
            .limit(50)
            .with_for_update(skip_locked=True)
        )
        for row in rows:
            primary = await session.get(User, row.requester_id)
            link = f"/approvals?proposal={row.id}"
            if row.reminded_at is None and row.created_at <= remind_by:
                recipients = (
                    [primary]
                    if primary and await can(session, primary, "assistant.actions")
                    else await users_with(session, "assistant.actions", include_admins=False)
                )
                notify(session, recipients, "approval_reminder", f"Chat proposal pending for {row.target_label}", link=link)
                row.reminded_at = now
            if row.escalated_at is None and row.created_at <= escalate_by:
                backup = await session.get(User, primary.backup_approver_id) if primary and primary.backup_approver_id else None
                recipients = (
                    [backup]
                    if backup and await can(session, backup, "assistant.actions")
                    else await users_with(session, "assistant.actions", include_admins=False)
                )
                notify(session, recipients, "approval_escalated", f"Chat proposal needs backup review for {row.target_label}", link=link)
                row.escalated_at = now
