"""At-most-once automatic delivery: an uncertain outcome is reconciled, never resent."""
import asyncio
import base64
import re
import uuid
from datetime import UTC, datetime, timedelta
from email import policy
from email.message import EmailMessage
from email.utils import getaddresses, make_msgid

from fastapi import HTTPException
from sqlalchemy import String, cast, or_, select, text

from app.agents.order.confirmation import confirmation_pdf, file_name
from app.agents.order.documents import ensure_document
from app.agents.order.intake import MAX_DOCUMENT_BYTES, Attachment
from app.core.audit import write_audit
from app.core.config import settings
from app.core.db import session_scope
from app.core.permissions import can
from app.models import ActionProposal, Approval, AuditLog, Customer, CustomerMessage, Order, PlanOption, SourceDocument, User
from app.models.mail import InboundMessage, MailConnection, OutboundEmail
from app.orchestrator.outbox import emit

from .content import signature_ok
from .google import GMAIL_URL, GoogleError, authenticated, mailbox_problem, oauth_configured, request
from .oauth import lock_mailbox
from .reply_status import record_reply_sent

# Older versions marked an inconclusive Sent search as a definitive refusal.
LEGACY_UNCONFIRMED = 'No Sent match within reconciliation window; no resend attempted'


def address(value):
    if not value or any(ord(char) < 32 for char in value):
        raise ValueError('Customer email is missing or invalid')
    choices = getaddresses([value])
    if len(choices) != 1 or not re.fullmatch(r'[^\s@<>]+@[^\s@<>]+', choices[0][1]) or len(choices[0][1]) > 254:
        raise ValueError('Customer email must be one valid address')
    return choices[0][1].casefold()


async def linked_inbound(session, order, inbound_id):
    if not inbound_id:
        return None
    inbound = await session.get(InboundMessage, inbound_id)
    source = await session.get(SourceDocument, order.source_document_id) if order.source_document_id else None
    if not inbound or not (inbound.order_id == order.id or source and source.email_message_id == inbound.rfc822_message_id):
        raise ValueError('Inbound thread does not belong to this order')
    return inbound


async def body_for(session, order):
    body = f'Regarding purchase order {order.po_number or order.order_number} ({order.order_number}).\n\n'
    approved = await session.scalar(select(Approval.id).join(PlanOption, Approval.chosen_option_id == PlanOption.id).where(
        Approval.order_id == order.id, Approval.status == 'decided', Approval.decision.in_(('approve', 'choose_option')),
        PlanOption.status == 'chosen'))
    if approved and order.promised_date and order.status in ('CONFIRMED', 'REPLY_DRAFTED', 'CUSTOMER_REPLIED', 'IN_PRODUCTION', 'COMPLETED'):
        body += f'Your confirmed delivery date is {order.promised_date.isoformat()}.\n'
    else:
        body += 'Your order is under review. No delivery date or commercial change is confirmed in this message.\n'
    return body + '\nPlease reply to this email if you have questions.'


DELAY_FINISH = re.compile(r'completed around (\d{4}-\d{2}-\d{2})')


async def delay_facts(session, order):
    """(material ready date, due date) while the order waits for short material, else None. Rules only, no AI."""
    from app.agents.material.service import material_status

    if not order.due_date or order.status in ('CONFIRMED', 'REPLY_DRAFTED', 'CUSTOMER_REPLIED', 'IN_PRODUCTION',
                                              'COMPLETED', 'CANCELLED', 'REJECTED', 'DECLINED', 'SENDER_REVIEW', 'NOT_PO', 'FAILED'):
        return None
    try:
        status = await material_status(session, order.id)
    except ValueError:
        return None
    if not status.material_ready_date or not any(need.short > 0 for need in status.needs):
        return None
    return status.material_ready_date, order.due_date


def delay_body(order, ready, finish):
    """Fixed wording for a material delay notice. The finish date is the planning estimate at draft time."""
    return (f'Regarding purchase order {order.po_number or order.order_number} ({order.order_number}).\n\n'
            f'Some material for this order is short. We expect it to arrive on {ready.isoformat()}.\n'
            f'Based on our current production schedule, the order is estimated to be completed around '
            f'{finish.isoformat()}, which is later than your requested date of {order.due_date.isoformat()}.\n'
            'This is an estimate, not a confirmed delivery date. We will confirm the date once the material arrives.\n'
            '\nPlease reply to this email if you have questions.')


async def delay_body_still_true(session, order, body):
    """A delay draft stays valid while the order is still short, late, and the material date is unchanged."""
    found = DELAY_FINISH.search(body)
    facts = await delay_facts(session, order)
    if not found or not facts:
        return False
    try:
        finish = datetime.strptime(found.group(1), '%Y-%m-%d').date()
    except ValueError:
        return False
    return finish > facts[1] and body == delay_body(order, facts[0], finish)


async def customer_reply_text(session, order_id):
    """The order's latest reply to the customer: fixed wording around the planned facts, no AI."""
    return await session.scalar(select(CustomerMessage.draft_text).where(CustomerMessage.order_id == order_id)
                                .order_by(CustomerMessage.created_at.desc(), CustomerMessage.id).limit(1))


async def po_email(session, order):
    """The customer's PO email in the shared mailbox, so the reply goes back on the same thread."""
    source = await session.get(SourceDocument, order.source_document_id) if order.source_document_id else None
    match = InboundMessage.order_id == order.id
    if source and source.email_message_id:
        match = or_(match, InboundMessage.rfc822_message_id == source.email_message_id)
    inbound = await session.scalar(select(InboundMessage).where(match).order_by(InboundMessage.received_at).limit(1))
    # A reply can only be threaded on a well-formed Message-ID; otherwise it goes unthreaded to the customer on record.
    if inbound and re.fullmatch(r'<[^<>\s]+@[^<>\s]+>', inbound.rfc822_message_id or ''):
        return inbound
    return None


async def reply_recipient(session, order):
    """Who "Send by Gmail" writes to: the PO sender, else the customer's email on record. None if neither."""
    inbound = await po_email(session, order)
    customer = await session.get(Customer, order.customer_id) if order.customer_id else None
    try:
        return inbound, address(inbound.sender if inbound else customer.email if customer else None)
    except ValueError:
        return inbound, None


async def gmail_ready(session):
    if settings.mail_source != 'gmail':
        return False
    connection = await session.scalar(select(MailConnection))
    return bool(connection and connection.encrypted_token and connection.status not in ('expired', 'revoked'))


async def prior_delivery(session, message):
    # An unresolved Gmail attempt still owns this revision. Do not edit around it.
    return await session.scalar(
        select(OutboundEmail)
        .join(AuditLog, AuditLog.entity_id == cast(OutboundEmail.id, String))
        .where(OutboundEmail.order_id == message.order_id, or_(
            OutboundEmail.status != 'failed', OutboundEmail.last_error == LEGACY_UNCONFIRMED),
               AuditLog.entity == 'outbound_email', AuditLog.action == 'send_customer_reply',
               AuditLog.after['customer_message_id'].as_string() == str(message.id))
        .order_by(OutboundEmail.created_at.desc()).limit(1)
    )


async def send_customer_reply(session, user, order, message, reviewed):
    """Send the order's reply to the customer from the shared Gmail. At most once: a reply that was sent,
    or may have been sent, is never sent again. Only a send Google clearly refused can be tried again."""
    if not await can(session, user, 'email.send'):
        raise HTTPException(403, 'Your department cannot send email')
    if settings.mail_source != 'gmail':
        raise ValueError('Gmail sending is not turned on (MAIL_SOURCE is not gmail)')
    oauth_configured()
    connection = await session.scalar(select(MailConnection))
    if not connection or not connection.encrypted_token or connection.status in ('expired', 'revoked'):
        raise ValueError('Reconnect the shared Gmail mailbox first (Settings, Mailbox)')
    # Identical text in another email is not proof that this particular draft was sent.
    earlier = await prior_delivery(session, message)
    if earlier:
        if earlier.status == 'failed':
            raise ValueError('Gmail delivery is still unconfirmed. Check the Sent folder before taking further action.')
        return earlier
    inbound, recipient, subject = reviewed
    if recipient is None:
        raise ValueError('The customer has no email address. Add one in master data, or send it yourself.')
    row = OutboundEmail(request_id=uuid.uuid4(), rfc822_message_id=make_msgid(domain='factory.local'),
                        order_id=order.id, inbound_id=inbound.id if inbound else None, recipient=recipient,
                        subject=subject[:300], body=message.draft_text, document_ids=[], created_by=user.id,
                        status='draft', attempts=0)
    session.add(row)
    await session.flush()
    payload = await wire_message(session, row, connection, await confirmation_pdf(session, order, message))
    row.status, row.approved_by, row.attempts, row.sending_at = 'sending', user.id, 1, datetime.now(UTC)
    await write_audit(session, user, 'send_customer_reply', 'outbound_email', row.id,
                      after={'order_id': str(order.id), 'customer_message_id': str(message.id), 'status': 'sending'})
    await session.commit()  # Sending intent is durable BEFORE any Google request.
    return await deliver(session, user, row, connection, payload)


async def deliver(session, user, row, connection, payload):
    error, result = None, None
    try:
        async with authenticated(connection) as client:
            try:
                result = await request(client, 'POST', GMAIL_URL + '/messages/send', sending=True, json=payload)
            except GoogleError as refused:
                # 404 = this mailbox has no such thread (PO read under another Google account, or deleted).
                # Google sent nothing, so send once more without the thread; In-Reply-To still links the reply.
                if refused.http_status != 404 or 'threadId' not in payload:
                    raise
                payload = {key: value for key, value in payload.items() if key != 'threadId'}
                result = await request(client, 'POST', GMAIL_URL + '/messages/send', sending=True, json=payload)
            if not isinstance(result.get('id'), str) or not result['id']:
                raise GoogleError('Google delivery confirmation is missing', uncertain=True)
    except GoogleError as problem:
        error = problem
    await lock_mailbox(session)
    if error and error.state in ('expired', 'revoked'):
        await mailbox_problem(session, await session.get(MailConnection, connection.id, populate_existing=True), error)
    row = await session.get(OutboundEmail, row.id, with_for_update=True, populate_existing=True)
    if row.status == 'sent':
        return row  # A mailbox poll already confirmed delivery.
    if error:
        row.status, row.last_error = ('unknown' if error.uncertain else 'failed'), str(error)
    else:
        row.status, row.gmail_message_id, row.gmail_thread_id = 'sent', result['id'], result.get('threadId')
        row.sent_at = datetime.now(UTC)
    await write_audit(session, user, 'send_email_result', 'outbound_email', row.id, after={'status': row.status})
    return row


async def draft_email(session, user, order_id, request_id, *, inbound_id=None, document_ids=(), body=None):
    if not await can(session, user, 'email.draft'):
        raise HTTPException(403, 'Your department cannot draft email')
    await session.execute(text('SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))'),
                          {'key': f'email.draft:{user.id}:{request_id}'})
    existing = await session.scalar(select(OutboundEmail).where(OutboundEmail.created_by == user.id, OutboundEmail.request_id == request_id))
    if existing:
        if existing.order_id != order_id:
            raise ValueError('Request ID already belongs to another order')
        return existing
    order = await session.get(Order, order_id)
    if not order or not order.customer_id or order.status in ('SENDER_REVIEW', 'CANCELLED'):
        raise ValueError('Choose an existing reviewed customer order')
    customer = await session.get(Customer, order.customer_id)
    inbound = await linked_inbound(session, order, inbound_id)
    recipient = address(inbound.sender if inbound else customer.email)
    subject = 'Re: ' + inbound.subject if inbound else f'Purchase order {order.po_number or order.order_number}'
    if body is not None and not await delay_body_still_true(session, order, body):
        raise ValueError('The order is no longer late because of material; prepare a fresh email draft')
    if '\r' in subject or '\n' in subject:
        raise ValueError('Invalid email subject')
    row = OutboundEmail(request_id=request_id, rfc822_message_id=make_msgid(domain='factory.local'),
                        order_id=order.id, inbound_id=inbound_id, recipient=recipient, subject=subject[:300],
                        body=body if body is not None else await body_for(session, order), document_ids=[str(item) for item in document_ids],
                        created_by=user.id, status='draft', attempts=0)
    session.add(row)
    await session.flush()
    await validate_email(session, row)
    await write_audit(session, user, 'draft_email', 'outbound_email', row.id, after={'order_id': str(order.id), 'status': 'draft'})
    return row


async def validate_email(session, row):
    order = await session.get(Order, row.order_id, populate_existing=True)
    if not order or not order.customer_id or order.status in ('SENDER_REVIEW', 'CANCELLED'):
        raise ValueError('Customer order is not available for email')
    customer = await session.get(Customer, order.customer_id, populate_existing=True)
    allowed = {address(customer.email)} if customer.email else set()
    inbound = await linked_inbound(session, order, row.inbound_id)
    if inbound:
        allowed.add(address(inbound.sender))
    if address(row.recipient) not in allowed:
        raise ValueError('Recipient is not the customer on record or the linked original sender')
    if (row.body not in (await body_for(session, order), await customer_reply_text(session, order.id))
            and not await delay_body_still_true(session, order, row.body)) or len(row.body.encode()) > 100_000:
        raise ValueError('Order facts changed; prepare a fresh email draft')
    if any(char in row.subject for char in '\r\n'):
        raise ValueError('Invalid subject')
    if len(row.document_ids) > 10 or len(set(row.document_ids)) != len(row.document_ids):
        raise ValueError('Invalid attachment selection')
    attachments, total = [], len(row.body.encode())
    for identifier in row.document_ids:
        document = await session.get(SourceDocument, uuid.UUID(identifier))
        if not document or order.source_document_id != document.id:
            raise ValueError('Attachment is not an app-stored document belonging to this order')
        path = await ensure_document(document)
        content = await asyncio.to_thread(path.read_bytes)
        item = Attachment(document.file_name, content)
        total += len(content)
        if not signature_ok(item) or total > MAX_DOCUMENT_BYTES:
            raise ValueError('Attachments must have valid signatures and total at most 20 MB')
        attachments.append((document, content))
    return inbound, attachments


async def wire_message(session, row, connection, confirmation=None):
    inbound, attachments = await validate_email(session, row)
    message = EmailMessage(policy=policy.SMTP)
    message['From'], message['To'], message['Subject'] = address(connection.account_email), address(row.recipient), row.subject
    message['Message-ID'] = row.rfc822_message_id
    if inbound:
        if not re.fullmatch(r'<[^<>\s]+@[^<>\s]+>', inbound.rfc822_message_id):
            raise ValueError('The original email has no usable RFC Message-ID; prepare a new unthreaded draft')
        message['In-Reply-To'] = inbound.rfc822_message_id
        message['References'] = inbound.rfc822_message_id
    message.set_content(row.body)
    for document, content in attachments:
        main, sub = document.mime_type.split('/', 1)
        message.add_attachment(content, maintype=main, subtype=sub, filename=document.file_name)
    if confirmation:
        order = await session.get(Order, row.order_id)
        message.add_attachment(confirmation, maintype='application', subtype='pdf', filename=file_name(order))
    data = {'raw': base64.urlsafe_b64encode(message.as_bytes()).decode('ascii')}
    if inbound:
        data['threadId'] = inbound.thread_id
    return data


async def decide_email(session, proposal, user, decision):
    if not await can(session, user, 'email.send'):
        raise HTTPException(403, 'Your department cannot send email')
    row = await session.get(OutboundEmail, proposal.target_id, with_for_update=True, populate_existing=True)
    if row is None:
        raise ValueError('Email draft is unavailable')
    if decision == 'reject':
        proposal.status = 'rejected'
    else:
        if settings.mail_source != 'gmail':
            raise ValueError('Gmail sending is not enabled')
        oauth_configured()
        if row.status != 'draft' or row.attempts:
            raise ValueError('This email has already been decided; it will not be resent')
        if any(proposal.change.get(key) != getattr(row, key)
               for key in ('recipient', 'subject', 'body', 'document_ids')):
            raise ValueError('Email changed after review. Prepare a new approval.')
        connection = await session.scalar(select(MailConnection))
        if not connection or not connection.encrypted_token or connection.status in ('expired', 'revoked'):
            raise ValueError('Reconnect the shared Gmail mailbox first')
        payload = await wire_message(session, row, connection)
        row.status, row.approved_by = 'approved', user.id
        await write_audit(session, user, 'approve_send_email', 'outbound_email', row.id, after={'status': 'approved'})
        row.status, row.attempts, row.sending_at = 'sending', 1, datetime.now(UTC)
        proposal.status, proposal.result = 'applied', {'outbound_id': str(row.id), 'status': 'sending'}
    proposal.decided_by, proposal.decided_at = user.id, datetime.now(UTC)
    await write_audit(session, user, 'decide_action', 'action_proposal', proposal.id,
                      after={'decision': decision, 'kind': 'send_email', 'status': proposal.status})
    emit(session, 'event.chat.proposal_changed', {'proposal_id': proposal.id, 'kind': 'send_email'})
    await session.commit()  # Sending intent is durable BEFORE any Google request.
    if decision == 'reject':
        return proposal
    row = await deliver(session, user, row, connection, payload)
    proposal = await session.get(ActionProposal, proposal.id, with_for_update=True, populate_existing=True)
    proposal.result = {'outbound_id': str(row.id), 'status': row.status, **({'error': row.last_error} if row.last_error else {})}
    emit(session, 'event.chat.proposal_changed', {'proposal_id': proposal.id, 'kind': 'send_email'})
    await session.commit()
    return proposal


async def finalize_customer_reply(session, row):
    # Only interactive order replies have this durable link. A proposal may have identical text.
    identifier = await session.scalar(select(AuditLog.after['customer_message_id'].as_string()).where(
        AuditLog.entity == 'outbound_email', AuditLog.entity_id == str(row.id),
        AuditLog.action == 'send_customer_reply'))
    if not identifier or not row.approved_by:
        return
    order = await session.get(Order, row.order_id, with_for_update=True)
    message = await session.get(CustomerMessage, uuid.UUID(identifier), with_for_update=True)
    if message and message.order_id == order.id:
        user = await session.get(User, row.approved_by)
        await record_reply_sent(session, order, message, user, 'sent_by_gmail')


async def reconcile_unknown(client):
    async with session_scope() as session:
        now = datetime.now(UTC)
        rows = await session.scalars(select(OutboundEmail).where(
            or_(OutboundEmail.status.in_(('unknown', 'sending')),
                (OutboundEmail.status == 'failed') & (OutboundEmail.last_error == LEGACY_UNCONFIRMED)),
            OutboundEmail.sending_at < now - timedelta(seconds=60)).with_for_update(skip_locked=True))
        for row in rows:
            previous = row.status
            row.status = 'unknown'
            data = await request(client, 'GET', GMAIL_URL + '/messages', params={
                'q': 'in:sent rfc822msgid:' + row.rfc822_message_id, 'maxResults': 1})
            matches = data.get('messages', [])
            if matches:
                row.status, row.gmail_message_id, row.sent_at = 'sent', matches[0]['id'], now
                row.last_error = None
                row.gmail_thread_id = matches[0].get('threadId', row.gmail_thread_id)
                await finalize_customer_reply(session, row)
            elif previous == 'unknown':
                # A missing search hit is never proof of refusal. Avoid duplicate audit events.
                continue
            for proposal in await session.scalars(select(ActionProposal).where(
                    ActionProposal.kind == 'send_email', ActionProposal.target_id == row.id, ActionProposal.status == 'applied')):
                proposal.result = {'outbound_id': str(row.id), 'status': row.status, **({'error': row.last_error} if row.last_error else {})}
                emit(session, 'event.chat.proposal_changed', {'proposal_id': proposal.id, 'kind': 'send_email'})
            await write_audit(session, 'mail', 'reconcile_email', 'outbound_email', row.id, after={'status': row.status})
