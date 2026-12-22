"""Workflow state, agent messages, notifications, settings, audit log."""

import uuid
from datetime import datetime
from decimal import Decimal

from sqlalchemy import (
    Boolean,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, TableBase


class WorkflowRun(TableBase):
    __tablename__ = "workflow_runs"

    order_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("orders.id", ondelete="CASCADE"), index=True)
    state: Mapped[str] = mapped_column(String(30), index=True)
    attempts: Mapped[dict] = mapped_column(JSONB, default=dict)  # {action: count}
    pending_message_id: Mapped[uuid.UUID | None] = mapped_column()
    last_error: Mapped[str | None] = mapped_column(Text)
    next_timeout_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), index=True)


class AgentMessage(TableBase):
    __tablename__ = "agent_messages"
    __table_args__ = (
        Index("ix_agent_messages_from_agent_sent_at", "from_agent", "sent_at"),
        Index("ix_agent_messages_action_order_id", "action", "order_id", text("sent_at DESC")),
    )

    message_id: Mapped[uuid.UUID] = mapped_column(unique=True)
    correlation_id: Mapped[uuid.UUID | None] = mapped_column(index=True)
    order_id: Mapped[uuid.UUID | None] = mapped_column(index=True)
    message_type: Mapped[str] = mapped_column(String(10))  # task | result | event
    from_agent: Mapped[str] = mapped_column(String(30), index=True)
    to_agent: Mapped[str | None] = mapped_column(String(30), index=True)
    action: Mapped[str] = mapped_column(String(60))
    status: Mapped[str | None] = mapped_column(String(10))
    payload: Mapped[dict] = mapped_column(JSONB, default=dict)
    notes: Mapped[str | None] = mapped_column(Text)
    attempt: Mapped[int] = mapped_column(Integer, default=1)
    in_reply_to: Mapped[uuid.UUID | None] = mapped_column(index=True)
    latency_ms: Mapped[int | None] = mapped_column(Integer)
    tokens_in: Mapped[int] = mapped_column(Integer, default=0)
    tokens_out: Mapped[int] = mapped_column(Integer, default=0)
    cost_usd: Mapped[Decimal] = mapped_column(Numeric(12, 6), default=0)
    sent_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)


class ProcessedMessage(TableBase):
    """Idempotency: a consumer handles each message_id once."""

    __tablename__ = "processed_messages"
    __table_args__ = (UniqueConstraint("message_id", "consumer", name="message_consumer"),)

    message_id: Mapped[uuid.UUID] = mapped_column()
    consumer: Mapped[str] = mapped_column(String(60))


class LlmCall(TableBase):
    """One row per AI call, for cost tracking and the daily limit."""

    __tablename__ = "llm_calls"

    purpose: Mapped[str] = mapped_column(String(20), index=True)  # orchestrator | extraction | explain | huddle | reply
    model: Mapped[str] = mapped_column(String(60))
    order_id: Mapped[uuid.UUID | None] = mapped_column(index=True)
    tokens_in: Mapped[int] = mapped_column(Integer, default=0)
    tokens_out: Mapped[int] = mapped_column(Integer, default=0)
    cost_usd: Mapped[Decimal] = mapped_column(Numeric(12, 6), default=0)
    stop_reason: Mapped[str | None] = mapped_column(String(30))
    # Null on rows written before 0012 or when the provider does not report the field.
    cached_tokens_in: Mapped[int | None] = mapped_column(Integer)
    reasoning_tokens_out: Mapped[int | None] = mapped_column(Integer)
    estimated_tokens_in: Mapped[int | None] = mapped_column(Integer)
    usage_reported: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true")
    chat_entry_id: Mapped[uuid.UUID | None] = mapped_column(index=True)
    latency_ms: Mapped[int | None] = mapped_column(Integer)


class Notification(TableBase):
    __tablename__ = "notifications"

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    kind: Mapped[str] = mapped_column(String(40))
    title: Mapped[str] = mapped_column(String(200))
    body: Mapped[str | None] = mapped_column(Text)
    link: Mapped[str | None] = mapped_column(String(300))
    read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # One card per (user, dedupe_key): repeated delivery of the same event is a no-op.
    dedupe_key: Mapped[str | None] = mapped_column(String(200))
    severity: Mapped[str] = mapped_column(String(10), default="info", server_default="info")
    actionable: Mapped[bool] = mapped_column(Boolean, default=False, server_default=text("false"))

    __table_args__ = (
        Index("ix_notifications_user_id_created_at", "user_id", "created_at"),
        Index(
            "uq_notifications_user_dedupe",
            "user_id",
            "dedupe_key",
            unique=True,
            postgresql_where=text("dedupe_key IS NOT NULL"),
        ),
    )


class DepartmentPermission(Base):
    """A department (user role) is granted a capability. See app.core.permissions."""

    __tablename__ = "department_permissions"

    role: Mapped[str] = mapped_column(String(20), primary_key=True)
    capability: Mapped[str] = mapped_column(String(40), primary_key=True)


class AppSetting(TableBase):
    __tablename__ = "app_settings"

    key: Mapped[str] = mapped_column(String(80), unique=True)
    value: Mapped[str] = mapped_column(String(200))


class ActionProposal(TableBase):
    __tablename__ = "action_proposals"
    __table_args__ = (UniqueConstraint("requester_id", "request_id"),)

    requester_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), index=True)
    request_id: Mapped[uuid.UUID]
    decided_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    reminded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    escalated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    kind: Mapped[str] = mapped_column(String(24))
    status: Mapped[str] = mapped_column(String(20), default="pending", index=True)
    target_id: Mapped[uuid.UUID]
    target_label: Mapped[str] = mapped_column(String(120))
    change: Mapped[dict] = mapped_column(JSONB)
    baseline: Mapped[dict] = mapped_column(JSONB)
    result: Mapped[dict | None] = mapped_column(JSONB)
    bundle_id: Mapped[uuid.UUID | None] = mapped_column(index=True)
    source: Mapped[str] = mapped_column(String(24), default="chat", server_default="chat")


class AuditLog(TableBase):
    __tablename__ = "audit_log"
    __table_args__ = (Index("ix_audit_log_created_at_id", text("created_at DESC"), "id"),)

    user_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"), index=True)
    agent: Mapped[str | None] = mapped_column(String(30), index=True)
    action: Mapped[str] = mapped_column(String(80), index=True)
    entity: Mapped[str] = mapped_column(String(60), index=True)
    entity_id: Mapped[str | None] = mapped_column(String(60), index=True)
    before: Mapped[dict | None] = mapped_column(JSONB)
    after: Mapped[dict | None] = mapped_column(JSONB)


class Huddle(TableBase):
    """A short meeting of the agents about one problem that hits several orders (display and advice only).

    status: new -> gathering (views asked) -> deciding -> done (with picks) | no_pick (AI not used or failed)
    views: {agent: {"facts": {order_id: [line, ...]}, "view": str | None}}
    picks: {order_id: {"option_id": str, "reason": str}}
    """

    __tablename__ = "huddles"

    trigger_id: Mapped[uuid.UUID] = mapped_column(unique=True)  # the machine replan job it came from
    reason: Mapped[str] = mapped_column(Text)
    machine_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("machines.id", ondelete="SET NULL"))
    order_ids: Mapped[list] = mapped_column(JSONB, default=list)
    status: Mapped[str] = mapped_column(String(20), default="new", index=True)
    views: Mapped[dict] = mapped_column(JSONB, default=dict)
    picks: Mapped[dict] = mapped_column(JSONB, default=dict)
    summary: Mapped[str | None] = mapped_column(Text)
    localizations: Mapped[dict | None] = mapped_column(JSONB)
    rounds: Mapped[list | None] = mapped_column(JSONB)
    asked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class FactoryMemory(TableBase):
    """Auditable, cited cross-thread operational memory for Ping and Agent Huddles."""

    __tablename__ = "factory_memories"
    __table_args__ = (Index("ix_factory_memories_scope", "scope_type", "scope_key"),)

    scope_type: Mapped[str] = mapped_column(String(24))  # customer | machine | part | policy | general
    scope_key: Mapped[str] = mapped_column(String(80))
    summary: Mapped[str] = mapped_column(Text)
    source_type: Mapped[str] = mapped_column(String(32))  # approval_reject | huddle | plc_drift | user_note
    source_id: Mapped[uuid.UUID | None] = mapped_column()
    confidence: Mapped[Decimal] = mapped_column(Numeric(4, 3), default=Decimal("0.800"), server_default="0.800")
    created_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    active: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true", index=True)
