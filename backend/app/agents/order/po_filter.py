"""Free check (no AI) on an incoming email: does it carry a purchase order?

The words "PO" or "purchase order" never decide alone. An order needs evidence: a file that reads like a
PO, a scan that only the AI can read, or an email text with a PO number or items and quantities.
The order agent then double-checks: if it finds no PO number and no line items, the order moves to NOT_PO
instead of PO review. An email without a PO still shows in Factory Mail (see app/mail/screening.py)."""

import re
from dataclasses import dataclass
from io import BytesIO

from app.agents.order.intake import Attachment, EmailMetadata, address_of

REPLY_SUBJECT = re.compile(r"^\s*(?:re|aw|sv|bls|balas|回复|回覆|答复)\s*[:：]", re.IGNORECASE)
FORWARD_SUBJECT = re.compile(r"^\s*(?:fwd?|wg|转发|轉寄)\s*[:：]", re.IGNORECASE)
# Where the older email starts in a reply. Every repeat is bounded, so a hostile body cannot make these slow.
QUOTED_REPLY = re.compile(
    r"^On [^\n]{5,200}\n?[^\n]{0,100}wrote:[ \t]*$|^Pada [^\n]{5,200}menulis:|^在[^\n]{5,200}写道[:：]"
    r"|^-{2,10} ?Original Message ?-{2,10}|^From: [^\n]{1,200}\n(?:Sent|Date): ",
    re.IGNORECASE | re.MULTILINE,
)
# Senders that are machines, not customers (Google, banks, shops, newsletters).
AUTOMATED_SENDER = re.compile(
    r"^(?:no[-_.]?reply|do[-_.]?not[-_.]?reply|mailer-daemon|postmaster|notifications?|notify|newsletters?|"
    r"news|marketing|promotions?|bounces?|alerts?|accounts?-?noreply)(?:[-_.+][^@]*)?@",
    re.IGNORECASE,
)
PO_WORDS = re.compile(
    r"\bpurchase\s{0,5}orders?\b|(?<![a-z0-9])P\.?\s?O\.?\s{0,5}(?:(?:no|number|num)(?:\b|(?=\d))|#|:)"
    r"|(?<![a-z0-9])PO[\s#:_-]{0,5}\d|采购订单|采购单|採購單|采购訂單|採購訂單|訂购单|订购单|訂購單|pesanan\s{1,5}(?:belian|pembelian)",
    re.IGNORECASE,
)
MONTH = r"(?:jan|feb|mar|mac|apr|may|mei|jun|jul|aug|ogos|sep|oct|okt|nov|dec|dis)[a-z]{0,6}"
DATE = rf"(?:\d{{1,4}}[-/.]\d{{1,2}}[-/.]\d{{1,4}}|\d{{1,2}}(?:st|nd|rd|th)?[ -]?{MONTH}|{MONTH} \d{{1,2}}|\d{{1,2}} ?月)"
SIGNALS = {name: re.compile(pattern, re.IGNORECASE) for name, pattern in {
    "po": PO_WORDS.pattern,
    # A PO label with a value that has a digit, on one line: "PO No: 7788", "Purchase Order ACME-12".
    "number": r"(?:purchase[ \t]{0,5}order|(?<![a-z0-9])p\.?[ \t]?o\.?|采购订单|采购单|採購訂單|订购单|訂購單|订单|訂單"
              r"|pesanan(?:[ \t]{1,5}(?:belian|pembelian))?)[ \t]{0,10}(?:no|number|num|nombor|号码|编号|編號|号|號)?"
              r"[ \t.:：#_-]{0,15}(?=[a-z0-9/_.-]{0,20}\d)[a-z0-9]",
    "quantity": r"\b(?:qty|quantity|kuantiti)\b[ \t.:：=]{0,10}\d|(?:数量|數量)[ \t:：]{0,10}\d"
                r"|\b\d[\d,.]{0,12} {0,3}(?:pcs?|pce|pieces?|units?|nos|ea|sets?|keping|biji|buah|helai|batang)\b"
                r"|\d {0,3}(?:件|个|個|只|隻|套|支|片|块|根)"
                r"|\b\d{1,6} {0,2}x {1,2}[a-z]{3}"
                # A table: the heading, with numbers on one of the next lines.
                r"|(?:\b(?:qty|quantity|kuantiti)\b|数量|數量)[^\n]{0,200}\n(?:[^\n\d]{0,200}\n)?[^\n]{0,200}\d",
    "item": r"\bpart {0,3}(?:no|number|num|#)|\bp/n\b|\bitem (?:code|no|description)|\b(?:drawing|dwg|material)\b"
            r"|\b(?:sus ?\d{3}|s45c|skd ?11|al ?6061|al ?7075|a36|mild steel|stainless|alumini?um)\b"
            r"|\b(?:brackets?|shafts?|flanges?|plates?|housings?|bush(?:ing|es)?|gears?|pins?|couplings?|blocks?)\b"
            r"|图号|圖號|料号|料號|零件|物料|品名|规格|支架|法兰|轴|齿轮|\b(?:bahagian|bahan|lukisan|pendakap|aci|plat|keluli)\b",
    "price": r"(?:\b(?:rm|usd|sgd|myr|cny|rmb|eur)|[$¥€£]) {0,2}\d|\bunit price\b|单价|單價|单价|\bharga seunit\b",
    "date": rf"(?:\b(?:due|deliver\w{{0,5}}|ship\w{{0,5}}|required|need(?:ed)?|by|tarikh|hantar|penghantaran|sebelum)\b"
            rf"|交货|交貨|交期)[^\n]{{0,40}}{DATE}",
    "party": r"\b(?:bill|ship|deliver) to\b|\b(?:vendor|supplier|buyer|purchaser|pembekal|pembeli)\b|供应商|收货|买方"
             r"|\bpayment terms\b",
    "intent": r"\bplease (?:supply|proceed|produce|process|arrange|manufacture)\b"
              r"|\bwe (?:would like to|wish to|want to|hereby) (?:place|order)\b|\bplace (?:an?|this|the|our) order\b"
              r"|请(?:安排|生产|供货|按)|订购|下单|\bsila (?:bekalkan|buat|proses|sediakan)\b"
              r"|\b(?:nak|ingin|mahu) (?:order|tempah|pesan)\b",
}.items()}
DETAILS = {"quantity", "item", "price", "date", "party"}
ORDER_WORDS = re.compile(r"\border\b|订单|訂單|订购|\b(?:pesanan|tempahan)\b", re.IGNORECASE)
# About an order that exists already: shown to sales, never a new order.
PROBLEM = re.compile(
    r"\b(?:reject\w{0,4}|defect\w{0,4}|damaged?|complain\w{0,4}|scratch\w{0,4}|wrong|where is|rosak|aduan|calar)\b"
    r"|投诉|投訴|不良|损坏|划痕", re.IGNORECASE)
FOLLOW_UP = re.compile(
    PROBLEM.pattern + r"|\b(?:status|change|postpone|reschedule|cancel\w{0,6}|delay\w{0,3}|overdue|tukar|tangguh|batal|bila)\b"
    r"|取消|推迟|改期|改到|什么时候", re.IGNORECASE)
ENQUIRY = re.compile(
    r"\b(?:rfq|quot(?:e|es|ation|ations)|enquir\w{1,3}|inquir\w{1,3}|sebut ?harga|pertanyaan)\b|询价|詢價|报价|報價", re.IGNORECASE)
PO_TITLE = re.compile(r"purchase\s{0,5}order|采购订单|采购单|採購訂單|订购单|訂購單|pesanan\s{1,5}(?:belian|pembelian)", re.IGNORECASE)
OTHER_TITLE = re.compile(
    r"\binvoice\b(?! (?:to|address))|\b(?:invois|quotation|statement of account|delivery (?:order|note)|packing (?:list|slip)"
    r"|(?:official )?receipt|resit|pay ?slip|resume|curriculum vitae|sebut ?harga|nota hantaran)\b"
    r"|报价单|询价单|发票|送货单|对账单", re.IGNORECASE)
PO_WORD = re.compile(r"\bPO\b")
# Words that only introduce a picture, or say nothing.
SCAN_WORDS = frozenset(
    "scan scans scanned image images img picture photo photos pic document documents doc file files attached attachment "
    "see please pls find here is the my our a new this for and from sent with hi hello dear sir madam thanks thank you "
    "regards best iphone android camscanner whatsapp jpg jpeg png pdf 附件 扫描 图片 你好 谢谢 lampiran gambar sila lihat".split())
IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".gif", ".webp"}
BODY_FILE = "email-body.txt"
# Logos and icons in signatures are small; a scanned PO page is not.
MIN_IMAGE_BYTES = 50_000
BODY_CHARS = 20_000
# Limits for reading a file here. The order agent reads the whole file later.
MAX_PAGES = 5
MAX_PAGE_BYTES = 1_500_000  # drawing commands of those pages together; a printed PO page has 5 to 100 KB
MAX_PAGE_WORDS = 10_000  # pypdf may put up to 10,000 spaces before each piece of text
MAX_FONT_BYTES = 5_000_000
MAX_ROWS = 300
# A file with less text than this says too little to be weighed ("Test PO").
MIN_TEXT_CHARS = 80
SCAN_PIXELS = 300_000


@dataclass(frozen=True)
class PoCheck:
    files: list[Attachment]  # read these as purchase orders; empty means no order
    words: str  # everything the sender wrote, in the email and in readable files
    unread: bool  # there is a file only the AI or a person can read (a scan or a photo)


def signals(text: str) -> set[str]:
    return {name for name, pattern in SIGNALS.items() if pattern.search(text)}


def document_like(attachment: Attachment) -> bool:
    if attachment.filename == BODY_FILE:
        return False
    if attachment.suffix in IMAGE_SUFFIXES:
        return len(attachment.content) >= MIN_IMAGE_BYTES or page_sized(attachment.content)
    return True


def page_sized(content: bytes) -> bool:
    """A clean black-and-white scan is a small file, but it has the size and shape of a page. A logo or banner does not."""
    from PIL import Image

    try:
        with Image.open(BytesIO(content)) as image:  # reads the header only
            width, height = image.size
    except Exception:  # not a picture after all
        return False
    return width * height >= SCAN_PIXELS and max(width, height) <= 2 * min(width, height)


def own_text(email: EmailMetadata, body: str | None = None) -> str:
    """The subject and what this sender wrote. A reply's older text is left out; a forwarded email is kept."""
    from app.agents.order.replies import without_quoted_lines

    subject, body = email.subject or "", (body or email.body or "")[:BODY_CHARS]
    if FORWARD_SUBJECT.match(subject):
        return subject + "\n" + re.sub(r"^[> ]{1,10}", "", body, flags=re.MULTILINE)
    body = without_quoted_lines(QUOTED_REPLY.split(body, maxsplit=1)[0])
    return body if REPLY_SUBJECT.match(subject) else f"{subject}\n{body}"


class PdfTooHeavy(ValueError):
    """The text layer unpacks to more than we read. Such a PDF is treated as a scan."""


def font_bytes(page) -> int:
    """Unpacked size of the tables that turn the page's glyphs into characters."""
    resources = page.get("/Resources")
    fonts = resources.get_object().get("/Font") if resources is not None else None
    total = 0
    for font in (fonts.get_object() if fonts else {}).values():
        table = font.get_object().get("/ToUnicode")
        table = table.get_object() if table is not None else None
        total += len(table.get_data()) if hasattr(table, "get_data") else 0
        if total > MAX_FONT_BYTES:
            break
    return total


def page_texts(pages, limit: int):
    """Yield (page, its text). pypdf needs about 3 seconds and 100 MB of memory for each MB of drawing commands, and
    1 MB fits in a file of 3 KB, so the unpacked size is checked before a page is read."""
    total = 0
    for page in pages:
        contents, words = page.get("/Contents"), 0
        contents = contents.get_object() if contents is not None else []
        for part in contents if isinstance(contents, list) else [contents]:
            data = part.get_object().get_data()
            total += len(data)
            words += sum(data.count(operator) for operator in (b"Tj", b"TJ", b"'", b'"'))
            if total > limit or words > MAX_PAGE_WORDS:
                raise PdfTooHeavy(f"more than {limit} bytes of drawing commands")
        if font_bytes(page) > MAX_FONT_BYTES:
            raise PdfTooHeavy("too many characters in the fonts")
        yield page, page.extract_text(extraction_mode="layout") or ""


def read_pdf(content: bytes) -> tuple[str, bool, bool]:
    """(text, has a scanned page, is blank) of the first pages."""
    from pypdf import PdfReader

    texts, scan, drawn = [], False, False
    for page, page_text in page_texts(PdfReader(BytesIO(content)).pages[:MAX_PAGES], MAX_PAGE_BYTES):
        texts.append(page_text)
        objects = (page.get("/Resources") or {}).get_object().get("/XObject")
        for item in (objects.get_object() if objects else {}).values():
            image = item.get_object()
            drawn = True
            if image.get("/Subtype") == "/Image":
                scan = scan or int(image.get("/Width", 0)) * int(image.get("/Height", 0)) >= SCAN_PIXELS
        contents = page.get_contents()
        # Text drawn as outlines has no text layer, but its page has a lot of drawing commands.
        drawn = drawn or contents is not None and len(contents.get_data()) > 300
    text = "\n".join(texts).strip()
    return text, scan, not text and not drawn


def read_file(attachment: Attachment) -> tuple[str, str]:
    """("text" | "scan" | "blank", its text). A file that cannot be read counts as a scan: the AI still tries it."""
    content, suffix = attachment.content, attachment.suffix
    try:
        if suffix == ".pdf":
            text, scan, blank = read_pdf(content)
            if blank:
                return "blank", ""
            return ("scan", text) if not text or scan and len(text) < MIN_TEXT_CHARS else ("text", text)
        if suffix == ".docx":
            from docx import Document
            from docx.table import Table

            document, lines = Document(BytesIO(content)), []
            for element in document.iter_inner_content():
                if isinstance(element, Table):
                    lines.extend("\t".join(cell.text for cell in row.cells) for row in element.rows[:MAX_ROWS])
                else:
                    lines.append(element.text)
                if len(lines) > MAX_ROWS:
                    break
            text = "\n".join(lines).strip()
            return ("text", text) if text else ("scan" if len(document.inline_shapes) else "blank", "")
        if suffix == ".xlsx":
            from openpyxl import load_workbook

            book = load_workbook(BytesIO(content), read_only=True, data_only=True)
            try:
                lines = ["\t".join(str(value) for value in row if value is not None)
                         for sheet in book.worksheets[:MAX_PAGES]
                         for row in sheet.iter_rows(values_only=True, max_row=MAX_ROWS, max_col=50)]
            finally:
                book.close()
            text = "\n".join(line for line in lines if line).strip()
            return ("text", text) if text else ("blank", "")
        if suffix in IMAGE_SUFFIXES or suffix in (".tif", ".tiff"):
            from PIL import Image

            with Image.open(BytesIO(content)) as image:
                darkest, lightest = image.convert("L").resize((200, 200)).getextrema()
                pages = getattr(image, "n_frames", 1)
            return ("blank" if pages == 1 and lightest - darkest < 8 else "scan"), ""
    except Exception:  # damaged, encrypted or over a parser limit
        return "scan", ""
    return "scan", ""


def order_in_file(text: str) -> bool:
    title, other = PO_TITLE.search(text[:1500]), OTHER_TITLE.search(text[:1500])
    # An invoice also prints "Purchase order 4471". The title that comes first says what the file is.
    if other and (title is None or other.start() < title.start()):
        return False
    found = signals(text)
    details = found & DETAILS
    if "number" in found:
        return bool(details)
    return "quantity" in found and len(details) >= (2 if "po" in found else 4)


def order_in_text(text: str) -> bool:
    found = signals(text)
    # A full order may also say "please advise the status"; a question about an old order gives no price.
    if PROBLEM.search(text) or FOLLOW_UP.search(text) and not {"number", "quantity", "price"} <= found:
        return False
    if "number" in found:
        return "quantity" in found or "intent" in found
    return ("quantity" in found and bool(found & {"item", "price"}) and bool(found & {"po", "intent"})
            and not ENQUIRY.search(text))


def check_po(email: EmailMetadata, attachments: list[Attachment]) -> PoCheck:
    body_file = next((item for item in attachments if item.filename == BODY_FILE), None)
    typed = email.body or (body_file.content.decode("utf-8", "replace") if body_file else "")
    text = own_text(email, typed)
    documents = [(item, *read_file(item)) for item in attachments if document_like(item)]
    words = "\n".join([text, *(content[:BODY_CHARS] for _, _, content in documents)])
    unread = any(kind == "scan" for _, kind, _ in documents)

    def result(files):
        return PoCheck(files, words, unread)

    if address_of(email.sender) in {"notifications@github.com", "noreply@github.com"}:
        return result([])
    found, problem = signals(text), PROBLEM.search(text)

    def named(item, kind, content):  # "PO-4471.jpg", or a file in a language or layout the rules cannot read
        return not problem and bool(PO_WORDS.search(item.filename)) and (
            kind == "scan" or kind == "text" and len(content) >= MIN_TEXT_CHARS and not OTHER_TITLE.search(content[:1500]))

    files = [item for item, kind, content in documents
             if kind != "blank" and order_in_file(content) or named(item, kind, content)]
    if files:
        return result(files)
    scans = [item for item, kind, _ in documents if kind == "scan"]
    if not problem and (found & {"po", "number", "intent"} or ORDER_WORDS.search(text)):
        files = scans or [
            item for item, kind, content in documents
            if kind == "text" and len(content) >= MIN_TEXT_CHARS and not OTHER_TITLE.search(content[:1500])
            and (found & {"number"} or found & {"po"} and signals(content) & (DETAILS - {"party"}))]
        if files:
            return result(files)
    if order_in_text(text):
        return result([body_file or Attachment(BODY_FILE, typed.encode())])
    if REPLY_SUBJECT.match(email.subject or "") or AUTOMATED_SENDER.match(address_of(email.sender)):
        return result([])
    if problem or ENQUIRY.search(text) or OTHER_TITLE.search(text):
        return result([])
    # A person sent a scan and did not say what it is. A picture next to a real message is a photo or a logo.
    silent = PO_WORD.search(text) or all(
        word in SCAN_WORDS or any(char.isdigit() for char in word) for word in re.findall(r"[^\W_]+", text.casefold()))
    return result([item for item in scans if silent or item.suffix not in IMAGE_SUFFIXES])


def is_po_email(email: EmailMetadata, attachments: list[Attachment]) -> bool:
    return bool(check_po(email, attachments).files)


def gmail_po_attachments(email: EmailMetadata, attachments: list[Attachment]) -> list[Attachment]:
    """The files to read as purchase orders, without supporting files such as an agenda or an invoice."""
    return check_po(email, attachments).files
