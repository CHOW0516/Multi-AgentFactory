"""Read-only Modbus source. Fixed signal layout; the mapping selects machine IDs, never addresses."""

import json
from dataclasses import dataclass
from pathlib import Path
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from pymodbus.exceptions import ModbusException

CHANNEL_COUNT = 8
REGISTERS_PER_CHANNEL = 8


class PlcSettings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="PLC_", extra="ignore")

    host: str = "openplc"
    port: int = Field(default=502, ge=1, le=65535)
    unit_id: int = Field(default=1, ge=1, le=247)
    mapping_file: Path = Path("/plc/machines.json")
    poll_seconds: float = Field(default=1, gt=0, le=60)
    timeout_seconds: float = Field(default=2, gt=0, le=30)
    heartbeat_seconds: float = Field(default=5, gt=0, le=300)
    refresh_seconds: float = Field(default=60, ge=60, le=3600)
    reconnect_seconds: float = Field(default=2, gt=0, le=60)
    max_count_step: int = Field(default=100, ge=1, le=2147483647)

    @model_validator(mode="after")
    def heartbeat_exceeds_poll(self):
        if self.heartbeat_seconds <= self.poll_seconds:
            raise ValueError("PLC_HEARTBEAT_SECONDS must exceed PLC_POLL_SECONDS")
        return self


class MachineMapping(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    machine_id: UUID
    channel: int = Field(ge=0, lt=CHANNEL_COUNT)


def load_mapping(path: Path) -> list[MachineMapping]:
    items = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(items, list) or not 1 <= len(items) <= CHANNEL_COUNT:
        raise ValueError(f"PLC mapping must contain one to {CHANNEL_COUNT} machines")
    rows = [MachineMapping.model_validate_json(json.dumps(item)) for item in items]
    if len({row.machine_id for row in rows}) != len(rows) or len({row.channel for row in rows}) != len(rows):
        raise ValueError("PLC machines and channels must be unique")
    return rows


@dataclass(frozen=True)
class Reading:
    run: bool
    fault: bool
    heartbeat: int
    counter: int

    def __post_init__(self):
        if type(self.run) is not bool or type(self.fault) is not bool:
            raise ValueError("PLC run/fault must be booleans")
        if type(self.heartbeat) is not int or not 0 <= self.heartbeat <= 65535:
            raise ValueError("PLC heartbeat must be UINT16")
        if type(self.counter) is not int or not 0 <= self.counter < 2**32:
            raise ValueError("PLC counter must be UDINT")

    @property
    def status(self):
        return "down" if self.fault else "running" if self.run else "idle"


def decode(registers, channel: int) -> Reading:
    if (
        not isinstance(registers, (list, tuple))
        or len(registers) != REGISTERS_PER_CHANNEL
        or any(type(value) is not int or not 0 <= value <= 65535 for value in registers)
    ):
        raise ValueError("Invalid PLC register block")
    run, fault, heartbeat, signature, high, low, reserved, identity = registers
    if run not in (0, 1) or fault not in (0, 1) or signature != 19782 or reserved != 0 or identity != channel:
        raise ValueError("PLC signal layout or value mismatch")
    return Reading(bool(run), bool(fault), heartbeat, (high << 16) | low)


class ReadError(ValueError):
    pass


class ModbusReader:
    def __init__(self, client, unit_id: int):
        self.client, self.unit_id = client, unit_id

    async def block(self, channel):
        if type(channel) is not int or not 0 <= channel < CHANNEL_COUNT:
            raise ReadError("Unknown PLC channel")
        # The only I/O operation in the adapter: FC3, fixed address and fixed width.
        response = await self.client.read_holding_registers(
            channel * REGISTERS_PER_CHANNEL, count=REGISTERS_PER_CHANNEL, device_id=self.unit_id
        )
        if response.isError():
            raise ModbusException("PLC read returned a Modbus exception")
        registers = response.registers
        decode(registers, channel)
        return registers

    async def read(self, channel):
        for _ in range(2):
            first, second = await self.block(channel), await self.block(channel)
            if first == second:
                return decode(second, channel)
        raise ReadError("PLC register block inconsistent after one retry")
