import uuid

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse
from sqlalchemy import select

from app.agents.order.documents import ensure_document
from app.core.config import settings
from app.core.db import get_session
from app.core.permissions import require
from app.mail import oauth
from app.mail.google import GoogleError, oauth_configured
from app.mail.outbound import draft_email
from app.models import SourceDocument
from app.models.mail import InboundMessage, MailConnection, OutboundEmail
from app.schemas.mail import DraftEmailInput, OAuthComplete, OAuthStart, ResendInput, outbound_json

router = APIRouter(tags=['email'])


def connection_json(row):
    try:
        oauth_configured()
        configured = True
    except ValueError:
        configured = False
    return {'source': settings.mail_source, 'configured': configured,
            'account_email': row.account_email if row else None,
            'status': row.status if row else 'disconnected',
            'connected': bool(row and row.encrypted_token and row.status not in ('expired', 'revoked')),
            'scopes': row.scopes if row else [], 'last_sync_at': row.last_sync_at if row else None,
            'last_error': row.last_error if row else None}


@router.get('/integrations/google/status')
async def google_status(session=Depends(get_session), user=Depends(require('mail.connect'))):
    return connection_json(await session.scalar(select(MailConnection)))


@router.post('/integrations/google/connect/start')
async def google_start(body: OAuthStart, session=Depends(get_session), user=Depends(require('mail.connect'))):
    try:
        return await oauth.start(session, user, body.redirect_uri)
    except ValueError as error:
        raise HTTPException(400, str(error)) from None


@router.post('/integrations/google/connect/complete')
async def google_complete(body: OAuthComplete, session=Depends(get_session), user=Depends(require('mail.connect'))):
    try:
        return connection_json(await oauth.complete(session, user, body.code, body.state))
    except (ValueError, GoogleError) as error:
        raise HTTPException(400, str(error)) from None


@router.post('/integrations/google/disconnect')
async def google_disconnect(session=Depends(get_session), user=Depends(require('mail.connect'))):
    await oauth.disconnect(session, user)
    return connection_json(await session.scalar(select(MailConnection)))


@router.get('/emails/outbound')
async def outbound_emails(session=Depends(get_session), user=Depends(require('email.view'))):
    return [outbound_json(row) for row in await session.scalars(select(OutboundEmail).order_by(OutboundEmail.created_at.desc()).limit(100))]


@router.post('/emails/outbound', status_code=201)
async def create_draft(body: DraftEmailInput, session=Depends(get_session), user=Depends(require('email.draft'))):
    try:
        row = await draft_email(session, user, body.order_id, body.request_id, inbound_id=body.inbound_id, document_ids=body.document_ids)
    except (ValueError, OSError):
        raise HTTPException(400, 'Invalid email draft, recipient, or attachment selection') from None
    await session.commit()
    return outbound_json(row)


@router.post('/emails/outbound/{identifier}/resend', status_code=201)
async def resend_draft(identifier: uuid.UUID, body: ResendInput, session=Depends(get_session), user=Depends(require('email.send'))):
    original = await session.get(OutboundEmail, identifier)
    if not original or original.status not in ('failed', 'unknown'):
        raise HTTPException(409, 'Only failed or unknown mail can have an explicit resend draft')
    if original.status == 'unknown' and not body.acknowledge_unknown:
        raise HTTPException(409, 'Delivery is unknown; explicitly acknowledge possible duplicate delivery')
    # This creates a new Message-ID and draft only. Another human approval is required to send it.
    try:
        row = await draft_email(session, user, original.order_id, body.request_id,
                                inbound_id=original.inbound_id, document_ids=original.document_ids)
    except (ValueError, OSError):
        raise HTTPException(400, 'Could not prepare a valid resend draft') from None
    await session.commit()
    return outbound_json(row)


@router.get('/emails')
async def emails(session=Depends(get_session), user=Depends(require('email.view'))):
    rows = await session.scalars(select(InboundMessage).where(InboundMessage.status != 'filtered').order_by(InboundMessage.received_at.desc()).limit(100))
    return [{key: getattr(row, key) for key in ('id', 'sender', 'subject', 'received_at', 'status', 'order_id', 'last_error')} for row in rows]


async def inbound(session, identifier):
    row = await session.get(InboundMessage, identifier)
    if not row:
        raise HTTPException(404, 'Email not found')
    return row


@router.get('/emails/{identifier}')
async def email_detail(identifier: uuid.UUID, session=Depends(get_session), user=Depends(require('email.view'))):
    row = await inbound(session, identifier)
    documents = await session.scalars(select(SourceDocument).where(SourceDocument.email_message_id == row.rfc822_message_id))
    return {**{key: getattr(row, key) for key in ('id', 'sender', 'subject', 'body', 'received_at', 'status', 'order_id', 'customer_reply_id', 'last_error')},
            'content_type': 'text/plain', 'attachments': [{'id': item.id, 'name': item.file_name,
                'url': f'/emails/{row.id}/attachments/{item.id}'} for item in documents]}


@router.get('/emails/{identifier}/attachments/{document_id}')
async def email_attachment(identifier: uuid.UUID, document_id: uuid.UUID, session=Depends(get_session), user=Depends(require('email.view'))):
    row = await inbound(session, identifier)
    document = await session.get(SourceDocument, document_id)
    if not document or document.email_message_id != row.rfc822_message_id:
        raise HTTPException(404, 'Attachment not found')
    try:
        path = await ensure_document(document)
    except (FileNotFoundError, ValueError) as error:
        raise HTTPException(404, 'Attachment unavailable') from error
    return FileResponse(path, media_type=document.mime_type, filename=document.file_name)
