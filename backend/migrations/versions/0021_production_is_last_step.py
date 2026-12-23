"""Production is the last step again: no final check or delivery to record. The saved records are kept.

Orders still waiting at one of those steps are completed by the orchestrator (RETIRED_STATES).
"""

from alembic import op

revision = "0021"
down_revision = "0020"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("DELETE FROM department_permissions WHERE capability IN ('orders.check', 'orders.deliver')")
    op.execute(
        "UPDATE notifications SET read_at = now() "
        "WHERE kind IN ('final_check', 'ready_to_deliver', 'material_use') AND read_at IS NULL"
    )


def downgrade():
    op.execute(
        "INSERT INTO department_permissions (role, capability) VALUES ('manager', 'orders.check'), "
        "('manager', 'orders.deliver'), ('planner', 'orders.check'), ('sales', 'orders.deliver') "
        "ON CONFLICT DO NOTHING"
    )
