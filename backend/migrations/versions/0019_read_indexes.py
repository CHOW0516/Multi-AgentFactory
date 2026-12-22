"""Indexes for the reads that slow down as history grows (measured on one year of data, docs/release-review.md)."""

import sqlalchemy as sa
from alembic import op

revision = "0019"
down_revision = "0018"
branch_labels = None
depends_on = None

INDEXES = {
    "ix_audit_log_created_at_id": ("audit_log", [sa.text("created_at DESC"), "id"]),
    "ix_audit_log_action": ("audit_log", ["action"]),
    "ix_agent_messages_from_agent_sent_at": ("agent_messages", ["from_agent", "sent_at"]),
    "ix_agent_messages_in_reply_to": ("agent_messages", ["in_reply_to"]),
    "ix_agent_messages_action_order_id": ("agent_messages", ["action", "order_id", sa.text("sent_at DESC")]),
    "ix_machine_events_order_machine_time": ("machine_events", ["order_id", "machine_id", "event_type", "happened_at"]),
    "ix_schedule_slots_machine_id_start_at": ("schedule_slots", ["machine_id", "start_at"]),
    "ix_notifications_user_id_created_at": ("notifications", ["user_id", "created_at"]),
}


def upgrade():
    for name, (table, columns) in INDEXES.items():
        op.create_index(name, table, columns)


def downgrade():
    for name, (table, _) in INDEXES.items():
        op.drop_index(name, table_name=table)
