"""Add the real surroundings of the factory (one saved place). Adds one table and changes nothing else."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0022"
down_revision = "0021"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "floor_site",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("singleton", sa.Integer(), nullable=False, unique=True),
        sa.Column("version", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("label", sa.String(200), nullable=False),
        sa.Column("latitude", sa.Float(), nullable=False),
        sa.Column("longitude", sa.Float(), nullable=False),
        sa.Column("choice", postgresql.JSONB(), nullable=False),
        sa.Column("shapes", postgresql.JSONB(), nullable=False),
        sa.CheckConstraint("singleton = 1", name=op.f("ck_floor_site_singleton")),
    )


def downgrade():
    op.drop_table("floor_site")
