import logging
from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.api import ws
from app.messaging import InMemoryBroker


@pytest.mark.parametrize("transport", ["memory", "rabbit"])
async def test_live_queue_bounds_drops_and_rate_limits_warning(transport, monkeypatch, caplog):
    if transport == "memory":
        broker = InMemoryBroker()
    else:
        queue = SimpleNamespace(bind=AsyncMock(), consume=AsyncMock())
        channel = SimpleNamespace(declare_queue=AsyncMock(return_value=queue))

        @asynccontextmanager
        async def channel_scope():
            yield channel

        broker = SimpleNamespace(connect=AsyncMock(), connection=SimpleNamespace(channel=channel_scope))
    monkeypatch.setattr(ws, "get_broker", lambda: broker)
    with caplog.at_level(logging.WARNING, logger=ws.__name__):
        async with ws.subscribe() as frames:
            deliver = broker.consumers[0][2] if transport == "memory" else queue.consume.call_args.args[0]
            for index in range(600):
                await deliver(SimpleNamespace(routing_key="event.agent_message", body=str(index).encode()))
            assert frames.maxsize == 256
            assert frames.qsize() == 256
            assert [int(frames.get_nowait()[1]) for _ in range(256)] == list(range(344, 600))
            warnings = [record for record in caplog.records if record.name == ws.__name__]
            assert len(warnings) == 2
            assert "1 frames dropped" in warnings[0].message
            assert "256 frames dropped" in warnings[1].message
            assert all("p3.live." in record.message for record in warnings)
            await deliver(SimpleNamespace(routing_key="event.agent_message", body=b"600"))
            assert frames.get_nowait() == ("event.agent_message", b"600")
            assert len([record for record in caplog.records if record.name == ws.__name__]) == 2
    if transport == "memory":
        assert broker.consumers == []
    else:
        assert queue.bind.await_count == len(ws.EVENT_TYPES)
        queue.consume.assert_awaited_once()


async def test_live_queue_cleans_up_consumer_on_error(monkeypatch):
    broker = InMemoryBroker()
    monkeypatch.setattr(ws, "get_broker", lambda: broker)
    with pytest.raises(RuntimeError, match="connection lost"):
        async with ws.subscribe():
            raise RuntimeError("connection lost")
    assert broker.consumers == []
