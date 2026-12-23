"""Share document storage and received-event delivery between IMAP and upload."""

import asyncio
import logging
from dataclasses import dataclass, field
from datetime import UTC, datetime
from email.utils import parseaddr
from pathlib import Path
from uuid import uuid4
from zoneinfo import ZoneInfo

from sqlalchemy import select, text

from app.agents.order.events import flush_events, stage_event
from app.core.audit import write_audit
from app.core.config import settings
from app.core.db import session_scope
from app.core.permissions import alert_users
from app.models import AuditLog, Customer, Order, SourceDocument, User
from app.orchestrator.outbox import notify

logger = logging.getLogger(__name__)


async def next_order_number(session, year: int) -> str:
    """Short running number per year (SO-2026-0042), easy to read and say. Older random numbers stay as they are."""
    await session.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"), {"key": f"order.number:{year}"})
    highest = await session.scalar(
        text(
            "SELECT max(substring(order_number from '^SO-[0-9]{4}-([0-9]{1,8})$')::int) FROM ("
            "SELECT order_number FROM orders UNION ALL "
            # A deleted order's number stays on emails and stock records, so it is never given out again.
            "SELECT before->>'order_number' FROM audit_log WHERE action = 'delete_order' AND entity = 'orders'"
            ") AS used WHERE order_number ~ :pattern"
        ),
        {"pattern": f"^SO-{year}-[0-9]{{1,8}}$"},
    )
    return f"SO-{year}-{(highest or 0) + 1:04d}"
MAX_DOCUMENT_BYTES = 20 * 1024 * 1024
DOCUMENT_TYPES = {
    ".pdf": "application/pdf",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".tif": "image/tiff",
    ".tiff": "image/tiff",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
}


@dataclass(frozen=True)
class Attachment:
    filename: str
    content: bytes

    @property
    def suffix(self) -> str:
        return Path(self.filename).suffix.lower()


# Email attachment with the simulator PO's printed values (JSON); honoured only in demo mode.
DEMO_DATA_FILE = "factory-demo-data.json"
MAX_DEMO_DATA_BYTES = 64 * 1024

# Senders on these domains are matched by full address, never by domain.
PUBLIC_MAIL_DOMAINS = frozenset(
    "gmail.com googlemail.com yahoo.com yahoo.com.my yahoo.com.sg yahoo.com.cn yahoo.com.hk yahoo.co.uk yahoo.co.id yahoo.co.in "
    "ymail.com rocketmail.com hotmail.com hotmail.my hotmail.co.uk outlook.com outlook.my live.com live.com.my msn.com "
    "icloud.com me.com mac.com aol.com gmx.com gmx.net proton.me protonmail.com pm.me zoho.com mail.com yandex.com "
    "qq.com 163.com 126.com sina.com foxmail.com streamyx.com tm.net.my".split())


def address_of(sender: str) -> str:
    return parseaddr(sender)[1].strip().lower()


async def sender_customer_ids(session, sender: str) -> list:
    """Customers whose email matches the sender's address, or its company domain."""
    address = address_of(sender)
    if "@" not in address:
        return []
    domain = address.rsplit("@", 1)[1]
    rows = (
        await session.execute(select(Customer.id, Customer.email).where(Customer.email.is_not(None)))
    ).all()
    emails = [(customer_id, email.strip().lower()) for customer_id, email in rows]
    exact = [customer_id for customer_id, email in emails if email == address]
    if exact or domain in PUBLIC_MAIL_DOMAINS:
        return exact
    return [customer_id for customer_id, email in emails if email.endswith("@" + domain)]


async def known_sender(session, sender: str) -> bool:
    return bool(await sender_customer_ids(session, sender))


async def sender_unproven(session, order_id) -> bool:
    """The mail server could not prove the From address of this order's email (saved in the audit entry of its receipt)."""
    received = await session.scalar(select(AuditLog.after).where(
        AuditLog.entity == "orders", AuditLog.entity_id == str(order_id), AuditLog.action == "receive").limit(1))
    return bool(received and received.get("sender_unproven"))


@dataclass(frozen=True)
class EmailMetadata:
    message_id: str
    sender: str
    subject: str
    body: str
    demo_data: bytes | None = None
    # For the free checks only: the mail server's headers (lower-case names), links, and refused unsafe files.
    headers: dict[str, str] = field(default_factory=dict)
    has_link: bool = False
    dangers: tuple[str, ...] = ()
    # False when the mail server says the From address is not proven: a known customer's name is then not trusted.
    verified: bool = True


def document_path(stored_path: str) -> Path:
    root = Path(settings.document_storage_path).resolve()
    candidate = (root / stored_path).resolve()
    if not candidate.is_relative_to(root):
        raise ValueError("Document path is outside document storage")
    return candidate


def write_attachment(path: Path, content: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    output = path.open("xb")
    try:
        with output:
            output.write(content)
    except OSError:
        path.unlink(missing_ok=True)
        raise


async def store_documents(
    attachments: list[Attachment],
    *,
    email: EmailMetadata | None = None,
    user: User | None = None,
    checked: bool = False,
) -> list[Order]:
    """`checked`: the PO filter, or a person who said "this is a PO", already chose these files."""
    if not attachments:
        return []
    if email is not None and not checked:
        from app.agents.order.po_filter import is_po_email

        if not await asyncio.to_thread(is_po_email, email, attachments):
            logger.info("Email %s is not a purchase order; left in the mailbox digest", email.message_id)
            return []
    for attachment in attachments:
        if attachment.suffix not in DOCUMENT_TYPES and (email is None or attachment.suffix != ".txt"):
            raise ValueError(f"Unsupported PO file type: {attachment.suffix}")
        if not attachment.content or len(attachment.content) > MAX_DOCUMENT_BYTES:
            raise ValueError("PO files must be non-empty and no larger than 20 MB")

    orders, created_paths = [], []
    try:
        async with session_scope() as session:
            if email is not None:
                await session.execute(
                    text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
                    {"key": f"order.email:{email.message_id}"},
                )
                orders = list(
                    await session.scalars(
                        select(Order)
                        .join(SourceDocument, SourceDocument.id == Order.source_document_id)
                        .where(SourceDocument.email_message_id == email.message_id)
                        .order_by(SourceDocument.created_at, SourceDocument.id)
                    )
                )
            # Unknown senders are stored but not read by the AI until sales releases them.
            trusted = email is None or email.verified and await known_sender(session, email.sender)
            if not orders:
                year = datetime.now(UTC).astimezone(ZoneInfo(settings.app_timezone)).year
                receipt_users = [
                    *await alert_users(session, "approvals.decide"),
                    *await alert_users(session, "orders.review"),
                ]
                for attachment in attachments:
                    document_id, order_id = uuid4(), uuid4()
                    stored_path = f"{document_id.hex}{attachment.suffix}"
                    path = document_path(stored_path)
                    await asyncio.to_thread(write_attachment, path, attachment.content)
                    created_paths.append(path)
                    if email and email.demo_data and settings.is_demo and len(attachments) == 1:
                        sidecar = document_path(f"{stored_path}.demo.json")
                        await asyncio.to_thread(write_attachment, sidecar, email.demo_data)
                        created_paths.append(sidecar)
                    document = SourceDocument(
                        id=document_id,
                        file_path=stored_path,
                        file_content=attachment.content,
                        file_name=Path(attachment.filename.replace("\\", "/")).name[:300],
                        mime_type=DOCUMENT_TYPES.get(attachment.suffix, "text/plain"),
                        email_message_id=email.message_id if email else None,
                        email_from=email.sender if email else None,
                        email_subject=email.subject if email else None,
                        email_body=email.body if email else None,
                        uploaded_by=user.id if user else None,
                    )
                    session.add(document)
                    await session.flush()
                    order = Order(
                        id=order_id,
                        order_number=await next_order_number(session, year),
                        source_document_id=document_id,
                        status="RECEIVED" if trusted else "SENDER_REVIEW",
                    )
                    session.add(order)
                    await session.flush()  # the next attachment's number sees this one
                    orders.append(order)
                    notify(
                        session, receipt_users, "po_receipt", f"Purchase order received for {order.order_number}",
                        "The PO chat will open once the purchase order is identified." if trusted
                        else "The sender needs review before the purchase order can be identified.",
                        f"/orders/{order.id}",
                    )
                    if trusted:
                        await stage_event(
                            session,
                            order_id,
                            "event.order.received",
                            from_agent="order",
                            document_id=document_id,
                        )
                    await write_audit(
                        session,
                        user or "order",
                        "receive",
                        "orders",
                        order_id,
                        None,
                        {"status": order.status, "document_id": str(document_id)}
                        | ({} if email is None or email.verified else {"sender_unproven": True}),
                    )
                if not trusted:
                    notify(
                        session,
                        await alert_users(session, "orders.review"),
                        "sender_review",
                        f"PO email from an unknown sender: {email.sender[:120]}" if email.verified
                        else f"PO email from an address that is not proven: {email.sender[:120]}",
                        "Check it and release it for reading, or cancel it." if email.verified else
                        "Someone may be using this name. Phone the customer on a number you know before you release it.",
                        "/orders",
                    )
    except Exception:
        for path in created_paths:
            try:
                await asyncio.to_thread(path.unlink, missing_ok=True)
            except OSError:
                logger.exception("Could not clean up an incomplete PO intake file")
        raise

    for order in orders:
        await flush_events(order.id, retry=user is not None)
    return orders
