from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import write_audit
from app.core.config import EDITABLE_SETTING_KEYS, SETTING_LIMITS, settings
from app.core.db import get_session
from app.core.permissions import require
from app.core.security import current_user
from app.models import AppSetting, User
from app.schemas.api import SettingsOut, SettingsPatch
from app.schemas.preferences import ApprovalPolicyPatch, Preferences, PreferencesPatch

router = APIRouter(tags=["settings"])
APPROVAL_KEYS = ("approval_reminder_hours", "approval_escalation_hours")


async def effective_settings(session: AsyncSession) -> dict[str, float]:
    """Env defaults, overridden by rows in app_settings. Agents should read thresholds through this."""
    values = {key: float(getattr(settings, key)) for key in EDITABLE_SETTING_KEYS}
    rows = (await session.scalars(select(AppSetting).where(AppSetting.key.in_(EDITABLE_SETTING_KEYS)))).all()
    for row in rows:
        values[row.key] = float(row.value)
    return values


@router.get("/settings", response_model=SettingsOut)
async def read_settings(
    session: AsyncSession = Depends(get_session), user: User = Depends(current_user)
) -> SettingsOut:
    return SettingsOut(
        app_mode=settings.app_mode,
        currency=settings.currency,
        timezone=settings.app_timezone,
        values=await effective_settings(session),
        chat_actions_enabled=settings.can_use_chat_actions,
    )


@router.patch("/settings", response_model=SettingsOut)
async def update_settings(
    body: SettingsPatch,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require("settings.manage")),
) -> SettingsOut:
    await save_settings(session, user, body.values)
    await session.commit()
    return await read_settings(session, user)


async def save_settings(session, user, values):
    await session.execute(text("SELECT pg_advisory_xact_lock(hashtextextended('factory.settings', 0))"))
    unknown = set(values) - set(EDITABLE_SETTING_KEYS)
    if unknown:
        raise HTTPException(422, f"These settings cannot be edited: {', '.join(sorted(unknown))}")
    before = await effective_settings(session)
    for key, value in values.items():
        if value < 0:
            raise HTTPException(422, f"{key} cannot be negative")
        low, high = SETTING_LIMITS.get(key, (0, None))
        if value < low or (high is not None and value > high):
            raise HTTPException(422, f"{key} must be between {low} and {high}")
        row = await session.scalar(select(AppSetting).where(AppSetting.key == key))
        if row is None:
            session.add(AppSetting(key=key, value=str(value)))
        else:
            row.value = str(value)
    await session.flush()
    after = await effective_settings(session)
    await write_audit(session, user, "update", "settings", None, before, after)
    return after


@router.get("/me/preferences", response_model=Preferences)
async def read_preferences(user: User = Depends(current_user)):
    return Preferences.model_validate(user.preferences or {})


@router.patch("/me/preferences", response_model=Preferences)
async def update_preferences(
    body: PreferencesPatch, session=Depends(get_session), user: User = Depends(current_user)
):
    account = await session.get(User, user.id, with_for_update=True, populate_existing=True)
    preferences = Preferences.model_validate((account.preferences or {}) | body.model_dump(exclude_none=True))
    account.preferences = preferences.model_dump()
    await session.commit()
    return preferences


async def approval_policy(session, user):
    values = await effective_settings(session)
    backups = await session.scalars(
        select(User).where(User.role == "manager", User.is_active, User.id != user.id).order_by(User.name)
    )
    return {
        "reminder_hours": values[APPROVAL_KEYS[0]],
        "escalation_hours": values[APPROVAL_KEYS[1]],
        "backup_approver_id": user.backup_approver_id,
        "eligible_backups": [{"id": row.id, "name": row.name} for row in backups],
    }


@router.get("/approval-policy")
async def read_approval_policy(session=Depends(get_session), user: User = Depends(require("approvals.decide"))):
    return await approval_policy(session, user)


@router.patch("/approval-policy")
async def update_approval_policy(
    body: ApprovalPolicyPatch, session=Depends(get_session), user: User = Depends(require("approvals.decide"))
):
    if body.escalation_hours < body.reminder_hours:
        raise HTTPException(422, "Escalation must be at or after the reminder")
    await save_settings(session, user, dict(zip(APPROVAL_KEYS, (body.reminder_hours, body.escalation_hours), strict=True)))
    account = await session.get(User, user.id, with_for_update=True, populate_existing=True)
    before = account.backup_approver_id
    if body.backup_approver_id and body.backup_approver_id != before:
        backup = await session.get(User, body.backup_approver_id)
        if backup is None or backup.role != "manager" or not backup.is_active or backup.id == user.id:
            raise HTTPException(422, "Choose another active manager as backup")
    account.backup_approver_id = body.backup_approver_id
    if before != account.backup_approver_id:
        await write_audit(
            session, user, "approval_backup", "user", user.id,
            {"backup": str(before) if before else None},
            {"backup": str(account.backup_approver_id) if account.backup_approver_id else None},
        )
    await session.commit()
    return await approval_policy(session, account)


@router.post("/demo/reset")
async def reset_demo_data(
    session: AsyncSession = Depends(get_session), user: User = Depends(require("settings.manage"))
) -> dict[str, int]:
    """Wipes every table and loads the demo data again, like `python -m app.simulator reset`. Admin only, demo mode only.
    Everyone, including the caller, must log in again afterwards because the users are created again."""
    from app.simulator.seed import seed  # imported here so the API does not load the simulator at startup

    if not settings.is_demo:
        raise HTTPException(403, "Demo reset is only available when APP_MODE=demo")
    # End this request's read transaction so TRUNCATE is not blocked by our own lock on the users table.
    await session.rollback()
    return await seed(reset=True)
