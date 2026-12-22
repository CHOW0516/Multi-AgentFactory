"""Department permissions: which department (user role) may use which capability.

Grants live in `department_permissions` so an admin can change them at runtime. The user's role and
grants are read on every request, so a change applies to logged-in users at their next request.
Admin always passes every check (admin parity); validation, transactions and audit still run.
"""

from fastapi import Depends, HTTPException, status
from sqlalchemy import false as sa_false
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import current_user
from app.models import DepartmentPermission, User

# Capability -> what it allows. Order is the order the admin screen shows them in.
CAPABILITIES: dict[str, str] = {
    "orders.view": "See orders, their documents, timelines and discussions",
    "orders.review": "Upload POs, correct and confirm extracted PO fields, record customer answers",
    "orders.cancel": "Cancel an order that has not started production",
    "orders.manage": "Retry failed orders and cancel orders in production",
    "orders.check": "Record the final check of finished parts",
    "orders.deliver": "Record deliveries to customers",
    "approvals.view": "See approvals",
    "approvals.decide": "Decide approvals and set the approval policy",
    "quotations.view": "See quotations",
    "quotations.manage": "Create and edit quotations",
    "materials.view": "See materials, stock, holds and purchase requests",
    "materials.manage": "Record stock movements",
    "materials.count": "Record physical stock counts",
    "schedule.view": "See the production schedule and run what-if checks",
    "schedule.apply": "Apply schedule changes proposed by the assistant",
    "machines.report": "Report machine status, output and breakdowns",
    "master_data.manage": "Edit customers, parts, suppliers, shifts and holidays",
    "floor.view": "See the factory floor and machine overviews",
    "layout.edit": "Edit the factory floor layout",
    "agent_map.view": "See the agent map and agent activity",
    "history.view": "See and export the audit history",
    "dashboards.view": "See dashboards and the needs-attention list",
    "simulator.use": "Use the line simulator",
    "prices.view": "See prices, costs and margins",
    "email.view": "Read client emails in the shared mailbox",
    "email.draft": "Draft client emails",
    "email.send": "Send client emails",
    "assistant.use": "Use the assistant",
    "assistant.actions": "Ask the assistant to draft changes and decide its proposals",
    # Fixed to admin; never grantable.
    "settings.manage": "Manage users, machines, business rules and demo data",
    "permissions.manage": "Change department permissions",
    "mail.connect": "Connect or disconnect the shared Google mailbox",
}
ADMIN_ONLY = frozenset({"settings.manage", "permissions.manage", "mail.connect", "layout.edit"})
DEPARTMENTS = ("manager", "sales", "planner", "store")  # admin is implicit; qc was retired in 0009

# Seeded by migrations 0009 and 0020. Do not widen those; add a migration for a new grant.
DEFAULT_GRANTS: dict[str, tuple[str, ...]] = {
    "manager": (
        "orders.view",
        "orders.cancel",
        "orders.manage",
        "orders.check",
        "orders.deliver",
        "approvals.view",
        "approvals.decide",
        "quotations.view",
        "materials.view",
        "materials.count",
        "schedule.view",
        "schedule.apply",
        "machines.report",
        "floor.view",
        "agent_map.view",
        "history.view",
        "dashboards.view",
        "simulator.use",
        "prices.view",
        "email.view",
        "email.draft",
        "email.send",
        "assistant.use",
        "assistant.actions",
    ),
    "sales": (
        "orders.view",
        "orders.review",
        "orders.cancel",
        "orders.deliver",
        "quotations.view",
        "quotations.manage",
        "floor.view",
        "prices.view",
        "email.view",
        "email.draft",
        "email.send",
        "assistant.use",
    ),
    "planner": (
        "orders.view",
        "orders.check",
        "materials.view",
        "schedule.view",
        "machines.report",
        "master_data.manage",
        "floor.view",
        "agent_map.view",
        "dashboards.view",
        "simulator.use",
        "prices.view",
        "assistant.use",
    ),
    "store": ("materials.view", "materials.manage", "materials.count", "floor.view", "assistant.use"),
}


async def capabilities_for(session: AsyncSession, user: User) -> frozenset[str]:
    if user.role == "admin":
        return frozenset(CAPABILITIES)
    rows = await session.scalars(
        select(DepartmentPermission.capability).where(DepartmentPermission.role == user.role)
    )
    return frozenset(row for row in rows if row in CAPABILITIES and row not in ADMIN_ONLY)


def _known(capabilities) -> None:
    unknown = set(capabilities) - set(CAPABILITIES)
    if unknown:
        raise ValueError(f"Unknown capability {sorted(unknown)}")


def has(user: User | None, *capabilities: str) -> bool:
    """True when the user has ANY of the capabilities. Needs a user from `current_user` (or
    `load_capabilities`), which attaches the grants read at the start of the request."""
    _known(capabilities)
    if user is None or not user.is_active:
        return False
    if user.role == "admin":
        return True
    granted = user.__dict__.get("capabilities")
    if granted is None:
        raise RuntimeError("Capabilities not loaded for this user; use load_capabilities() first")
    return bool(granted & set(capabilities))


async def load_capabilities(session: AsyncSession, user: User) -> User:
    user.capabilities = await capabilities_for(session, user)
    return user


async def can(session: AsyncSession, user: User | None, *capabilities: str) -> bool:
    """Like `has`, for users that did not come through `current_user` (agents, websockets)."""
    if user is not None and "capabilities" not in user.__dict__:
        await load_capabilities(session, user)
    return has(user, *capabilities)


def require(*capabilities: str):
    """Dependency: the user must have at least one of the capabilities. Admin always passes."""
    _known(capabilities)

    async def check(user: User = Depends(current_user)) -> User:
        if not has(user, *capabilities):
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Your department cannot do this")
        return user

    return check


def require_all(*capabilities: str):
    """Dependency: the user must have EVERY capability (e.g. a section plus prices.view)."""
    _known(capabilities)

    async def check(user: User = Depends(current_user)) -> User:
        if not all(has(user, capability) for capability in capabilities):
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Your department cannot do this")
        return user

    return check


async def users_with(session: AsyncSession, capability: str, *, include_admins: bool = True) -> list[User]:
    """Active users who have the capability. Notification fan-out passes include_admins=False so
    admins are not sent every department's work; admins can still see and act on all of it."""
    _known((capability,))
    roles = select(DepartmentPermission.role).where(DepartmentPermission.capability == capability)
    granted = User.role.in_(roles) if capability not in ADMIN_ONLY else sa_false()
    if include_admins:
        granted = granted | (User.role == "admin")
    return list(await session.scalars(select(User).where(User.is_active, granted).order_by(User.name)))


async def alert_users(session: AsyncSession, capability: str) -> list[User]:
    """Who gets a department's alerts: its users, plus admins who keep "All department alerts" on (default)."""
    department = await users_with(session, capability, include_admins=False)
    admins = await session.scalars(select(User).where(User.is_active, User.role == "admin").order_by(User.name))
    opted_in = [admin for admin in admins if (admin.preferences or {}).get("all_alerts", True)]
    return department + [admin for admin in opted_in if admin not in department]
