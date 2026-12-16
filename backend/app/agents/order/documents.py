"""Restore the local document cache without replaying intake or changing order state."""

import asyncio
from pathlib import Path
from tempfile import NamedTemporaryFile

from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_object_session

from app.agents.order.intake import DOCUMENT_TYPES, document_path
from app.core.db import session_scope
from app.models import SourceDocument
from app.models.mail import InboundMessage, MailConnection


async def original_bytes(session, document):
    content = await session.scalar(select(SourceDocument.file_content).where(SourceDocument.id == document.id))
    if content:
        return content
    if not document.email_message_id:
        return None
    if document.file_name == "email-body.txt" and document.email_body:
        return document.email_body.encode()

    # Legacy Gmail attachments predate durable storage. Never search by subject or filename alone.
    from app.mail.google import GoogleError, authenticated
    from app.mail.sync import fetch_message

    identifier = await session.scalar(select(InboundMessage.gmail_message_id).where(
        InboundMessage.rfc822_message_id == document.email_message_id,
        InboundMessage.sender == document.email_from,
    ).order_by(InboundMessage.received_at, InboundMessage.id).limit(1))
    if not identifier:
        return None
    connection = await session.scalar(select(MailConnection))
    if not connection:
        return None
    try:
        async with authenticated(connection) as client:
            _, _, metadata, files, _ = await fetch_message(client, identifier)
    except GoogleError:
        return None
    if metadata.message_id != document.email_message_id or metadata.sender != document.email_from:
        return None
    matches = [item.content for item in files
               if Path(item.filename.replace("\\", "/")).name[:300] == document.file_name
               and DOCUMENT_TYPES.get(item.suffix) == document.mime_type]
    return matches[0] if len(matches) == 1 else None


def restore(path, content):
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=path.parent, delete=False) as output:
        temporary = Path(output.name)
        try:
            output.write(content)
            output.close()
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)


async def ensure_document(document):
    path = document_path(document.file_path)
    if not path.is_file():
        session = async_object_session(document)
        if session is None:
            async with session_scope() as session:
                content = await original_bytes(session, document)
        else:
            content = await original_bytes(session, document)
        if not content:
            raise FileNotFoundError("Original document unavailable")
        await asyncio.to_thread(restore, path, content)
    return path
