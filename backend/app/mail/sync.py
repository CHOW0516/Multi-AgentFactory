"""Gmail ingress reuses the existing MIME, reply and document intake services."""
import asyncio
import base64
import logging
import re
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from email.utils import getaddresses

from sqlalchemy import func, select, text

from app.agents.order import replies
from app.agents.order.intake import MAX_DOCUMENT_BYTES, Attachment, address_of, known_sender, store_documents
from app.agents.order.mail import message_parts, report_skipped
from app.agents.order.po_filter import BODY_FILE, check_po, document_like
from app.core.config import settings
from app.core.db import session_scope
from app.core.permissions import users_with
from app.models import Customer, CustomerReply, Order, SourceDocument, Supplier
from app.models.mail import InboundMessage, MailConnection, OutboundEmail
from app.orchestrator.outbox import notify_once

from .content import TOO_BIG, UNREADABLE, signature_ok
from .google import GMAIL_URL, GoogleError, authenticated, mailbox_problem, request
from .screening import SELF_SENT, Screened, screen

logger = logging.getLogger(__name__)
# A failed email is tried again for this long. After that it stays marked in Factory Mail and new mail goes on.
RETRY_FOR = timedelta(days=1)


class IntakeFailed(GoogleError):
    """One email could not be processed. Gmail itself works, so the emails after it are still read."""


def sender_address(value):
    found = getaddresses([value or ''])
    return found[0][1].casefold() if len(found) == 1 else ''


async def fetch_message(client, identifier):
    if not isinstance(identifier, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,100}', identifier):
        raise GoogleError('Invalid Gmail message identifier')
    data = await request(client, 'GET', GMAIL_URL + f'/messages/{identifier}', params={'format': 'raw'})
    encoded, note = data.get('raw', ''), None
    if isinstance(encoded, str) and len(encoded) > 40 * 1024 * 1024:
        # Gmail accepts bigger emails than we read. Keep the headers, so the email is at least shown.
        encoded, note = encoded[:4 * 256 * 1024], TOO_BIG
    try:
        raw = base64.b64decode(encoded + '=' * (-len(encoded) % 4), altchars=b'-_', validate=True)
        received = datetime.fromtimestamp(int(data['internalDate']) / 1000, UTC)
    except (ValueError, KeyError, TypeError, OverflowError):
        raise GoogleError('Gmail returned an invalid raw message') from None
    metadata, accepted, skipped = await read_raw(raw, note)
    # Demo JSON shortcuts are never accepted from a live Gmail message, even in a demo app.
    return data, received, replace(metadata, demo_data=None), accepted, skipped


async def read_raw(raw, note=None):
    """(email, files that are what their name says, names of refused files). The slow parsing runs in a thread."""
    try:
        metadata, attachments, skipped = await asyncio.to_thread(message_parts, raw, note)
    except Exception:  # one damaged email must never stop the mailbox
        logger.exception('Could not read an email; only its sender and subject are shown')
        note = UNREADABLE
        metadata, attachments, skipped = await asyncio.to_thread(message_parts, raw, note)
    if note:
        return metadata, [], ['the whole email']
    accepted = []
    for attachment in attachments:
        body_file = attachment.filename == 'email-body.txt' and attachment.suffix == '.txt'
        if body_file or await asyncio.to_thread(signature_ok, attachment):
            accepted.append(attachment)
        else:
            skipped.append(attachment.filename[:120])
    return metadata, accepted, skipped


async def screen_message(session, row, data, metadata, check, skipped):
    """Decide if the email is shown. Only facts already saved here are used: no AI and no extra Gmail call."""
    contacts = [(name, email) for model in (Customer, Supplier)
                for name, email in await session.execute(select(model.name, model.email).where(model.email.is_not(None)))]
    known = (await known_sender(session, metadata.sender)
             or address_of(metadata.sender) in {email.strip().lower() for _, email in contacts})
    in_thread = bool(row.thread_id) and bool(
        await session.scalar(select(OutboundEmail.id).where(OutboundEmail.gmail_thread_id == row.thread_id).limit(1))
        or await session.scalar(select(InboundMessage.id).where(
            InboundMessage.thread_id == row.thread_id, InboundMessage.id != row.id,
            InboundMessage.status == 'processed').limit(1)))
    copies = await session.scalar(select(func.count()).select_from(InboundMessage).where(
        InboundMessage.id != row.id, InboundMessage.sender == row.sender, InboundMessage.subject == row.subject,
        InboundMessage.body == row.body, InboundMessage.received_at >= row.received_at - timedelta(days=7)))
    return screen(metadata, check, skipped=skipped, labels=data.get('labelIds') or [], contacts=contacts,
                  known=known, in_thread=in_thread, repeated=copies >= 2)


async def process_message(client, identifier, own_address=None, *, restore=False, as_po=False):
    """`restore`: a person said the email is not junk. `as_po`: a person said it is a PO, so the PO rules are skipped."""
    async with session_scope() as session:
        previous = await session.scalar(select(InboundMessage).where(InboundMessage.gmail_message_id == identifier))
        if previous and previous.status in ('processed', 'filtered') and not restore and not as_po:
            return
        # Mail the app itself sent (customer replies, delay notices) is never a customer PO.
        if await session.scalar(select(OutboundEmail.id).where(OutboundEmail.gmail_message_id == identifier)):
            return
    data, received, metadata, accepted, skipped = await fetch_message(client, identifier)
    own = bool(own_address) and sender_address(metadata.sender) == own_address.casefold()
    if own:
        receivers = getaddresses([metadata.headers.get('to', ''), metadata.headers.get('cc', '')])
        if own_address.casefold() not in {address.casefold() for _, address in receivers}:
            return  # mail from us to someone else
        async with session_scope() as session:
            if await session.scalar(select(OutboundEmail.id).where(OutboundEmail.rfc822_message_id == metadata.message_id)):
                return
    await save_message(identifier, data, received, metadata, accepted, skipped, own=own, restore=restore, as_po=as_po)


async def save_message(identifier, data, received, metadata, accepted, skipped, *, own=False, restore=False, as_po=False):
    """Record one email for Factory Mail, then hide it, link it as a reply, or make its orders.

    `own`: someone sent it from the shared mailbox to itself. It is shown, but only a person can call it a PO."""
    gmail = not identifier.startswith('imap:')
    async with session_scope() as session:
        await session.execute(text('SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))'),
                              {'key': 'gmail.message:' + identifier})
        row = await session.scalar(select(InboundMessage).where(InboundMessage.gmail_message_id == identifier).with_for_update())
        if row and row.status in ('processed', 'filtered') and not restore and not as_po:
            return
        if row is None:
            row = InboundMessage(gmail_message_id=identifier, rfc822_message_id=metadata.message_id,
                                 thread_id=str(data.get('threadId', ''))[:100], received_at=received,
                                 sender=metadata.sender, subject=metadata.subject, body=metadata.body[:MAX_DOCUMENT_BYTES],
                                 status='received')
            session.add(row)
            await session.flush()
        try:
            check = await asyncio.to_thread(check_po, metadata, accepted)
            screened = await screen_message(session, row, data, metadata, check, skipped)
            if own:
                screened = Screened(None, (SELF_SENT,))
            if screened.hidden and not restore and not as_po:
                row.status, row.last_error = 'filtered', screened.hidden
                return
            po_files = [] if own else check.files
            if as_po:
                po_files = [item for item in accepted if document_like(item)] or (
                    [Attachment(BODY_FILE, metadata.body.encode())] if metadata.body.strip() else [])
            # A customer's answer to a counter-offer is saved as a reply, not a new order.
            if as_po or own or not await replies.capture(metadata, accepted):
                if po_files:
                    await store_documents(po_files, email=metadata, checked=True)
            if skipped:
                await report_skipped(metadata, skipped, dedupe_key=f'gmail:{identifier}:skipped' if gmail else None)
        except Exception:
            logger.exception('Email intake failed for %s', identifier)
            row.status, row.last_error = 'error', 'Message intake failed; Sales review required'
            await notify_once(session, await users_with(session, 'orders.review'), 'email_failed',
                              'A Gmail message could not be processed' if gmail else 'An email could not be processed', row.last_error, '/orders',
                              dedupe_key=f'gmail:{identifier}:intake', severity='warning', actionable=True)
            # Keep cursor unchanged, but persist observable failure and safe existing intake dedupe.
            await session.commit()
            if datetime.now(UTC) - row.created_at > RETRY_FOR:
                return
            raise IntakeFailed(row.last_error) from None
        order = await session.scalar(select(Order).join(SourceDocument, Order.source_document_id == SourceDocument.id)
                                     .where(SourceDocument.email_message_id == metadata.message_id).order_by(Order.id))
        reply = await session.scalar(select(CustomerReply).where(CustomerReply.email_message_id == metadata.message_id))
        row.order_id = order.id if order else reply.order_id if reply else None
        row.source_document_id = order.source_document_id if order else None
        row.customer_reply_id = reply.id if reply else None
        # On a processed row last_error holds notes for the reader, one per line (see screening.py).
        notes = '\n'.join(screened.notes)
        row.status, row.last_error = 'processed', notes[:notes.rfind('\n', 0, 201)] if len(notes) > 200 else notes or None
        from .digest import notify_urgent_unlinked_email
        await notify_urgent_unlinked_email(session, row)


async def changes(client, history_id):
    identifiers, page, cursor, done = [], None, history_id, None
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
            done = change.get('id')
        cursor, page = str(data.get('historyId', cursor)), data.get('nextPageToken')
        if not page:
            return list(dict.fromkeys(identifiers)), cursor
    if not done:
        raise GoogleError('Gmail history exceeds the bounded sync batch; cursor retained')
    return list(dict.fromkeys(identifiers)), str(done)  # the next poll goes on from here


async def resync(client):
    profile = await request(client, 'GET', GMAIL_URL + '/profile')
    cursor, identifiers, page = str(profile['historyId']), [], None
    for _ in range(50):
        params = {'q': 'in:inbox newer_than:7d', 'maxResults': 100}
        if page:
            params['pageToken'] = page
        data = await request(client, 'GET', GMAIL_URL + '/messages', params=params)
        identifiers.extend(item['id'] for item in data.get('messages', []))
        page = data.get('nextPageToken')
        if not page:
            return list(dict.fromkeys(identifiers)), cursor
    raise GoogleError('Gmail bounded resync exceeds 5000 messages; cursor retained')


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
                failed = None
                for identifier in identifiers:
                    try:
                        await process_message(client, identifier, connection.account_email)
                    except IntakeFailed as error:
                        failed = error
                    except GoogleError as error:
                        if error.http_status != 404:  # 404: the email was deleted before we read it
                            raise
                from .outbound import reconcile_unknown
                await reconcile_unknown(client)
            if failed:
                raise failed
            connection.history_id, connection.last_sync_at = cursor, datetime.now(UTC)
            connection.status, connection.last_error = 'connected', None
        except GoogleError as error:
            await mailbox_problem(session, connection, error)
