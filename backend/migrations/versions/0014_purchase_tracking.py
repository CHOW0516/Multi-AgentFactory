"""Track when a purchase request was sent, when it should arrive and when it arrived."""

import sqlalchemy as sa
from alembic import op

revision = "0014"
down_revision = "0013"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("purchase_requests", sa.Column("sent_at", sa.DateTime(timezone=True)))
    op.add_column("purchase_requests", sa.Column("expected_on", sa.Date()))
    op.add_column("purchase_requests", sa.Column("received_at", sa.DateTime(timezone=True)))
    op.add_column("purchase_requests", sa.Column("received_quantity", sa.Numeric(14, 3)))
    op.create_index("ix_purchase_requests_material_id", "purchase_requests", ["material_id"])


def downgrade():
    op.drop_index("ix_purchase_requests_material_id", "purchase_requests")
    for column in ("received_quantity", "received_at", "expected_on", "sent_at"):
        op.drop_column("purchase_requests", column)
