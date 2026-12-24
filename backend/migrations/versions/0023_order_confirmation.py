"""Remember the delivery date a customer reply confirms, so the order confirmation PDF shows the same date."""

import sqlalchemy as sa
from alembic import op

revision = "0023"
down_revision = "0022"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("customer_messages", sa.Column("confirmed_date", sa.Date(), nullable=True))


def downgrade():
    op.drop_column("customer_messages", "confirmed_date")
