"""Expand only: assistant usage detail on llm_calls and a durable per-thread summary. Old code ignores both."""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0012"
down_revision = "0011"
branch_labels = None
depends_on = None

LLM_COLUMNS = ("cached_tokens_in", "reasoning_tokens_out", "estimated_tokens_in", "latency_ms")


def upgrade():
    for name in LLM_COLUMNS:
        op.add_column("llm_calls", sa.Column(name, sa.Integer()))
    op.add_column("llm_calls", sa.Column("usage_reported", sa.Boolean(), nullable=False, server_default=sa.true()))
    op.add_column("llm_calls", sa.Column("chat_entry_id", sa.Uuid()))
    op.create_index(op.f("ix_llm_calls_chat_entry_id"), "llm_calls", ["chat_entry_id"])
    op.add_column("chat_threads", sa.Column("summary", JSONB()))
    op.add_column("chat_threads", sa.Column("summary_version", sa.Integer(), nullable=False, server_default="0"))


def downgrade():
    op.drop_column("chat_threads", "summary_version")
    op.drop_column("chat_threads", "summary")
    op.drop_index(op.f("ix_llm_calls_chat_entry_id"), table_name="llm_calls")
    for name in ("chat_entry_id", "usage_reported", *LLM_COLUMNS):
        op.drop_column("llm_calls", name)
