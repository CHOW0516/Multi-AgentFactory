"""Final check, material use and delivery, before an order completes."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0020"
down_revision = "0019"
branch_labels = None
depends_on = None

UUID = postgresql.UUID(as_uuid=True)
QUANTITY = sa.Numeric(14, 3)
GRANTS = (
    ("manager", "orders.check"),
    ("manager", "orders.deliver"),
    ("planner", "orders.check"),
    ("sales", "orders.deliver"),
)


def base_columns():
    return (
        sa.Column("id", UUID, primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )


def cascade(name, target):
    return sa.Column(name, UUID, sa.ForeignKey(target, ondelete="CASCADE"), nullable=False)


def upgrade():
    op.add_column("orders", sa.Column("material_recorded_at", sa.DateTime(timezone=True)))
    op.create_table(
        "final_checks",
        *base_columns(),
        cascade("order_id", "orders.id"),
        cascade("order_line_id", "order_lines.id"),
        sa.Column("good_quantity", QUANTITY, nullable=False),
        sa.Column("rejected_quantity", QUANTITY, nullable=False),
        sa.Column("note", sa.String(500)),
        sa.Column("checked_by", UUID, sa.ForeignKey("users.id")),
    )
    op.create_index("ix_final_checks_order_id", "final_checks", ["order_id"])
    op.create_table(
        "deliveries",
        *base_columns(),
        cascade("order_id", "orders.id"),
        sa.Column("delivery_number", sa.String(40), nullable=False, unique=True),
        sa.Column("delivered_on", sa.Date(), nullable=False),
        sa.Column("note", sa.String(500)),
        sa.Column("created_by", UUID, sa.ForeignKey("users.id")),
        sa.Column("cancelled_at", sa.DateTime(timezone=True)),
    )
    op.create_index("ix_deliveries_order_id", "deliveries", ["order_id"])
    op.create_table(
        "delivery_lines",
        *base_columns(),
        cascade("delivery_id", "deliveries.id"),
        cascade("order_line_id", "order_lines.id"),
        sa.Column("quantity", QUANTITY, nullable=False),
    )
    op.create_index("ix_delivery_lines_delivery_id", "delivery_lines", ["delivery_id"])
    for role, capability in GRANTS:
        op.execute(
            sa.text(
                "INSERT INTO department_permissions (role, capability) VALUES (:role, :capability) "
                "ON CONFLICT DO NOTHING"
            ).bindparams(role=role, capability=capability)
        )


def downgrade():
    # The older app does not know the new states; it closes these orders from the machine count again.
    for table in ("orders", "workflow_runs"):
        column = "status" if table == "orders" else "state"
        op.execute(
            f"UPDATE {table} SET {column} = 'IN_PRODUCTION' WHERE {column} IN ('FINAL_CHECK', 'READY_TO_DELIVER')"
        )
    op.execute("DELETE FROM department_permissions WHERE capability IN ('orders.check', 'orders.deliver')")
    op.drop_table("delivery_lines")
    op.drop_table("deliveries")
    op.drop_table("final_checks")
    op.drop_column("orders", "material_recorded_at")
