"""Customer replies: the Order agent reads email answers to counter-offers."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0006"
down_revision = "0005"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "customer_replies",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("order_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("email_message_id", sa.String(300), nullable=False),
        sa.Column("sender", sa.String(300), nullable=False),
        sa.Column("subject", sa.String(500), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("verdict", sa.String(20), nullable=False),
        sa.Column("confidence", sa.Numeric(4, 3), nullable=True),
        sa.Column("quote", sa.Text(), nullable=True),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("handled_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("handled_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["order_id"], ["orders.id"], name="fk_customer_replies_order_id_orders", ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(["handled_by"], ["users.id"], name="fk_customer_replies_handled_by_users"),
        sa.PrimaryKeyConstraint("id", name="pk_customer_replies"),
        sa.UniqueConstraint("email_message_id", name="uq_customer_replies_email_message_id"),
    )
    op.create_index("ix_customer_replies_order_id", "customer_replies", ["order_id"])
    op.create_index("ix_customer_replies_status", "customer_replies", ["status"])


def downgrade():
    op.drop_index("ix_customer_replies_status", table_name="customer_replies")
    op.drop_index("ix_customer_replies_order_id", table_name="customer_replies")
    op.drop_table("customer_replies")
