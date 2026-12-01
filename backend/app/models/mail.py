"""Shared Gmail mailbox, durable OAuth state and mail delivery records."""
import uuid
from datetime import datetime

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import TableBase


class MailConnection(TableBase):
    __tablename__ = 'mail_connections'
    __table_args__ = (CheckConstraint('singleton = 1', name='singleton'),
                      CheckConstraint("status IN ('connected','syncing','expired','revoked','error')", name='status'))
    singleton: Mapped[int] = mapped_column(Integer, unique=True, default=1)
    account_email: Mapped[str] = mapped_column(String(254))
    encrypted_token: Mapped[str | None] = mapped_column(Text)
    scopes: Mapped[list] = mapped_column(JSONB)
    status: Mapped[str] = mapped_column(String(12), default='connected')
    history_id: Mapped[str | None] = mapped_column(String(100))
    last_sync_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_error: Mapped[str | None] = mapped_column(String(200))


class MailOAuthState(TableBase):
    __tablename__ = 'mail_oauth_states'
    state_digest: Mapped[str] = mapped_column(String(64), unique=True)
    admin_id: Mapped[uuid.UUID] = mapped_column(ForeignKey('users.id', ondelete='CASCADE'))
    encrypted_verifier: Mapped[str] = mapped_column(Text)
    redirect_uri: Mapped[str] = mapped_column(String(200))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    consumed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class InboundMessage(TableBase):
    __tablename__ = 'inbound_messages'
    gmail_message_id: Mapped[str] = mapped_column(String(100), unique=True)
    rfc822_message_id: Mapped[str] = mapped_column(String(300), index=True)
    thread_id: Mapped[str] = mapped_column(String(100))
    received_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    sender: Mapped[str] = mapped_column(String(300))
    subject: Mapped[str] = mapped_column(String(500))
    body: Mapped[str] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(20), default='received')
    last_error: Mapped[str | None] = mapped_column(String(200))
    source_document_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey('source_documents.id', ondelete='SET NULL'))
    order_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey('orders.id', ondelete='SET NULL'))
    customer_reply_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey('customer_replies.id', ondelete='SET NULL'))


class OutboundEmail(TableBase):
    __tablename__ = 'outbound_emails'
    __table_args__ = (UniqueConstraint('created_by', 'request_id'),
                      CheckConstraint("status IN ('draft','approved','sending','sent','failed','unknown')", name='status'))
    request_id: Mapped[uuid.UUID] = mapped_column()
    rfc822_message_id: Mapped[str] = mapped_column(String(200), unique=True)
    order_id: Mapped[uuid.UUID] = mapped_column(ForeignKey('orders.id'))
    inbound_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey('inbound_messages.id'))
    recipient: Mapped[str] = mapped_column(String(254))
    subject: Mapped[str] = mapped_column(String(300))
    body: Mapped[str] = mapped_column(Text)
    document_ids: Mapped[list] = mapped_column(JSONB, default=list)
    status: Mapped[str] = mapped_column(String(12), default='draft', index=True)
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    last_error: Mapped[str | None] = mapped_column(String(200))
    gmail_message_id: Mapped[str | None] = mapped_column(String(100))
    gmail_thread_id: Mapped[str | None] = mapped_column(String(100))
    created_by: Mapped[uuid.UUID] = mapped_column(ForeignKey('users.id'))
    approved_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey('users.id'))
    sending_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
