"""Agent huddles: the agents meet about a problem that hits several orders."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "huddles",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("trigger_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("reason", sa.Text(), nullable=False),
        sa.Column("machine_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("order_ids", postgresql.JSONB(), nullable=False),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("views", postgresql.JSONB(), nullable=False),
        sa.Column("picks", postgresql.JSONB(), nullable=False),
        sa.Column("summary", sa.Text(), nullable=True),
        sa.Column("asked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["machine_id"], ["machines.id"], name="fk_huddles_machine_id_machines", ondelete="SET NULL"
        ),
        sa.PrimaryKeyConstraint("id", name="pk_huddles"),
        sa.UniqueConstraint("trigger_id", name="uq_huddles_trigger_id"),
    )
    op.create_index("ix_huddles_status", "huddles", ["status"])


def downgrade():
    op.drop_index("ix_huddles_status", table_name="huddles")
    op.drop_table("huddles")
