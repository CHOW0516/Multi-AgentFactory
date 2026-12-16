"""Gmail ingress reuses the existing MIME, reply and document intake services."""
import asyncio
import base64
import re
from email.utils import getaddresses
from dataclasses import replace
from datetime import UTC, datetime

from sqlalchemy import select, text

from app.agents.order import replies
from app.agents.order.intake import MAX_DOCUMENT_BYTES, Attachment, store_documents
from app.agents.order.mail import message_parts, report_skipped
from app.agents.order.po_filter import gmail_po_attachments
from app.core.config import settings
from app.core.db import session_scope
from app.core.permissions import users_with
from app.models import CustomerReply, Order, SourceDocument
from app.models.mail import InboundMessage, MailConnection, OutboundEmail
from app.orchestrator.outbox import notify_once

from .content import html_body, signature_ok
from .google import GMAIL_URL, GoogleError, authenticated, mailbox_problem, request


def sender_address(value):
    found = getaddresses([value or ''])
    return found[0][1].casefold() if len(found) == 1 else ''


async def fetch_message(client, identifier):
    if not isinstance(identifier, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,100}', identifier):
        raise GoogleError('Invalid Gmail message identifier')
    data = await request(client, 'GET', GMAIL_URL + f'/messages/{identifier}', params={'format': 'raw'})
    encoded = data.get('raw', '')
    if not isinstance(encoded, str) or len(encoded) > 40 * 1024 * 1024:
        raise GoogleError('Gmail message exceeds the intake size limit')
    try:
        raw = base64.b64decode(encoded + '=' * (-len(encoded) % 4), altchars=b'-_', validate=True)
        metadata, attachments, skipped = message_parts(raw)
        received = datetime.fromtimestamp(int(data['internalDate']) / 1000, UTC)
    except (ValueError, KeyError, TypeError, OverflowError):
        raise GoogleError('Gmail returned an invalid raw message') from None
    # Demo JSON shortcuts are never accepted from a live Gmail message, even in a demo app.
    metadata = replace(metadata, body=metadata.body or html_body(raw), demo_data=None)
    accepted = []
    for attachment in attachments:
        body_file = attachment.filename == 'email-body.txt' and attachment.suffix == '.txt'
        if body_file or signature_ok(attachment):
            accepted.append(attachment)
        else:
            skipped.append(attachment.filename[:120])
    if not attachments and not skipped and metadata.body.strip():
        content = metadata.body.encode('utf-8')
        if len(content) <= MAX_DOCUMENT_BYTES:
            accepted.append(Attachment('email-body.txt', content))
    return data, received, metadata, accepted, skipped


async def process_message(client, identifier, own_address=None):
    async with session_scope() as session:
        previous = await session.scalar(select(InboundMessage).where(InboundMessage.gmail_message_id == identifier))
        if previous and previous.status == 'processed':
            return
        # Mail the app itself sent (customer replies, delay notices) is never a customer PO.
        if await session.scalar(select(OutboundEmail.id).where(OutboundEmail.gmail_message_id == identifier)):
            return
    data, received, metadata, accepted, skipped = await fetch_message(client, identifier)
    if own_address and sender_address(metadata.sender) == own_address.casefold():
        return
    async with session_scope() as session:
        await session.execute(text('SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))'),
                              {'key': 'gmail.message:' + identifier})
        row = await session.scalar(select(InboundMessage).where(InboundMessage.gmail_message_id == identifier).with_for_update())
        if row and row.status == 'processed':
            return
        if row is None:
            row = InboundMessage(gmail_message_id=identifier, rfc822_message_id=metadata.message_id,
                                 thread_id=str(data.get('threadId', ''))[:100], received_at=received,
                                 sender=metadata.sender, subject=metadata.subject, body=metadata.body[:MAX_DOCUMENT_BYTES],
                                 status='received')
            session.add(row)
            await session.flush()
        try:
            if not await replies.capture(metadata, accepted):
                po_files = await asyncio.to_thread(gmail_po_attachments, metadata, accepted)
                if po_files:
                    await store_documents(po_files, email=metadata)
            if skipped:
                await report_skipped(metadata, skipped, dedupe_key=f'gmail:{identifier}:skipped')
        except Exception:
            row.status, row.last_error = 'error', 'Message intake failed; Sales review required'
            await notify_once(session, await users_with(session, 'orders.review'), 'email_failed',
                              'A Gmail message could not be processed', row.last_error, '/orders',
                              dedupe_key=f'gmail:{identifier}:intake', severity='warning', actionable=True)
            # Keep cursor unchanged, but persist observable failure and safe existing intake dedupe.
            await session.commit()
            raise GoogleError(row.last_error) from None
        order = await session.scalar(select(Order).join(SourceDocument, Order.source_document_id == SourceDocument.id)
                                     .where(SourceDocument.email_message_id == metadata.message_id).order_by(Order.id))
        reply = await session.scalar(select(CustomerReply).where(CustomerReply.email_message_id == metadata.message_id))
        row.order_id = order.id if order else reply.order_id if reply else None
        row.source_document_id = order.source_document_id if order else None
        row.customer_reply_id = reply.id if reply else None
        row.status, row.last_error = 'processed', None
        from .digest import notify_urgent_unlinked_email
        await notify_urgent_unlinked_email(session, row)


async def changes(client, history_id):
    identifiers, page, cursor = [], None, history_id
    for _ in range(10):
        params = {'startHistoryId': history_id, 'historyTypes': ['messageAdded', 'labelAdded'], 'labelId': 'INBOX', 'maxResults': 100}
        if page:
            params['pageToken'] = page
        # 404 means history has expired; only this request is allowed to trigger bounded resync.
        try:
            data = await request(client, 'GET', GMAIL_URL + '/history', params=params)
        except GoogleError as error:
            if error.http_status == 404:
                return None, None
            raise
        for change in data.get('history', []):
            identifiers.extend(item['message']['id'] for item in change.get('messagesAdded', []) + change.get('labelsAdded', []))
        cursor, page = str(data.get('historyId', cursor)), data.get('nextPageToken')
        if not page:
            return list(dict.fromkeys(identifiers)), cursor
    raise GoogleError('Gmail history exceeds the bounded sync batch; cursor retained')


async def resync(client):
    profile = await request(client, 'GET', GMAIL_URL + '/profile')
    cursor, identifiers, page = str(profile['historyId']), [], None
    for _ in range(10):
        params = {'q': 'in:inbox newer_than:7d', 'maxResults': 100}
        if page:
            params['pageToken'] = page
        data = await request(client, 'GET', GMAIL_URL + '/messages', params=params)
        identifiers.extend(item['id'] for item in data.get('messages', []))
        page = data.get('nextPageToken')
        if not page:
            return list(dict.fromkeys(identifiers)), cursor
    raise GoogleError('Gmail bounded resync exceeds 1000 messages; cursor retained')


async def poll_once():
    if settings.mail_source != 'gmail':
        return
    async with session_scope() as session:
        acquired = await session.scalar(text("SELECT pg_try_advisory_xact_lock(hashtextextended('gmail.connection', 0))"))
        if not acquired:
            return
        connection = await session.scalar(select(MailConnection).with_for_update())
        if not connection or not connection.encrypted_token or connection.status in ('expired', 'revoked'):
            return
        try:
            async with authenticated(connection) as client:
                identifiers, cursor = await changes(client, connection.history_id) if connection.history_id else (None, None)
                if identifiers is None:
                    identifiers, cursor = await resync(client)
                for identifier in identifiers:
                    await process_message(client, identifier, connection.account_email)
                from .outbound import reconcile_unknown
                await reconcile_unknown(client)
            connection.history_id, connection.last_sync_at = cursor, datetime.now(UTC)
            connection.status, connection.last_error = 'connected', None
        except GoogleError as error:
            await mailbox_problem(session, connection, error)
