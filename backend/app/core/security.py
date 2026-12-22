"""Password hashing, JWT tokens, and role checks."""

import hashlib
import hmac
import uuid
from datetime import UTC, datetime, timedelta

import jwt
from fastapi import Depends, HTTPException, Query, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from passlib.context import CryptContext
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.db import get_session
from app.models import User

ROLES = ("manager", "sales", "planner", "store", "qc", "admin")

password_context = CryptContext(schemes=["bcrypt"], deprecated="auto")
bearer_scheme = HTTPBearer(auto_error=False)


def hash_password(plain_password: str) -> str:
    return password_context.hash(plain_password)


def verify_password(plain_password: str, password_hash: str) -> bool:
    try:
        return password_context.verify(plain_password, password_hash)
    except ValueError:  # bcrypt refuses more than 72 bytes and NUL; such a password was never stored
        return False


def verify_missing_user() -> None:
    """Spend the same time as a real check, so a login attempt does not reveal which emails exist."""
    password_context.dummy_verify()


def password_stamp(password_hash: str) -> str:
    """Changes when the password changes, so tokens issued before a reset stop working."""
    return hmac.new(settings.jwt_secret.encode(), password_hash.encode(), hashlib.sha256).hexdigest()[:16]


def token_matches_password(payload: dict, user: User) -> bool:
    # Tokens without a stamp come from before this check, or from in-process calls; both expire normally.
    stamp = payload.get("pwd")
    return stamp is None or hmac.compare_digest(str(stamp).encode(), password_stamp(user.password_hash).encode())


def create_access_token(user_id: uuid.UUID, role: str, password_hash: str | None = None) -> str:
    expires_at = datetime.now(UTC) + timedelta(minutes=settings.jwt_expire_minutes)
    payload = {"sub": str(user_id), "role": role, "exp": expires_at}
    if password_hash is not None:
        payload["pwd"] = password_stamp(password_hash)
    return jwt.encode(payload, settings.jwt_secret, algorithm="HS256")


def decode_access_token(token: str) -> dict:
    """Raises jwt.PyJWTError when the token is invalid or expired."""
    return jwt.decode(token, settings.jwt_secret, algorithms=["HS256"])


async def current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    token: str | None = Query(default=None, include_in_schema=False),
    session: AsyncSession = Depends(get_session),
) -> User:
    """Reads the JWT from the Authorization header, or from ?token= (for files opened in an iframe)."""
    unauthorized = HTTPException(
        status.HTTP_401_UNAUTHORIZED, "Not logged in", {"WWW-Authenticate": "Bearer"}
    )
    raw_token = credentials.credentials if credentials is not None else token
    if not raw_token:
        raise unauthorized
    try:
        payload = decode_access_token(raw_token)
        user_id = uuid.UUID(payload["sub"])
    except (jwt.PyJWTError, KeyError, ValueError):
        raise unauthorized from None
    user = await session.get(User, user_id)
    if user is None or not user.is_active or not token_matches_password(payload, user):
        raise unauthorized
    from app.core.permissions import load_capabilities  # permissions imports this module

    return await load_capabilities(session, user)
