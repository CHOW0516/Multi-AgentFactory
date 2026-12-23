"""Machines, working calendar, machine and maintenance events."""

import uuid
from datetime import date, datetime, time
from decimal import Decimal

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    Time,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, TableBase


class Machine(TableBase):
    __tablename__ = "machines"
    __table_args__ = (CheckConstraint("data_source IN ('simulator', 'plc', 'manual')", name="data_source"),)

    code: Mapped[str] = mapped_column(String(30), unique=True)
    name: Mapped[str] = mapped_column(String(120))
    data_source: Mapped[str] = mapped_column(String(12), default="simulator", server_default="simulator")
    machine_type: Mapped[str] = mapped_column(String(40), index=True)
    status: Mapped[str] = mapped_column(
        String(20), default="idle"
    )  # running | idle | setup | down | maintenance
    floor_x: Mapped[int] = mapped_column(Integer, default=0)
    floor_y: Mapped[int] = mapped_column(Integer, default=0)
    original_floor_x: Mapped[int | None] = mapped_column(Integer)
    original_floor_y: Mapped[int | None] = mapped_column(Integer)
    # Power use in kW. Empty = no energy tracking for this machine.
    running_kw: Mapped[Decimal | None] = mapped_column(Numeric(8, 2))
    idle_kw: Mapped[Decimal | None] = mapped_column(Numeric(8, 2))


class MachineTelemetryHealth(Base):
    __tablename__ = "machine_telemetry_health"

    machine_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("machines.id", ondelete="CASCADE"), primary_key=True)
    source: Mapped[str] = mapped_column(String(12))
    connected: Mapped[bool] = mapped_column(Boolean, default=False)
    last_ok_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_error: Mapped[str | None] = mapped_column(Text)
    heartbeat_value: Mapped[int | None] = mapped_column(Integer)
    heartbeat_changed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    consecutive_failures: Mapped[int] = mapped_column(Integer, default=0)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class PlcJobCounter(Base):
    __tablename__ = "plc_job_counters"
    __table_args__ = (
        CheckConstraint("last_raw BETWEEN 0 AND 4294967295", name="raw_range"),
        CheckConstraint("accumulated >= 0 AND anomalies >= 0", name="nonnegative"),
    )

    slot_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("schedule_slots.id", ondelete="CASCADE"), primary_key=True)
    machine_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("machines.id", ondelete="CASCADE"), index=True)
    last_raw: Mapped[int] = mapped_column(BigInteger)
    accumulated: Mapped[int] = mapped_column(Integer, default=0)
    anomalies: Mapped[int] = mapped_column(Integer, default=0)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class FloorLayout(TableBase):
    __tablename__ = "floor_layout"
    __table_args__ = (CheckConstraint("singleton = 1", name="singleton"),)

    singleton: Mapped[int] = mapped_column(Integer, unique=True, default=1)
    revision: Mapped[int] = mapped_column(Integer, default=0)
    origin_x: Mapped[int] = mapped_column(Integer)
    origin_y: Mapped[int] = mapped_column(Integer)
    columns: Mapped[int] = mapped_column(Integer)
    rows: Mapped[int] = mapped_column(Integer)
    decor: Mapped[list[dict]] = mapped_column(JSONB)


class FloorPlacement(TableBase):
    __tablename__ = "floor_placements"
    __table_args__ = (CheckConstraint("rotation IN (0, 90, 180, 270)", name="rotation"),)

    machine_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("machines.id"), unique=True)
    x: Mapped[int] = mapped_column(Integer)
    y: Mapped[int] = mapped_column(Integer)
    rotation: Mapped[int] = mapped_column(Integer, default=0)


class FloorSite(TableBase):
    """What stands around the factory, taken from the map once and kept."""

    __tablename__ = "floor_site"
    __table_args__ = (CheckConstraint("singleton = 1", name="singleton"),)

    singleton: Mapped[int] = mapped_column(Integer, unique=True, default=1)
    version: Mapped[uuid.UUID]
    label: Mapped[str] = mapped_column(String(200))
    latitude: Mapped[float]
    longitude: Mapped[float]
    choice: Mapped[dict] = mapped_column(JSONB)
    shapes: Mapped[dict] = mapped_column(JSONB)


class Shift(TableBase):
    __tablename__ = "shifts"

    name: Mapped[str] = mapped_column(String(60))
    weekday: Mapped[int] = mapped_column(Integer)  # 0 = Monday
    start_time: Mapped[time] = mapped_column(Time)
    end_time: Mapped[time] = mapped_column(Time)


class Holiday(TableBase):
    __tablename__ = "holidays"

    holiday_date: Mapped[date] = mapped_column(Date, unique=True)
    name: Mapped[str] = mapped_column(String(120))


class MachineEvent(TableBase):
    __tablename__ = "machine_events"
    __table_args__ = (
        Index("ix_machine_events_order_machine_time", "order_id", "machine_id", "event_type", "happened_at"),
    )

    machine_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("machines.id"), index=True)
    event_type: Mapped[str] = mapped_column(String(20))  # status | count
    value: Mapped[str] = mapped_column(String(60))
    order_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("orders.id"))
    happened_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)


class MaintenanceEvent(TableBase):
    __tablename__ = "maintenance_events"

    machine_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("machines.id"), index=True)
    maintenance_type: Mapped[str] = mapped_column(String(20))  # breakdown | planned
    start_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    end_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    note: Mapped[str | None] = mapped_column(Text)
    downtime_hours: Mapped[Decimal | None] = mapped_column(Numeric(8, 2))


class MachinePerformanceProfile(TableBase):
    """Learned PLC cycle-speed ratio and human/setup overhead per machine (and optional part)."""

    __tablename__ = "machine_performance_profiles"
    __table_args__ = (
        Index(
            "uq_machine_perf_machine_default",
            "machine_id",
            unique=True,
            postgresql_where=text("part_id IS NULL"),
        ),
        Index(
            "uq_machine_perf_machine_part",
            "machine_id",
            "part_id",
            unique=True,
            postgresql_where=text("part_id IS NOT NULL"),
        ),
    )

    machine_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("machines.id", ondelete="CASCADE"), index=True)
    part_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("parts.id", ondelete="CASCADE"))
    speed_ratio: Mapped[Decimal] = mapped_column(Numeric(6, 4), default=Decimal("1.0000"), server_default="1.0000")
    setup_overrun_minutes: Mapped[Decimal] = mapped_column(
        Numeric(8, 2), default=Decimal("0.00"), server_default="0.00"
    )
    setup_p80_minutes: Mapped[Decimal] = mapped_column(
        Numeric(8, 2), default=Decimal("0.00"), server_default="0.00"
    )
    micro_stop_rate: Mapped[Decimal] = mapped_column(
        Numeric(6, 4), default=Decimal("0.0000"), server_default="0.0000"
    )
    sample_count: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    observed_running_seconds: Mapped[int] = mapped_column(BigInteger, default=0, server_default="0")
    last_observed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
