"""Expand/rollback compatibility: old machine rows survive both schema transitions."""
from sqlalchemy import text

from ..conftest import run_alembic
from .test_pipeline import machine


async def test_migration_roundtrip_preserves_existing_machine(db_session):
    item = await machine(db_session, source='simulator')
    identity = item.id
    run_alembic('downgrade', '0008')
    try:
        result = await db_session.execute(text('SELECT code,status FROM machines WHERE id=:id'), {'id': identity})
        assert result.one() == ('PLC-TEST', 'idle')
        columns = set(await db_session.scalars(text("SELECT column_name FROM information_schema.columns WHERE table_name='machines'")))
        assert 'data_source' not in columns
        assert await db_session.scalar(text("SELECT to_regclass('machine_telemetry_health')")) is None
        assert await db_session.scalar(text("SELECT to_regclass('plc_job_counters')")) is None
    finally:
        await db_session.commit()
        run_alembic('upgrade', 'head')
    await db_session.refresh(item)
    assert (item.code, item.status, item.data_source) == ('PLC-TEST', 'idle', 'simulator')
