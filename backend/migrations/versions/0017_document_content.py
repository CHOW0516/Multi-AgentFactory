"""Keep order documents across worker restarts and cloud deployments."""

import sqlalchemy as sa
from alembic import op

revision = "0017"
down_revision = "0016"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("source_documents", sa.Column("file_content", sa.LargeBinary(), nullable=True))


def downgrade():
    op.drop_column("source_documents", "file_content")
