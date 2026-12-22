import pytest

from tests.conftest import disposable_database


def test_requires_explicit_test_database_name():
    base = "postgresql+asyncpg://factory@localhost/"
    for name in ("factory", "postgres", "contest", "factory_test?database=factory", "x" * 64 + "_test"):
        with pytest.raises(RuntimeError):
            disposable_database(base + name)
    for name in ("factory_test", "factory_test_plc", "factory_floor_test"):
        assert disposable_database(base + name)[1] == name
