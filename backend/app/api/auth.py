import asyncio
import math
import os
import time
from collections import deque

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import write_audit
from app.core.config import settings
from app.core.db import get_session
from app.core.permissions import CAPABILITIES
from app.core.security import create_access_token, current_user, verify_missing_user, verify_password
from app.models import User
from app.schemas.api import HealthOut, LoginRequest, MeOut, TokenResponse, UserOut

router = APIRouter(tags=["auth"])

# Simple guard against password guessing, in this API process. The low limit counts one email from one address, so
# somebody else's wrong guesses do not lock the real person out. The limit per email slows guessing from many addresses.
MAX_FAILED_LOGINS = 5  # per email from one address
MAX_FAILED_LOGINS_PER_EMAIL = 50  # per email from all addresses together
MAX_FAILED_LOGINS_PER_CLIENT = 20  # per address; higher because people may share one office address
FAILED_LOGIN_WINDOW_SECONDS = 15 * 60
MAX_TRACKED_KEYS = 10_000  # above this, expired entries are swept out
failed_logins: dict[str, deque] = {}


def recent_failures(key: str, now: float) -> int:
    """How many failures still count. Never adds an entry: the key comes from an unknown caller."""
    attempts = failed_logins.get(key)
    if attempts is None:
        return 0
    while attempts and attempts[0] <= now - FAILED_LOGIN_WINDOW_SECONDS:
        attempts.popleft()
    if not attempts:
        del failed_logins[key]
    return len(attempts)


def record_attempt(keys: list[str], now: float) -> None:
    if len(failed_logins) >= MAX_TRACKED_KEYS:
        for key in list(failed_logins):
            recent_failures(key, now)
    for key in keys:
        failed_logins.setdefault(key, deque()).append(now)


def forget_attempt(keys: list[str], now: float) -> None:
    """A correct password clears this person's failures here and takes the attempt off the shared counts."""
    failed_logins.pop(keys[0], None)
    for key in keys[1:]:
        attempts = failed_logins.get(key)
        if attempts and now in attempts:
            attempts.remove(now)
            if not attempts:
                del failed_logins[key]


@router.post("/auth/login", response_model=TokenResponse)
async def login(
    body: LoginRequest, request: Request, session: AsyncSession = Depends(get_session)
) -> TokenResponse:
    email = body.email.strip().lower()
    client = request.client.host if request.client else "unknown"
    keys = [f"login:{client}:{email}", f"client:{client}", f"email:{email}"]
    now = time.monotonic()
    limits = (MAX_FAILED_LOGINS, MAX_FAILED_LOGINS_PER_CLIENT, MAX_FAILED_LOGINS_PER_EMAIL)
    waits = [
        failed_logins[key][-limit] + FAILED_LOGIN_WINDOW_SECONDS - now
        for key, limit in zip(keys, limits, strict=True)
        if recent_failures(key, now) >= limit
    ]
    if waits:
        minutes = math.ceil(max(waits) / 60)
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS, f"Too many failed logins. Try again in {minutes} minute(s)."
        )
    # Count the attempt before the first await, or parallel guesses would all pass the check above.
    record_attempt(keys, now)
    user = await session.scalar(select(User).where(func.lower(User.email) == email))
    # bcrypt takes about 0.3 s of CPU: run it in a thread so other requests keep moving.
    if user is None or not user.is_active:
        await asyncio.to_thread(verify_missing_user)
        correct = False
    else:
        correct = await asyncio.to_thread(verify_password, body.password, user.password_hash)
    if not correct:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Wrong email or password")
    forget_attempt(keys, now)
    await write_audit(session, user, "login", "user", user.id)
    await session.commit()
    return TokenResponse(
        access_token=create_access_token(user.id, user.role, user.password_hash), user=UserOut.model_validate(user)
    )


@router.get("/auth/me", response_model=MeOut)
async def me(user: User = Depends(current_user)) -> MeOut:
    capabilities = sorted(CAPABILITIES) if user.role == "admin" else sorted(user.capabilities)
    return MeOut(**UserOut.model_validate(user).model_dump(), capabilities=capabilities)


@router.get("/health", response_model=HealthOut)
async def health(response: Response, session: AsyncSession = Depends(get_session)) -> HealthOut:
    revision = os.getenv("RENDER_GIT_COMMIT")
    if revision:
        response.headers["X-App-Revision"] = revision[:12]
    try:
        await asyncio.wait_for(session.execute(text("SELECT 1")), timeout=3)
        database_ok = True
    except Exception:
        database_ok = False
        response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE
    return HealthOut(
        status="ok" if database_ok else "degraded", database=database_ok, app_mode=settings.app_mode
    )
