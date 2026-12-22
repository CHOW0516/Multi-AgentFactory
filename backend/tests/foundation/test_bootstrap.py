import pytest
from sqlalchemy import select

from app.bootstrap import initialize
from app.core.config import get_settings
from app.models import Machine, Order, User


@pytest.mark.parametrize("mode,enable_demo", [("production", True), ("production", False), ("demo", False)])
async def test_initialization_is_admin_only_and_idempotent(db_session, monkeypatch, mode, enable_demo):
    settings = get_settings()
    monkeypatch.setattr(settings, "app_mode", mode)
    monkeypatch.setattr(settings, "seed_demo_on_start", enable_demo)
    await initialize()
    await initialize()
    assert list(await db_session.scalars(select(User.role))) == ["admin"]
    assert await db_session.scalar(select(Order.id)) is None
    assert await db_session.scalar(select(Machine.id)) is None


async def test_explicit_demo_seeds_sample_orders(db_session, monkeypatch, tmp_path):
    settings = get_settings()
    monkeypatch.setattr(settings, "document_storage_path", str(tmp_path / "documents"))
    monkeypatch.setattr(settings, "app_mode", "demo")
    monkeypatch.setattr(settings, "seed_demo_on_start", True)
    await initialize()
    await initialize()
    assert await db_session.scalar(select(Order.id)) is not None
    assert await db_session.scalar(select(Machine.id)) is not None
