"""Associate each PO conversation with its saved order."""

import sqlalchemy as sa
from alembic import op

revision = "0015"
down_revision = "0014"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("chat_threads", sa.Column("order_id", sa.Uuid(), nullable=True))
    op.create_foreign_key("fk_chat_threads_order_id_orders", "chat_threads", "orders",
                          ["order_id"], ["id"], ondelete="SET NULL")
    op.create_unique_constraint("uq_chat_threads_order_id", "chat_threads", ["order_id"])
    # Keep existing thread links when the historical thread has one known order.
    op.execute("""
        WITH single_order AS (
            SELECT t.id AS thread_id, (array_agg(DISTINCT e.order_id))[1] AS order_id
            FROM chat_threads t JOIN chat_entries e ON e.thread_id = t.id
            WHERE t.owner_id IS NULL AND e.order_id IS NOT NULL
            GROUP BY t.id HAVING count(DISTINCT e.order_id) = 1
        ), canonical AS (
            SELECT DISTINCT ON (order_id) thread_id, order_id FROM single_order ORDER BY order_id, thread_id
        )
        UPDATE chat_threads t SET order_id = c.order_id
        FROM canonical c JOIN orders o ON o.id = c.order_id
        WHERE t.id = c.thread_id AND o.customer_id = t.customer_id AND o.status <> 'NOT_A_PO'
          AND NOT EXISTS (
              SELECT 1 FROM orders duplicate
              WHERE duplicate.customer_id = o.customer_id AND duplicate.id <> o.id
                AND lower(trim(duplicate.po_number)) = lower(trim(o.po_number))
                AND duplicate.status <> 'NOT_A_PO'
          )
    """)
    op.execute("""
        UPDATE chat_entries e SET order_id = t.order_id
        FROM chat_threads t WHERE t.id = e.thread_id AND t.order_id IS NOT NULL AND e.order_id IS NULL
    """)
    op.execute("""
        INSERT INTO chat_threads (id, created_at, updated_at, customer_id, po_key, order_id, title, last_position)
        SELECT gen_random_uuid(), o.created_at, o.created_at, o.customer_id, 'order:' || o.id, o.id, o.po_number, 0
        FROM orders o WHERE o.customer_id IS NOT NULL AND length(trim(o.po_number)) > 0 AND o.status <> 'NOT_A_PO'
        ON CONFLICT (order_id) DO NOTHING
    """)
    # Mixed threads keep turns with unknown context as readable history. Entries with
    # a saved order move to that record's conversation, preserving IDs and content.
    op.execute("""
        CREATE TEMP TABLE po_chat_moves ON COMMIT DROP AS
        WITH sources AS (
            SELECT DISTINCT e.thread_id AS source, dst.id AS target, src.last_position AS source_end,
                            dst.last_position AS target_end
            FROM chat_entries e
            JOIN chat_threads src ON src.id = e.thread_id AND src.owner_id IS NULL AND src.order_id IS NULL
            JOIN chat_threads dst ON dst.order_id = e.order_id
        )
        SELECT *, (target_end + coalesce(sum(source_end) OVER (
            PARTITION BY target ORDER BY source ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
        ), 0))::integer AS position_offset
        FROM sources
    """)
    op.execute("""
        UPDATE chat_entries e SET thread_id = m.target,
            position = e.position + m.position_offset, reply_position = e.reply_position + m.position_offset,
            event_key = CASE WHEN kind IN ('po_received', 'po_revision') THEN NULL ELSE e.event_key END
        FROM po_chat_moves m JOIN chat_threads dst ON dst.id = m.target
        WHERE e.thread_id = m.source AND e.order_id = dst.order_id
    """)
    # A new thread with a single source can inherit its existing per-user read cursor.
    op.execute("""
        INSERT INTO chat_read_states (id, user_id, thread_id, position)
        SELECT gen_random_uuid(), cursor_row.user_id, m.target,
               least(cursor_row.position, (SELECT max(greatest(e.position, e.reply_position))
                                       FROM chat_entries e WHERE e.thread_id = m.target))
        FROM po_chat_moves m JOIN chat_read_states cursor_row ON cursor_row.thread_id = m.source
        WHERE m.position_offset = 0 AND (SELECT count(*) FROM po_chat_moves s WHERE s.target = m.target) = 1
        ON CONFLICT (user_id, thread_id) DO NOTHING
    """)
    op.execute("""
        UPDATE chat_threads t SET last_position = coalesce(h.latest_position, 0),
          updated_at = coalesce(h.latest_at, t.updated_at)
        FROM (
          SELECT l.id, max(greatest(e.position, e.reply_position)) AS latest_position,
                 max(greatest(e.created_at, e.finished_at)) AS latest_at
          FROM chat_threads l LEFT JOIN chat_entries e ON e.thread_id = l.id
          WHERE l.owner_id IS NULL GROUP BY l.id
        ) h WHERE h.id = t.id
    """)
    op.execute("""
        WITH missing AS (
          SELECT t.id AS thread_id, t.last_position + 1 AS position, o.id AS order_id, o.created_at,
                 jsonb_build_object('po', o.po_number, 'customer', c.name, 'revision', o.po_revision,
                                    'order', o.order_number, 'due_date', o.due_date) AS details
          FROM chat_threads t JOIN orders o ON o.id = t.order_id JOIN customers c ON c.id = o.customer_id
          WHERE NOT EXISTS (SELECT 1 FROM chat_entries e WHERE e.thread_id = t.id
                            AND e.kind IN ('po_received', 'po_revision'))
        ), inserted AS (
          INSERT INTO chat_entries (id, thread_id, position, kind, status, event_key, order_id, details, created_at, updated_at)
          SELECT gen_random_uuid(), thread_id, position, 'po_received', 'complete', 'po_received',
                 order_id, details, created_at, created_at FROM missing
          RETURNING thread_id, position
        )
        UPDATE chat_threads t SET last_position = inserted.position FROM inserted WHERE t.id = inserted.thread_id
    """)


def downgrade():
    # Recombining histories would erase the distinction between orders. Keep all entries.
    op.drop_constraint("uq_chat_threads_order_id", "chat_threads", type_="unique")
    op.drop_constraint("fk_chat_threads_order_id_orders", "chat_threads", type_="foreignkey")
    op.drop_column("chat_threads", "order_id")
