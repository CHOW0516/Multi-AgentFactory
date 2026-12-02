"""Prepare and switch only the eight seeded demo machines to PLC telemetry."""

import argparse
import asyncio
import json
from pathlib import Path
from typing import Literal

from pydantic import TypeAdapter
from pymodbus.client import AsyncModbusTcpClient
from pymodbus.exceptions import ModbusException
from sqlalchemy import select

from app.core.config import settings
from app.core.db import session_scope
from app.models import Machine

from .modbus import MachineMapping, ModbusReader, PlcSettings, load_mapping

DEMO_CODES = (
    "LATHE-01", "LATHE-02", "MILL-01", "MILL-02", "LASER-01", "BRAKE-01", "QC-01", "PACK-01",
)


class SavedMachine(MachineMapping):
    code: str
    previous_source: Literal["simulator", "plc", "manual"]

    def mapping(self) -> MachineMapping:
        return MachineMapping(machine_id=self.machine_id, channel=self.channel)


saved_machines = TypeAdapter(list[SavedMachine])


async def probe() -> None:
    config = PlcSettings()
    client = AsyncModbusTcpClient(config.host, port=config.port, timeout=config.timeout_seconds, retries=0)
    try:
        if not await client.connect():
            raise ConnectionError(f"Cannot reach OpenPLC at {config.host}:{config.port}.")
        reader = ModbusReader(client, config.unit_id)
        initial = {channel: (await reader.read(channel)).heartbeat for channel, _ in enumerate(DEMO_CODES)}
        await asyncio.sleep(1.1)
        for channel, code in enumerate(DEMO_CODES):
            if (await reader.read(channel)).heartbeat == initial[channel]:
                raise ValueError(f"OpenPLC heartbeat did not advance for {code}.")
    finally:
        client.close()


async def configure(action: str, directory: Path) -> None:
    if not settings.is_demo:
        raise ValueError("Demo PLC setup requires APP_MODE=demo.")
    snapshot = directory / "sources.json"
    mapping_path = directory / "machines.json"

    async with session_scope() as session:
        query = select(Machine).where(Machine.code.in_(DEMO_CODES)).order_by(Machine.code)
        machines = {machine.code: machine for machine in await session.scalars(query.with_for_update())}
        missing = [code for code in DEMO_CODES if code not in machines]
        if missing:
            raise ValueError("Missing demo machines: " + ", ".join(missing))

        if action == "prepare" and not snapshot.exists():
            saved = [
                SavedMachine(
                    machine_id=machines[code].id, channel=channel, code=code,
                    previous_source=machines[code].data_source,
                )
                for channel, code in enumerate(DEMO_CODES)
            ]
            directory.mkdir(parents=True, exist_ok=True)
            with snapshot.open("xb") as file:
                file.write(saved_machines.dump_json(saved, indent=2))
        else:
            saved = saved_machines.validate_json(snapshot.read_bytes())

        expected = [(code, channel, machines[code].id) for channel, code in enumerate(DEMO_CODES)]
        if [(row.code, row.channel, row.machine_id) for row in saved] != expected:
            raise ValueError("The saved mapping does not match the eight machines in this demo database.")

        mapping = [row.mapping() for row in saved]
        if action == "prepare":
            mapping_path.write_text(
                json.dumps([row.model_dump(mode="json") for row in mapping], indent=2) + "\n",
                encoding="utf-8",
            )
        elif action == "enable":
            if load_mapping(mapping_path) != mapping:
                raise ValueError("The generated mapping changed. Run prepare again before enabling telemetry.")
            for row in saved:
                machine = machines[row.code]
                if machine.data_source not in (row.previous_source, "plc"):
                    raise ValueError(f"The telemetry source changed since prepare for {row.code}.")
                machine.data_source = "plc"
        elif action == "restore":
            for row in saved:
                machine = machines[row.code]
                if machine.data_source == "plc":
                    machine.data_source = row.previous_source


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("prepare", "probe", "enable", "restore"))
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    async def run():
        if not settings.is_demo:
            raise ValueError("Demo PLC setup requires APP_MODE=demo.")
        if args.action in ("probe", "enable"):
            await probe()
        if args.action != "probe":
            await configure(args.action, args.directory)

    try:
        asyncio.run(run())
    except (OSError, ValueError, ModbusException) as error:
        parser.exit(1, f"{error}\n")
    print(f"PLC demo {args.action} completed for {len(DEMO_CODES)} machines.")


if __name__ == "__main__":
    main()
