"""Persistent conversations, inbox cursors and queued assistant turns."""

from datetime import datetime
from uuid import UUID

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, String, Text, UniqueConstraint
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import TableBase


class ChatThread(TableBase):
    __tablename__ = "chat_threads"
    __table_args__ = (
        UniqueConstraint("customer_id", "po_key"),
        UniqueConstraint("order_id"),
        UniqueConstraint("owner_id", "owner_role", "private_key"),
        CheckConstraint(
            "(owner_id IS NULL AND customer_id IS NOT NULL AND po_key IS NOT NULL) OR "
            "(owner_id IS NOT NULL AND owner_role IS NOT NULL AND customer_id IS NULL AND po_key IS NULL)",
            name="scope",
        ),
    )

    owner_id: Mapped[UUID | None] = mapped_column(ForeignKey("users.id"), index=True)
    owner_role: Mapped[str | None] = mapped_column(String(24))
    private_key: Mapped[str | None] = mapped_column(String(40))
    customer_id: Mapped[UUID | None] = mapped_column(ForeignKey("customers.id"))
    po_key: Mapped[str | None] = mapped_column(String(160))
    order_id: Mapped[UUID | None] = mapped_column(ForeignKey("orders.id", ondelete="SET NULL"))
    title: Mapped[str | None] = mapped_column(String(120))
    last_position: Mapped[int] = mapped_column(default=0)
    # Derived context for the assistant, never instructions: see docs/ai-harness.md.
    summary: Mapped[dict | None] = mapped_column(JSONB)
    summary_version: Mapped[int] = mapped_column(default=0, server_default="0")


class ChatEntry(TableBase):
    __tablename__ = "chat_entries"
    __table_args__ = (
        UniqueConstraint("thread_id", "position", name="uq_chat_entries_thread_position"),
        UniqueConstraint("thread_id", "event_key", name="uq_chat_entries_thread_event"),
        UniqueConstraint("author_id", "request_id"),
        CheckConstraint("status IN ('queued', 'running', 'complete', 'failed')", name="status"),
    )

    thread_id: Mapped[UUID] = mapped_column(ForeignKey("chat_threads.id", ondelete="CASCADE"))
    position: Mapped[int]
    reply_position: Mapped[int | None]
    kind: Mapped[str] = mapped_column(String(24))
    status: Mapped[str] = mapped_column(String(12), index=True)
    event_key: Mapped[str | None] = mapped_column(String(40))
    author_id: Mapped[UUID | None] = mapped_column(ForeignKey("users.id"))
    request_id: Mapped[UUID | None]
    order_id: Mapped[UUID | None] = mapped_column(ForeignKey("orders.id"))
    content: Mapped[str | None] = mapped_column(Text)
    answer: Mapped[str | None] = mapped_column(Text)
    details: Mapped[dict | None] = mapped_column(JSONB)
    proposal_id: Mapped[UUID | None] = mapped_column(ForeignKey("action_proposals.id"))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    claimed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    claim_owner: Mapped[str | None] = mapped_column(String(64))


class ChatReadState(TableBase):
    __tablename__ = "chat_read_states"
    __table_args__ = (UniqueConstraint("user_id", "thread_id"),)

    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    thread_id: Mapped[UUID] = mapped_column(ForeignKey("chat_threads.id", ondelete="CASCADE"))
    position: Mapped[int]
