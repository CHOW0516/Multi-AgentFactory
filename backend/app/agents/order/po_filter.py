"""Free first check (no AI) on an incoming email: could it be a purchase order at all?

Only emails that pass become orders. The order agent then double-checks: if it finds no PO number and
no line items, the order moves to NOT_PO instead of PO review. Skipped emails stay in the daily digest."""

import re

from app.agents.order.intake import Attachment, EmailMetadata, address_of

REPLY_SUBJECT = re.compile(r'^\s*(?:re|aw|sv):', re.IGNORECASE)
QUOTED_REPLY = re.compile(r'^On .+ wrote:\s*$', re.IGNORECASE | re.MULTILINE)
# Senders that are machines, not customers (Google, banks, shops, newsletters).
AUTOMATED_SENDER = re.compile(
    r"^(?:no[-_.]?reply|do[-_.]?not[-_.]?reply|mailer-daemon|postmaster|notifications?|notify|newsletters?|"
    r"news|marketing|promotions?|bounces?|alerts?|accounts?-?noreply)(?:[-_.+][^@]*)?@",
    re.IGNORECASE,
)
PO_WORDS = re.compile(
    r"\bpurchase\s*orders?\b|\bP\.?\s?O\.?\s*(?:(?:no|number|num)(?:\b|(?=\d))|#|:)|\bPO[\s#:_-]*\d"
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
    if address_of(email.sender) in {"notifications@github.com", "noreply@github.com"}:
        return False
    documents = [attachment for attachment in attachments if document_like(attachment)]
    text = " ".join([email.subject or "", (email.body or "")[:BODY_CHARS], *(item.filename for item in documents)])
    if PO_WORDS.search(text):
        return True
    return bool(documents) and not AUTOMATED_SENDER.match(address_of(email.sender))


def gmail_po_attachments(email: EmailMetadata, attachments: list[Attachment]) -> list[Attachment]:
    """Prefer PO documents over supporting files and ignore inherited reply headers."""
    from app.agents.order.extraction import pdf_text
    from app.agents.order.replies import without_quoted_lines

    body = QUOTED_REPLY.split(email.body or "", maxsplit=1)[0]
    body = without_quoted_lines(body)[:BODY_CHARS]
    subject = "" if REPLY_SUBJECT.match(email.subject or "") else email.subject or ""
    has_po_text = bool(PO_WORDS.search(f"{subject} {body}"))
    confirmed, ambiguous, unmarked_pdfs = [], [], []
    for attachment in attachments:
        if not document_like(attachment):
            continue
        if PO_WORDS.search(attachment.filename):
            confirmed.append(attachment)
            continue
        if attachment.suffix == ".pdf":
            text = pdf_text(attachment.content)
            if PO_WORDS.search(text):
                confirmed.append(attachment)
                continue
            if text.strip():
                unmarked_pdfs.append(attachment)
                continue
        ambiguous.append(attachment)
    if confirmed:
        return confirmed
    if has_po_text:
        return ambiguous or unmarked_pdfs or [item for item in attachments if item.filename == "email-body.txt"]
    if REPLY_SUBJECT.match(email.subject or "") or AUTOMATED_SENDER.match(address_of(email.sender)):
        return []
    return ambiguous
