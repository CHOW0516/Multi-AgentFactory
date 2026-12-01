"""Department permissions, notification dedupe, and retiring the QC department.

The permission seed reproduces the access each department had before this migration (route and API
role checks), plus the new email capabilities for manager and sales. It is frozen here on purpose:
later edits to app.core.permissions.DEFAULT_GRANTS must not change what this migration grants.

QC users are deactivated, not deleted, so QC history and audit entries keep their references. Each
deactivation is written to the audit log so the downgrade re-activates exactly those users.
"""

import sqlalchemy as sa
from alembic import op

revision = "0009"
down_revision = "0008"
branch_labels = None
depends_on = None

SEED = {
    "manager": (
        "orders.view",
        "orders.cancel",
        "orders.manage",
        "approvals.view",
        "approvals.decide",
        "quotations.view",
        "materials.view",
        "materials.count",
        "schedule.view",
        "schedule.apply",
        "machines.report",
        "floor.view",
        "agent_map.view",
        "history.view",
        "dashboards.view",
        "simulator.use",
        "prices.view",
        "email.view",
        "email.draft",
        "email.send",
        "assistant.use",
        "assistant.actions",
    ),
    "sales": (
        "orders.view",
        "orders.review",
        "orders.cancel",
        "quotations.view",
        "quotations.manage",
        "floor.view",
        "prices.view",
        "email.view",
        "email.draft",
        "email.send",
        "assistant.use",
    ),
    "planner": (
        "orders.view",
        "materials.view",
        "schedule.view",
        "machines.report",
        "master_data.manage",
        "floor.view",
        "agent_map.view",
        "dashboards.view",
        "simulator.use",
        "prices.view",
        "assistant.use",
    ),
    "store": ("materials.view", "materials.manage", "materials.count", "floor.view", "assistant.use"),
}


def upgrade():
    table = op.create_table(
        "department_permissions",
        sa.Column("role", sa.String(20), primary_key=True),
        sa.Column("capability", sa.String(40), primary_key=True),
    )
    op.bulk_insert(table, [{"role": role, "capability": cap} for role, caps in SEED.items() for cap in caps])

    op.add_column("notifications", sa.Column("dedupe_key", sa.String(200)))
    op.add_column(
        "notifications", sa.Column("severity", sa.String(10), server_default="info", nullable=False)
    )
    op.add_column(
        "notifications",
        sa.Column("actionable", sa.Boolean(), server_default=sa.text("false"), nullable=False),
    )
    op.create_index(
        "uq_notifications_user_dedupe",
        "notifications",
        ["user_id", "dedupe_key"],
        unique=True,
        postgresql_where=sa.text("dedupe_key IS NOT NULL"),
    )

    op.execute(
        """
        INSERT INTO audit_log (id, created_at, updated_at, agent, action, entity, entity_id, before, after)
        SELECT gen_random_uuid(), now(), now(), 'migration', 'retire_qc_user', 'user', id::text,
               jsonb_build_object('is_active', is_active), jsonb_build_object('is_active', false)
        FROM users WHERE role = 'qc' AND is_active
        """
    )
    op.execute("UPDATE users SET is_active = false WHERE role = 'qc'")


def downgrade():
    op.execute(
        """
        UPDATE users SET is_active = true
        WHERE id::text IN (
            SELECT entity_id FROM audit_log WHERE action = 'retire_qc_user' AND agent = 'migration'
        )
        """
    )
    op.execute("DELETE FROM audit_log WHERE action = 'retire_qc_user' AND agent = 'migration'")
    op.drop_index("uq_notifications_user_dedupe", table_name="notifications")
    op.drop_column("notifications", "actionable")
    op.drop_column("notifications", "severity")
    op.drop_column("notifications", "dedupe_key")
    op.drop_table("department_permissions")
