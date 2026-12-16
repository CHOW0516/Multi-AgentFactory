"""Allow separate customer catalogs to use the same drawing number and revision."""

from alembic import op

revision = "0016"
down_revision = "0015"
branch_labels = None
depends_on = None


def upgrade():
    # NULL denotes the shared catalog. Keep its parts unique as well (PostgreSQL 15+).
    op.create_unique_constraint("customer_part_revision", "parts", ["customer_id", "part_number", "revision"],
                                postgresql_nulls_not_distinct=True)
    op.drop_constraint("part_number_revision", "parts", type_="unique")


def downgrade():
    # Fail transactionally if customers now share a number. Never delete or merge their records.
    op.create_unique_constraint("part_number_revision", "parts", ["part_number", "revision"])
    op.drop_constraint("customer_part_revision", "parts", type_="unique")
