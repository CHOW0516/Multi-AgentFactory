import asyncio
import inspect
import logging
from datetime import UTC, datetime

from pymodbus.client import AsyncModbusTcpClient
from pymodbus.exceptions import ModbusException

from app.core.logging import setup_logging
from app.messaging import get_broker
from app.orchestrator.outbox import drain_events, emit
from app.schemas.envelope import Envelope

from . import Adapter
from .modbus import ModbusReader, PlcSettings, load_mapping

logger = logging.getLogger(__name__)


async def main():
    setup_logging()
    if "message_id" not in inspect.signature(emit).parameters:
        raise RuntimeError("PLC requires the shared outbox message_id integration; see plc/SIGNALS.md")
    Envelope(type="event", from_agent="plc", action="event.machine.raw")
    config = PlcSettings()
    mappings = load_mapping(config.mapping_file)
    client = AsyncModbusTcpClient(config.host, port=config.port, timeout=config.timeout_seconds,
                                  retries=0, reconnect_delay=0)
    reader, adapter = ModbusReader(client, config.unit_id), Adapter(config)

    async def poll():
        while True:
            failed = False
            for mapping in mappings:
                started = datetime.now(UTC)
                try:
                    if not client.connected and not await client.connect():
                        raise ConnectionError("PLC connection unavailable")
                    reading = await reader.read(mapping.channel)
                except (OSError, TimeoutError, ModbusException, ValueError) as error:
                    failed = True
                    client.close()
                    await adapter.persist(mapping.machine_id, None, error=type(error).__name__, poll_started_at=started)
                else:
                    await adapter.persist(mapping.machine_id, reading, poll_started_at=started)
            await asyncio.sleep(config.reconnect_seconds if failed else config.poll_seconds)

    async def publish():
        while True:
            try:
                await drain_events()
            except Exception:
                logger.exception("PLC outbox drain failed; intents retained for retry")
            await asyncio.sleep(1)

    try:
        await asyncio.gather(poll(), publish())
    finally:
        client.close()
        await get_broker().close()


if __name__ == "__main__":
    asyncio.run(main())
