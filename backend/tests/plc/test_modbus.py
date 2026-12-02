import json
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import uuid4

import pytest
from pymodbus.client import AsyncModbusTcpClient
from pymodbus.exceptions import ModbusException

from app.agents.plc import advance_counter, telemetry
from app.agents.plc.modbus import ModbusReader, PlcSettings, ReadError, Reading, decode, load_mapping

from .fake_modbus import serving


@pytest.mark.parametrize('run,fault,status', [(False, False, 'idle'), (True, False, 'running'), (False, True, 'down'), (True, True, 'down')])
def test_status_priority(run, fault, status):
    assert Reading(run, fault, 65535, 2**32 - 1).status == status


@pytest.mark.parametrize('previous,raw,delta', [(100, 103, 3), (103, 103, 0), (100, 2, 2), (1000, 500, 0), (2**32 - 3, 2, 5), (2**32 - 100, 1, 1)])
def test_counter_update_reset_rollover(previous, raw, delta):
    row = SimpleNamespace(last_raw=previous, accumulated=7, anomalies=0)
    changed, warning = advance_counter(row, raw, 100)
    assert (row.accumulated, row.last_raw, changed, warning) == (7 + delta, raw, delta > 0, False)


def test_implausible_requires_three_consecutive_then_rebaselines():
    row = SimpleNamespace(last_raw=10, accumulated=7, anomalies=0)
    for index in range(3):
        assert advance_counter(row, 10000, 100) == (False, index == 2)
        assert row.accumulated == 7
        assert row.last_raw == (10000 if index == 2 else 10)
    assert advance_counter(row, 10001, 100) == (True, False)
    assert row.accumulated == 8


def test_valid_step_clears_anomaly_streak():
    row = SimpleNamespace(last_raw=10, accumulated=0, anomalies=2)
    assert advance_counter(row, 11, 100) == (True, False)
    assert row.anomalies == 0


@pytest.mark.parametrize('raw', [-1, 2**32, 1.1, True, '5'])
def test_invalid_counters(raw):
    with pytest.raises(ValueError):
        advance_counter(SimpleNamespace(last_raw=0, accumulated=0, anomalies=0), raw, 100)


@pytest.mark.parametrize('block', [None, 'bad', [1, 0, 1, 19782, 0, 1, 0], [2, 0, 1, 19782, 0, 1, 0, 0], [1, 2, 1, 19782, 0, 1, 0, 0], [1, 0, 65536, 19782, 0, 1, 0, 0], [1, 0, 1, 19783, 0, 1, 0, 0], [1, 0, 1, 19782, 0, 1, 0, 1], [1, 0, 1, 19782, 0, 1, 1, 0], [True, 0, 1, 19782, 0, 1, 0, 0]])
def test_invalid_values_or_wrong_address_layout(block):
    with pytest.raises(ValueError):
        decode(block, 0)


def test_unsigned_high_word_first():
    assert decode([1, 0, 65535, 19782, 65535, 65534, 0, 0], 0).counter == 4294967294


def test_mapping_rejects_addresses_duplicates_and_unknown_channel(tmp_path):
    path = tmp_path / 'mapping.json'
    row = {'machine_id': '6cefeea1-4513-5b96-8751-504c070c4960', 'channel': 0}
    second = {'machine_id': str(uuid4()), 'channel': 0}
    for rows in [[{**row, 'address': 6}], [row, row], [row, second], [{**row, 'channel': 8}], []]:
        path.write_text(json.dumps(rows))
        with pytest.raises(ValueError):
            load_mapping(path)
    path.write_text(json.dumps([row]))
    assert load_mapping(path)[0].channel == 0
    path.write_text(json.dumps([{'machine_id': str(uuid4()), 'channel': channel} for channel in range(8)]))
    assert [row.channel for row in load_mapping(path)] == list(range(8))


def test_config_bounds():
    for values in [dict(unit_id=0), dict(refresh_seconds=59), dict(max_count_step=0), dict(heartbeat_seconds=1)]:
        with pytest.raises(ValueError):
            PlcSettings(**values)


async def test_wire_reads_only_wrong_unit_and_connection_loss():
    async with serving() as (fake, port):
        client = AsyncModbusTcpClient('127.0.0.1', port=port, timeout=0.15, retries=0, reconnect_delay=0)
        try:
            await client.connect()
            for channel in range(8):
                assert (await ModbusReader(client, 1).read(channel)).counter == 100 * (channel + 1)
            with pytest.raises(ModbusException):
                await ModbusReader(client, 2).read(0)
            with pytest.raises(ReadError):
                await ModbusReader(client, 1).read(8)
            await fake.disconnect()
            with pytest.raises((ModbusException, ConnectionError)):
                await ModbusReader(client, 1).read(0)
            await client.connect()
            assert (await ModbusReader(client, 1).read(0)).counter == 100
            assert fake.codes and set(fake.codes) == {3}
            assert all(address in range(0, 64, 8) and width == 8 for _, address, width, _ in fake.requests)
        finally:
            client.close()


async def test_inconsistent_double_read_retries_once_then_skips():
    async with serving() as (fake, port):
        client = AsyncModbusTcpClient('127.0.0.1', port=port, timeout=0.2, retries=0)
        await client.connect()
        try:
            good = fake.blocks[0]
            changed = good[:5] + [101, 0, 0]
            fake.script = [good, changed, changed, changed]
            assert (await ModbusReader(client, 1).read(0)).counter == 101
            fake.script = [good, changed, good, changed]
            with pytest.raises(ReadError, match='inconsistent'):
                await ModbusReader(client, 1).read(0)
            assert len(fake.codes) == 8 and set(fake.codes) == {3}
        finally:
            client.close()


def test_floor_health_when_adapter_stops_and_heartbeat_wraps():
    now = datetime.now(UTC)
    health = SimpleNamespace(source='plc', connected=True, last_ok_at=now, heartbeat_changed_at=now)
    assert telemetry(health, 'plc', now)['state'] == 'live'
    assert telemetry(health, 'plc', now + timedelta(seconds=6))['state'] == 'stale'
    health.connected = False
    assert telemetry(health, 'plc', now)['state'] == 'disconnected'
    assert telemetry(None, 'plc', now)['state'] == 'none'
    assert telemetry(None, 'manual', now)['state'] == 'none'

async def test_server_restart_closes_socket_and_new_client_reads_reset():
    import asyncio
    async with asyncio.timeout(5):
        from .fake_modbus import RecordingServer
        fake = RecordingServer()
        server = await asyncio.start_server(fake.handle, '127.0.0.1', 0)
        port = server.sockets[0].getsockname()[1]
        client = AsyncModbusTcpClient('127.0.0.1', port=port, timeout=0.2, retries=0, reconnect_delay=0)
        try:
            await client.connect()
            assert (await ModbusReader(client, 1).read(0)).counter == 100
            server.close()
            await fake.disconnect()
            await server.wait_closed()
            client.close()
            restarted = RecordingServer()
            restarted.blocks[0][5] = 0
            server = await asyncio.start_server(restarted.handle, '127.0.0.1', port)
            await client.connect()
            assert (await ModbusReader(client, 1).read(0)).counter == 0
            assert set(fake.codes + restarted.codes) == {3}
            await restarted.disconnect()
        finally:
            client.close()
            server.close()
            await server.wait_closed()
