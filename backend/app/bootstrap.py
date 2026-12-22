"""Initialize a fresh deployment without importing simulator data in production."""

import asyncio

from sqlalchemy import select, text

from app.core.config import settings
from app.core.db import session_scope
from app.core.security import hash_password
from app.models import User


async def initialize() -> None:
    async with session_scope() as session:
        await session.execute(text("SELECT pg_advisory_xact_lock(hashtext('factory.bootstrap'))"))
        if await session.scalar(select(User.id).limit(1)) is not None:
            return
        if settings.is_demo and settings.seed_demo_on_start:
            from app.simulator.scenarios import add_scenarios
            from app.simulator.seed import seed

            await seed()
            await add_scenarios()
            return
        session.add(User(
            name="Admin", email=settings.admin_email.lower(), role="admin",
            password_hash=hash_password(settings.admin_initial_password),
        ))


if __name__ == "__main__":
    asyncio.run(initialize())
