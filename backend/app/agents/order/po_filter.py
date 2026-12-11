"""Free first check (no AI) on an incoming email: could it be a purchase order at all?

Only emails that pass become orders. The order agent then double-checks: if it finds no PO number and
no line items, the order moves to NOT_PO instead of PO review. Skipped emails stay in the daily digest."""

import re

from app.agents.order.intake import Attachment, EmailMetadata, address_of

# Senders that are machines, not customers (Google, banks, shops, newsletters).
AUTOMATED_SENDER = re.compile(
    r"^(?:no[-_.]?reply|do[-_.]?not[-_.]?reply|mailer-daemon|postmaster|notifications?|notify|newsletters?|"
    r"news|marketing|promotions?|bounces?|alerts?|accounts?-?noreply)(?:[-_.+][^@]*)?@",
    re.IGNORECASE,
)
PO_WORDS = re.compile(
    r"purchase\s*order|\bP\.?\s?O\.?\s*(?:no\.?|number|num|#|:)|\bPO[\s#:_-]*\d"
    r"|采购订单|采購訂單|订购单|訂購單|pesanan\s+belian",
    re.IGNORECASE,
)
IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".gif", ".webp"}
# Logos and icons in signatures are small; a scanned PO page is not.
MIN_IMAGE_BYTES = 50_000
BODY_CHARS = 20_000


def document_like(attachment: Attachment) -> bool:
    if attachment.filename == "email-body.txt":
        return False
    if attachment.suffix in IMAGE_SUFFIXES:
        return len(attachment.content) >= MIN_IMAGE_BYTES
    return True


def is_po_email(email: EmailMetadata, attachments: list[Attachment]) -> bool:
    documents = [attachment for attachment in attachments if document_like(attachment)]
    text = " ".join([email.subject or "", (email.body or "")[:BODY_CHARS], *(item.filename for item in documents)])
    if PO_WORDS.search(text):
        return True
    return bool(documents) and not AUTOMATED_SENDER.match(address_of(email.sender))
