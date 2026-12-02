import pytest
from sqlalchemy import select

from app.agents.plc.demo_setup import DEMO_CODES, configure
from app.agents.plc.modbus import load_mapping
from app.core.config import get_settings
from app.models import Machine


async def test_demo_setup_maps_and_restores_only_the_eight_demo_machines(db_session, tmp_path):
    machines = [
        Machine(code=code, name=code, machine_type="cnc_lathe", data_source="manual" if channel == 0 else "simulator")
        for channel, code in enumerate(DEMO_CODES)
    ]
    other = Machine(code="OTHER", name="Other", machine_type="cnc_lathe", data_source="manual")
    db_session.add_all([*machines, other])
    await db_session.commit()

    await configure("prepare", tmp_path)
    mapping = load_mapping(tmp_path / "machines.json")
    assert [row.machine_id for row in mapping] == [machine.id for machine in machines]
    assert [row.channel for row in mapping] == list(range(8))
    original = (tmp_path / "sources.json").read_bytes()

    await configure("enable", tmp_path)
    await configure("prepare", tmp_path)
    await configure("enable", tmp_path)
    assert (tmp_path / "sources.json").read_bytes() == original
    sources = dict((await db_session.execute(select(Machine.code, Machine.data_source))).all())
    assert sources == {code: "plc" for code in DEMO_CODES} | {"OTHER": "manual"}

    await configure("restore", tmp_path)
    sources = dict((await db_session.execute(select(Machine.code, Machine.data_source))).all())
    assert sources == dict.fromkeys(DEMO_CODES, "simulator") | {"LATHE-01": "manual", "OTHER": "manual"}


async def test_plc_demo_setup_rejects_a_non_demo_app(monkeypatch, tmp_path):
    monkeypatch.setattr(get_settings(), "app_mode", "production")
    with pytest.raises(ValueError, match="APP_MODE=demo"):
        await configure("prepare", tmp_path)
