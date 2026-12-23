"""Poll the configured IMAP folder without setting Seen until intake succeeds."""

import asyncio
import hashlib
import imaplib
import json
import logging
import re
from datetime import UTC, datetime

from app.agents.order.events import flush_events
from app.agents.order.intake import (
    DEMO_DATA_FILE,
    DOCUMENT_TYPES,
    MAX_DEMO_DATA_BYTES,
    MAX_DOCUMENT_BYTES,
    Attachment,
    EmailMetadata,
)
from app.core.config import settings
from app.core.db import session_scope
from app.core.permissions import users_with
from app.mail.content import body_text, clean_text, danger, parse_email
from app.orchestrator.outbox import notify, notify_once

logger = logging.getLogger(__name__)
# Images this small are logos and signatures, not scanned POs.
MIN_IMAGE_BYTES = 20 * 1024
MAX_LOGO_BYTES = 150 * 1024
MAX_FILES = 40  # in one email; each file is opened and checked
CHECKED_HEADERS = ("To", "Cc", "Reply-To", "List-Unsubscribe", "List-Id", "Precedence", "Auto-Submitted", "Content-Type")


def is_decoration(part, attachment: Attachment) -> bool:
    """Embedded logos and tiny images would each become a junk order and an AI call.

    Gmail also gives a Content-ID to real attachments and phones send photos inline, so a big picture stays."""
    if not attachment.suffix or DOCUMENT_TYPES.get(attachment.suffix, "").split("/")[0] != "image":
        return False
    embedded = part.get("Content-ID") is not None and part.get_content_disposition() != "attachment"
    return len(attachment.content) < (MAX_LOGO_BYTES if embedded else MIN_IMAGE_BYTES)


def demo_data(content: bytes) -> bytes | None:
    """Simulator PO values; ignored outside demo mode and when invalid."""
    if not settings.is_demo or len(content) > MAX_DEMO_DATA_BYTES:
        return None
    try:
        json.loads(content)
    except ValueError:
        return None
    return content


def checked_headers(message) -> dict[str, str]:
    headers = {name.lower(): clean_text(message.get(name, ""))[:1000] for name in CHECKED_HEADERS}
    # Every server adds its result on top. Only the top one, by Gmail itself, is trusted: a sender can forge the rest.
    top = str(message.get("Authentication-Results", ""))[:2000].strip().lower()
    headers["authentication-results"] = top if top.startswith("mx.google.com;") else ""
    return headers


def sender_verified(headers: dict[str, str]) -> bool:
    results = set(re.findall(r"\b(?:dmarc|spf|dkim)=(?:pass|fail)\b", headers.get("authentication-results", "")))
    # Forwarding breaks SPF on honest email, so SPF counts only when DMARC gave no answer and no signature passed.
    return "dmarc=pass" in results or not ("dmarc=fail" in results or "spf=fail" in results and "dkim=pass" not in results)


def message_parts(raw: bytes, note: str | None = None) -> tuple[EmailMetadata, list[Attachment], list[str]]:
    """Returns the email, the attachments to read, and the names of attachments that were skipped.
    `note` replaces the text and files of an email that cannot be read (see parse_email)."""
    message = parse_email(raw, note)
    message_id = clean_text(message.get("Message-ID", "")).strip()
    if not message_id or len(message_id) > 300:
        message_id = f"sha256:{hashlib.sha256(message_id.encode() if message_id else raw).hexdigest()}"
    body = body_text(message)
    attachments, skipped, dangers, pictures = [], [], [], []
    simulator_values = None
    has_attachment = False
    for part in message.walk():
        filename = clean_text(part.get_filename() or "")
        if not filename or part.is_multipart():
            continue
        attachment = Attachment(filename, part.get_payload(decode=True) or b"")
        if filename == DEMO_DATA_FILE:
            simulator_values = demo_data(attachment.content)
            continue
        if is_decoration(part, attachment):
            pictures.append(attachment)
            continue
        has_attachment = True
        if len(attachments) + len(skipped) >= MAX_FILES:
            skipped.append(f"files after number {MAX_FILES}")
            break
        if problem := danger(attachment):
            dangers.append(problem)
            skipped.append(f"{attachment.filename[:120]} ({problem})")
            continue
        if attachment.suffix in DOCUMENT_TYPES and 0 < len(attachment.content) <= MAX_DOCUMENT_BYTES:
            attachments.append(attachment)
        else:
            skipped.append(attachment.filename[:120])
            logger.info("Skipped an unsupported, empty, or oversized attachment on message %s", message_id)
    if not has_attachment and not body.strip():
        # Someone who pasted a picture of the PO and wrote nothing did not send a logo.
        attachments += [item for item in pictures if len(item.content) >= MIN_IMAGE_BYTES]
    if not has_attachment and body.strip():
        content = body.encode("utf-8")
        if len(content) <= MAX_DOCUMENT_BYTES:
            attachments.append(Attachment("email-body.txt", content))
    metadata = EmailMetadata(
        message_id,
        clean_text(message.get("From", ""))[:300],
        " ".join(clean_text(message.get("Subject", "")).splitlines())[:500],
        body,
        simulator_values,
        headers := checked_headers(message),
        any(part.get_content_type() == "text/html" and b"href=" in (part.get_payload(decode=True) or b"").lower()
            for part in message.walk() if not part.is_multipart()),
        tuple(dangers),
        sender_verified(headers),
    )
    return metadata, attachments, skipped


async def report_skipped(metadata: EmailMetadata, skipped: list[str], *, dedupe_key=None) -> None:
    """A PO in a format we cannot read must not disappear silently: tell sales."""
    async with session_scope() as session:
        sales = await users_with(session, "orders.review", include_admins=dedupe_key is not None)
        if dedupe_key:
            await notify_once(session, sales, "email_skipped", "A Gmail attachment could not be read",
                              f"Subject: {metadata.subject[:200]}. Files: {', '.join(skipped)}. Ask for a supported, valid document.",
                              "/orders", dedupe_key=dedupe_key, severity="warning", actionable=True)
            return
        notify(
            session,
            sales,
            "email_skipped",
            f"Could not read a PO email from {metadata.sender[:120]}",
            f"Subject: {metadata.subject[:200]}. Files not read: {', '.join(skipped)}. "
            "Ask the customer for PDF, image, Word (.docx) or Excel (.xlsx), or upload it by hand.",
            "/orders",
        )


def open_mailbox():
    connection_type = imaplib.IMAP4_SSL if settings.imap_use_ssl else imaplib.IMAP4
    connection = connection_type(settings.imap_host, settings.imap_port, timeout=30)
    try:
        connection.login(settings.imap_user, settings.imap_password)
        status, _ = connection.select(settings.imap_folder)
        if status != "OK":
            raise RuntimeError(f"Could not select {settings.imap_folder}")
    except Exception:
        connection.logout()
        raise
    return connection


async def take_in(raw: bytes) -> None:
    """Screen, save and process one IMAP email the way Gmail intake does, so a customer's question shows in Factory Mail."""
    from app.mail.sync import read_raw, save_message

    metadata, attachments, skipped = await read_raw(raw)
    # The "imap:" name can never be a Gmail message identifier.
    identifier = "imap:" + hashlib.sha256(metadata.message_id.encode()).hexdigest()
    await save_message(identifier, {}, datetime.now(UTC), metadata, attachments, skipped)


async def poll_once() -> None:
    if settings.mail_source != "imap" or not settings.imap_host.strip():
        return
    from sqlalchemy import select

    from app.models.mail import MailConnection
    async with session_scope() as session:
        if await session.scalar(select(MailConnection.id).where(MailConnection.encrypted_token.is_not(None))):
            logger.warning("IMAP is suspended while the organisation Gmail connection is active")
            return
    connection = await asyncio.to_thread(open_mailbox)
    try:
        status, response = await asyncio.to_thread(connection.uid, "SEARCH", None, "UNSEEN")
        if status != "OK":
            raise RuntimeError("IMAP search failed")
        for uid in response[0].split():
            try:
                status, response = await asyncio.to_thread(connection.uid, "FETCH", uid, "(BODY.PEEK[])")
                raw = next((entry[1] for entry in response if isinstance(entry, tuple)), None)
                if status != "OK" or not isinstance(raw, bytes):
                    raise RuntimeError("IMAP fetch failed")
                await take_in(raw)
                status, _ = await asyncio.to_thread(connection.uid, "STORE", uid, "+FLAGS.SILENT", "(\\Seen)")
                if status != "OK":
                    raise RuntimeError("IMAP could not mark the message seen")
            except Exception:
                logger.exception("Order intake failed for IMAP UID %r", uid)
    finally:
        await asyncio.to_thread(connection.logout)


async def poll_periodically() -> None:
    if settings.mail_source == "gmail":
        from app.mail.google import oauth_configured
        oauth_configured()  # Refuse Gmail startup without encryption/client configuration.
    while True:
        try:
            await flush_events(retry=True)
        except Exception:
            logger.exception("Could not load pending order events")
        try:
            if settings.mail_source == "gmail":
                from app.mail.sync import poll_once as gmail_poll
                await gmail_poll()
            else:
                await poll_once()
        except Exception:
            logger.exception("Could not poll the orders mailbox")
        await asyncio.sleep(settings.email_poll_seconds)
