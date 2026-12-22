"""Remove password hashes that user edits wrote into the audit log.

Managers can read and export the audit log, and the assistant can quote it, so a hash must never be there.
Irreversible on purpose: downgrade does not put the hashes back.
"""

from alembic import op

revision = "0018"
down_revision = "0017"
branch_labels = None
depends_on = None


def upgrade():
    # "-" removes a key from an object; audit rows also hold JSON null, which it would reject.
    for column in ("before", "after"):
        op.execute(
            f"UPDATE audit_log SET {column} = {column} - 'password_hash' "
            f"WHERE entity = 'users' AND jsonb_typeof({column}) = 'object' AND {column} ? 'password_hash'"
        )


def downgrade():
    pass
