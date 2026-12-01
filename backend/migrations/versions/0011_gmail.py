"""Expand with an opt-in mailbox; legacy IMAP data and business rows stay intact."""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = '0011'
down_revision = "0010"
branch_labels = None
depends_on = None


def identity():
    return [sa.Column('id', sa.Uuid(), primary_key=True),
            sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False)]


def upgrade():
    op.create_table('mail_connections', *identity(),
        sa.Column('singleton', sa.Integer(), nullable=False, unique=True),
        sa.Column('account_email', sa.String(254), nullable=False),
        sa.Column('encrypted_token', sa.Text()), sa.Column('scopes', JSONB(), nullable=False),
        sa.Column('status', sa.String(12), nullable=False), sa.Column('history_id', sa.String(100)),
        sa.Column('last_sync_at', sa.DateTime(timezone=True)), sa.Column('last_error', sa.String(200)),
        sa.CheckConstraint('singleton = 1', name=op.f('ck_mail_connections_singleton')),
        sa.CheckConstraint("status IN ('connected','syncing','expired','revoked','error')", name=op.f('ck_mail_connections_status')))
    op.create_table('mail_oauth_states', *identity(),
        sa.Column('state_digest', sa.String(64), nullable=False, unique=True),
        sa.Column('admin_id', sa.Uuid(), sa.ForeignKey('users.id', ondelete='CASCADE'), nullable=False),
        sa.Column('encrypted_verifier', sa.Text(), nullable=False), sa.Column('redirect_uri', sa.String(200), nullable=False),
        sa.Column('expires_at', sa.DateTime(timezone=True), nullable=False), sa.Column('consumed_at', sa.DateTime(timezone=True)))
    op.create_table('inbound_messages', *identity(),
        sa.Column('gmail_message_id', sa.String(100), nullable=False, unique=True),
        sa.Column('rfc822_message_id', sa.String(300), nullable=False), sa.Column('thread_id', sa.String(100), nullable=False),
        sa.Column('received_at', sa.DateTime(timezone=True), nullable=False), sa.Column('sender', sa.String(300), nullable=False),
        sa.Column('subject', sa.String(500), nullable=False), sa.Column('body', sa.Text(), nullable=False),
        sa.Column('status', sa.String(20), nullable=False), sa.Column('last_error', sa.String(200)),
        sa.Column('source_document_id', sa.Uuid(), sa.ForeignKey('source_documents.id', ondelete='SET NULL')),
        sa.Column('order_id', sa.Uuid(), sa.ForeignKey('orders.id', ondelete='SET NULL')),
        sa.Column('customer_reply_id', sa.Uuid(), sa.ForeignKey('customer_replies.id', ondelete='SET NULL')))
    op.create_index('ix_inbound_messages_rfc822_message_id', 'inbound_messages', ['rfc822_message_id'])
    op.create_table('outbound_emails', *identity(),
        sa.Column('request_id', sa.Uuid(), nullable=False), sa.Column('rfc822_message_id', sa.String(200), nullable=False, unique=True),
        sa.Column('order_id', sa.Uuid(), sa.ForeignKey('orders.id'), nullable=False),
        sa.Column('inbound_id', sa.Uuid(), sa.ForeignKey('inbound_messages.id')),
        sa.Column('recipient', sa.String(254), nullable=False), sa.Column('subject', sa.String(300), nullable=False),
        sa.Column('body', sa.Text(), nullable=False), sa.Column('document_ids', JSONB(), nullable=False),
        sa.Column('status', sa.String(12), nullable=False), sa.Column('attempts', sa.Integer(), nullable=False),
        sa.Column('last_error', sa.String(200)), sa.Column('gmail_message_id', sa.String(100)), sa.Column('gmail_thread_id', sa.String(100)),
        sa.Column('created_by', sa.Uuid(), sa.ForeignKey('users.id'), nullable=False),
        sa.Column('approved_by', sa.Uuid(), sa.ForeignKey('users.id')), sa.Column('sending_at', sa.DateTime(timezone=True)),
        sa.Column('sent_at', sa.DateTime(timezone=True)), sa.UniqueConstraint('created_by', 'request_id'),
        sa.CheckConstraint("status IN ('draft','approved','sending','sent','failed','unknown')", name=op.f('ck_outbound_emails_status')))
    op.create_index('ix_outbound_emails_status', 'outbound_emails', ['status'])


def downgrade():
    op.drop_table('outbound_emails')
    op.drop_table('inbound_messages')
    op.drop_table('mail_oauth_states')
    op.drop_table('mail_connections')
