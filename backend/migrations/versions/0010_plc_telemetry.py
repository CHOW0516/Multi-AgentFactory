"""Opt-in machine sources, telemetry health and conservative per-job PLC counters."""

import sqlalchemy as sa
from alembic import op

revision = "0010"
down_revision = "0008"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("machines", sa.Column("data_source", sa.String(12), nullable=False, server_default="simulator"))
    op.create_check_constraint(op.f("ck_machines_data_source"), "machines", "data_source IN ('simulator', 'plc', 'manual')")
    op.create_table(
        "machine_telemetry_health",
        sa.Column("machine_id", sa.Uuid(), sa.ForeignKey("machines.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("source", sa.String(12), nullable=False),
        sa.Column("connected", sa.Boolean(), nullable=False),
        sa.Column("last_ok_at", sa.DateTime(timezone=True)),
        sa.Column("last_error", sa.Text()),
        sa.Column("heartbeat_value", sa.Integer()),
        sa.Column("heartbeat_changed_at", sa.DateTime(timezone=True)),
        sa.Column("consecutive_failures", sa.Integer(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_table(
        "plc_job_counters",
        sa.Column("slot_id", sa.Uuid(), sa.ForeignKey("schedule_slots.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("machine_id", sa.Uuid(), sa.ForeignKey("machines.id", ondelete="CASCADE"), nullable=False),
        sa.Column("last_raw", sa.BigInteger(), nullable=False),
        sa.Column("accumulated", sa.Integer(), nullable=False),
        sa.Column("anomalies", sa.Integer(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.CheckConstraint("last_raw BETWEEN 0 AND 4294967295", name=op.f("ck_plc_job_counters_raw_range")),
        sa.CheckConstraint("accumulated >= 0 AND anomalies >= 0", name=op.f("ck_plc_job_counters_nonnegative")),
    )
    op.create_index("ix_plc_job_counters_machine_id", "plc_job_counters", ["machine_id"])


def downgrade():
    op.drop_table("plc_job_counters")
    op.drop_table("machine_telemetry_health")
    op.drop_constraint(op.f("ck_machines_data_source"), "machines", type_="check")
    op.drop_column("machines", "data_source")
