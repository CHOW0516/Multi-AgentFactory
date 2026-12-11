"""Adaptive PLC performance profiles, factory memories, proposal bundles, W10 chat leases, and multi-round huddles."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0013"
down_revision = "0012"
branch_labels = None
depends_on = None


def identity_columns():
    return (
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )


def upgrade():
    op.create_table(
        "machine_performance_profiles",
        *identity_columns(),
        sa.Column("machine_id", sa.Uuid(), sa.ForeignKey("machines.id", ondelete="CASCADE"), nullable=False),
        sa.Column("part_id", sa.Uuid(), sa.ForeignKey("parts.id", ondelete="CASCADE")),
        sa.Column("speed_ratio", sa.Numeric(6, 4), nullable=False, server_default="1.0000"),
        sa.Column("setup_overrun_minutes", sa.Numeric(8, 2), nullable=False, server_default="0.00"),
        sa.Column("setup_p80_minutes", sa.Numeric(8, 2), nullable=False, server_default="0.00"),
        sa.Column("micro_stop_rate", sa.Numeric(6, 4), nullable=False, server_default="0.0000"),
        sa.Column("sample_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("observed_running_seconds", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("last_observed_at", sa.DateTime(timezone=True)),
    )
    op.create_index("ix_machine_perf_machine_id", "machine_performance_profiles", ["machine_id"])
    op.create_index(
        "uq_machine_perf_machine_default",
        "machine_performance_profiles",
        ["machine_id"],
        unique=True,
        postgresql_where=sa.text("part_id IS NULL"),
    )
    op.create_index(
        "uq_machine_perf_machine_part",
        "machine_performance_profiles",
        ["machine_id", "part_id"],
        unique=True,
        postgresql_where=sa.text("part_id IS NOT NULL"),
    )

    op.create_table(
        "factory_memories",
        *identity_columns(),
        sa.Column("scope_type", sa.String(24), nullable=False),
        sa.Column("scope_key", sa.String(80), nullable=False),
        sa.Column("summary", sa.Text(), nullable=False),
        sa.Column("source_type", sa.String(32), nullable=False),
        sa.Column("source_id", sa.Uuid()),
        sa.Column("confidence", sa.Numeric(4, 3), nullable=False, server_default="0.800"),
        sa.Column("created_by", sa.Uuid(), sa.ForeignKey("users.id", ondelete="SET NULL")),
        sa.Column("active", sa.Boolean(), nullable=False, server_default=sa.true()),
    )
    op.create_index("ix_factory_memories_scope", "factory_memories", ["scope_type", "scope_key"])
    op.create_index("ix_factory_memories_active", "factory_memories", ["active"])

    op.add_column("action_proposals", sa.Column("bundle_id", sa.Uuid()))
    op.create_index("ix_action_proposals_bundle_id", "action_proposals", ["bundle_id"])
    op.add_column(
        "action_proposals",
        sa.Column("source", sa.String(24), nullable=False, server_default="chat"),
    )

    op.add_column("chat_entries", sa.Column("claimed_at", sa.DateTime(timezone=True)))
    op.add_column("chat_entries", sa.Column("claim_owner", sa.String(64)))
    op.drop_constraint(op.f("ck_chat_entries_status"), "chat_entries", type_="check")
    op.create_check_constraint(
        op.f("ck_chat_entries_status"),
        "chat_entries",
        "status IN ('queued', 'running', 'complete', 'failed')",
    )

    op.add_column("huddles", sa.Column("rounds", JSONB()))


def downgrade():
    op.drop_column("huddles", "rounds")

    op.execute("UPDATE chat_entries SET status = 'queued' WHERE status = 'running'")
    op.drop_constraint(op.f("ck_chat_entries_status"), "chat_entries", type_="check")
    op.create_check_constraint(
        op.f("ck_chat_entries_status"),
        "chat_entries",
        "status IN ('queued', 'complete', 'failed')",
    )
    op.drop_column("chat_entries", "claim_owner")
    op.drop_column("chat_entries", "claimed_at")

    op.drop_column("action_proposals", "source")
    op.drop_index("ix_action_proposals_bundle_id", table_name="action_proposals")
    op.drop_column("action_proposals", "bundle_id")

    op.drop_index("ix_factory_memories_active", table_name="factory_memories")
    op.drop_index("ix_factory_memories_scope", table_name="factory_memories")
    op.drop_table("factory_memories")

    op.drop_index("uq_machine_perf_machine_part", table_name="machine_performance_profiles")
    op.drop_index("uq_machine_perf_machine_default", table_name="machine_performance_profiles")
    op.drop_index("ix_machine_perf_machine_id", table_name="machine_performance_profiles")
    op.drop_table("machine_performance_profiles")
