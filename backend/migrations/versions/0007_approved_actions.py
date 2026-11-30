"""Per-user preferences and actions proposed in chat."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("users", sa.Column("preferences", postgresql.JSONB()))
    op.add_column("huddles", sa.Column("localizations", postgresql.JSONB()))
    op.create_table(
        "action_proposals",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("requester_id", sa.Uuid(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("request_id", sa.Uuid(), nullable=False),
        sa.Column("decided_by", sa.Uuid(), sa.ForeignKey("users.id")),
        sa.Column("decided_at", sa.DateTime(timezone=True)),
        sa.Column("reminded_at", sa.DateTime(timezone=True)),
        sa.Column("escalated_at", sa.DateTime(timezone=True)),
        sa.Column("kind", sa.String(24), nullable=False),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("target_id", sa.Uuid(), nullable=False),
        sa.Column("target_label", sa.String(120), nullable=False),
        sa.Column("change", postgresql.JSONB(), nullable=False),
        sa.Column("baseline", postgresql.JSONB(), nullable=False),
        sa.Column("result", postgresql.JSONB()),
        sa.UniqueConstraint("requester_id", "request_id"),
    )
    op.create_index("ix_action_proposals_requester_id", "action_proposals", ["requester_id"])
    op.create_index("ix_action_proposals_status", "action_proposals", ["status"])


def downgrade():
    op.drop_table("action_proposals")
    op.drop_column("huddles", "localizations")
    op.drop_column("users", "preferences")
