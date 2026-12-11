"""Read-only Modbus source. Fixed signal layout; the mapping selects machine IDs, never addresses."""

import json
import math
import re
from dataclasses import dataclass
from pathlib import Path
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from pymodbus.exceptions import ModbusException

CHANNEL_COUNT = 8
REGISTERS_PER_CHANNEL = 8
SIGNATURE_V1 = 19782
SIGNATURE_V2 = 19784
MAX_FAULT_CODE = 99

# Structured PLC fault code -> (human-readable label, default repair estimate in hours).
FAULT_CATALOG: dict[int, tuple[str, float]] = {
    1: ("E-Stop triggered", 0.5),
    2: ("Motor overload", 2.0),
    3: ("Tool or workpiece jam", 1.0),
    4: ("Safety guard open", 0.5),
    5: ("Spindle or hydraulic overtemperature", 3.0),
    6: ("Servo or drive fault", 2.5),
}
_FAULT_NOTE_RE = re.compile(r"^PLC fault #(\d+):")


def fault_label(code: int | None) -> str | None:
    if not code or code <= 0:
        return None
    entry = FAULT_CATALOG.get(code)
    return entry[0] if entry else f"Alarm code {code}"


def fault_reason(code: int | None) -> str | None:
    label = fault_label(code)
    return f"PLC fault #{code}: {label}" if label else None


def fault_repair_hours(code: int | None) -> float | None:
    if not code or code <= 0:
        return None
    entry = FAULT_CATALOG.get(code)
    return entry[1] if entry else None


def fault_code_from_note(note: str | None) -> int | None:
    if not note:
        return None
    match = _FAULT_NOTE_RE.match(note.strip())
    return int(match.group(1)) if match else None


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
    power_refresh_seconds: float = Field(default=60, ge=5, le=900)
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
    fault_code: int = 0
    power_kw: float | None = None
    protocol_version: int = 1

    def __post_init__(self):
        if type(self.run) is not bool or type(self.fault) is not bool:
            raise ValueError("PLC run/fault must be booleans")
        if type(self.heartbeat) is not int or not 0 <= self.heartbeat <= 65535:
            raise ValueError("PLC heartbeat must be UINT16")
        if type(self.counter) is not int or not 0 <= self.counter < 2**32:
            raise ValueError("PLC counter must be UDINT")
        if type(self.fault_code) is not int or not 0 <= self.fault_code <= MAX_FAULT_CODE:
            raise ValueError("PLC fault_code must be an integer between 0 and 99")
        if not self.fault and self.fault_code != 0:
            raise ValueError("PLC fault_code must be 0 when fault is False")
        if self.power_kw is not None and (
            isinstance(self.power_kw, bool)
            or not isinstance(self.power_kw, (int, float))
            or not math.isfinite(self.power_kw)
            or self.power_kw < 0
        ):
            raise ValueError("PLC power_kw must be a non-negative finite number")
        if self.protocol_version not in (1, 2):
            raise ValueError("PLC protocol_version must be 1 or 2")

    @property
    def status(self):
        return "down" if self.fault else "running" if self.run else "idle"

    @property
    def fault_reason(self) -> str | None:
        return fault_reason(self.fault_code) if self.fault_code > 0 else None


def decode(registers, channel: int) -> Reading:
    if (
        not isinstance(registers, (list, tuple))
        or len(registers) != REGISTERS_PER_CHANNEL
        or any(type(value) is not int or not 0 <= value <= 65535 for value in registers)
    ):
        raise ValueError("Invalid PLC register block")
    run, fault, heartbeat, signature, high, low, extra, identity = registers
    if run not in (0, 1) or identity != channel:
        raise ValueError("PLC signal layout or value mismatch")
    counter = (high << 16) | low
    if signature == SIGNATURE_V1:
        if fault not in (0, 1) or extra != 0:
            raise ValueError("PLC signal layout or value mismatch")
        return Reading(bool(run), bool(fault), heartbeat, counter, fault_code=fault, power_kw=None, protocol_version=1)
    if signature == SIGNATURE_V2:
        if fault > MAX_FAULT_CODE:
            raise ValueError("PLC signal layout or value mismatch")
        return Reading(
            bool(run),
            fault > 0,
            heartbeat,
            counter,
            fault_code=fault,
            power_kw=round(extra / 100, 2),
            protocol_version=2,
        )
    raise ValueError("PLC signal layout or value mismatch")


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
