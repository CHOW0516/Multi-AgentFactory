"""Saved agent conversations and per-account inbox positions."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0008"
down_revision = "0007"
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
        "chat_threads",
        *identity_columns(),
        sa.Column("owner_id", sa.Uuid(), sa.ForeignKey("users.id")),
        sa.Column("owner_role", sa.String(24)),
        sa.Column("private_key", sa.String(40)),
        sa.Column("customer_id", sa.Uuid(), sa.ForeignKey("customers.id")),
        sa.Column("po_key", sa.String(160)),
        sa.Column("title", sa.String(120)),
        sa.Column("last_position", sa.Integer(), nullable=False),
        sa.UniqueConstraint("customer_id", "po_key"),
        sa.UniqueConstraint("owner_id", "owner_role", "private_key"),
        sa.CheckConstraint(
            "(owner_id IS NULL AND customer_id IS NOT NULL AND po_key IS NOT NULL) OR "
            "(owner_id IS NOT NULL AND owner_role IS NOT NULL AND customer_id IS NULL AND po_key IS NULL)",
            name=op.f("ck_chat_threads_scope"),
        ),
    )
    op.create_index("ix_chat_threads_owner_id", "chat_threads", ["owner_id"])
    op.create_table(
        "chat_entries",
        *identity_columns(),
        sa.Column("thread_id", sa.Uuid(), sa.ForeignKey("chat_threads.id", ondelete="CASCADE"), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("reply_position", sa.Integer()),
        sa.Column("kind", sa.String(24), nullable=False),
        sa.Column("status", sa.String(12), nullable=False),
        sa.Column("event_key", sa.String(40)),
        sa.Column("author_id", sa.Uuid(), sa.ForeignKey("users.id")),
        sa.Column("request_id", sa.Uuid()),
        sa.Column("order_id", sa.Uuid(), sa.ForeignKey("orders.id")),
        sa.Column("content", sa.Text()),
        sa.Column("answer", sa.Text()),
        sa.Column("details", JSONB()),
        sa.Column("proposal_id", sa.Uuid(), sa.ForeignKey("action_proposals.id")),
        sa.Column("finished_at", sa.DateTime(timezone=True)),
        sa.UniqueConstraint("thread_id", "position", name="uq_chat_entries_thread_position"),
        sa.UniqueConstraint("thread_id", "event_key", name="uq_chat_entries_thread_event"),
        sa.UniqueConstraint("author_id", "request_id"),
        sa.CheckConstraint("status IN ('queued', 'complete', 'failed')", name=op.f("ck_chat_entries_status")),
    )
    op.create_index("ix_chat_entries_status", "chat_entries", ["status"])
    op.create_table(
        "chat_read_states",
        *identity_columns(),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("thread_id", sa.Uuid(), sa.ForeignKey("chat_threads.id", ondelete="CASCADE"), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.UniqueConstraint("user_id", "thread_id"),
    )


def downgrade():
    op.drop_table("chat_read_states")
    op.drop_table("chat_entries")
    op.drop_table("chat_threads")
