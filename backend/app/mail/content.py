"""MIME is untrusted data. No HTML execution or filename-based type trust.

The file checks look for known dangerous features only. This is not an antivirus."""
import re
from email.parser import BytesHeaderParser, BytesParser
from email.policy import EmailPolicy
from html.parser import HTMLParser
from io import BytesIO
from zipfile import BadZipFile, ZipFile

from app.agents.order.intake import MAX_DOCUMENT_BYTES

PROGRAM_TYPES = frozenset(
    '.exe .scr .com .pif .cpl .msi .msix .bat .cmd .ps1 .vbs .vbe .js .jse .wsf .wsh .hta .jar .lnk .reg .dll .apk .sh .app '
    '.iso .img .vhd .chm .xll .one'.split())
MACRO_TYPES = frozenset('.docm .dotm .xlsm .xltm .xlam .pptm .ppam'.split())
WEB_TYPES = frozenset(('.html', '.htm', '.shtml', '.xhtml', '.mht', '.svg'))
PDF_OBJECT_LIMIT = 10_000
# How much bigger the file may get when unpacked. Its text (XML) grows, its pictures hardly do. Reading Word text
# needs about 16 times the unpacked size in memory.
MAX_GROWTH = {'.docx': 12 * 1024 * 1024, '.xlsx': 30 * 1024 * 1024}
# Data files that standard e-order PDFs (Order-X, Factur-X) carry inside.
EMBEDDED_DATA = ('.xml', '.csv', '.txt', '.json')

MAX_HEADER_CHARS = 5000  # the standard parser needs minutes for a header of 100 KB
UNREADABLE = '(This email is damaged and could not be read here. Open it in the mailbox.)'
TOO_BIG = '(This email is too big to read here. Open it in the mailbox.)'


class SafeHeaders(EmailPolicy):
    """The standard parser raises on some broken headers. One such email must not stop the whole mailbox."""

    def header_fetch_parse(self, name, value):
        try:
            return super().header_fetch_parse(name, value[:MAX_HEADER_CHARS])
        except Exception:
            if name.lower().startswith('content-'):
                return self.header_factory(name, '')
            return self.header_factory('x-' + name, ''.join(value[:MAX_HEADER_CHARS].splitlines()))


def clean_text(value) -> str:
    """Text that PostgreSQL can store: no null characters and no half characters."""
    return str(value).replace('\x00', '').encode('utf-8', 'replace').decode('utf-8')


def parse_email(raw, note=None):
    """`note`: the body cannot be read, so keep only who wrote and the subject, with this note as the text."""
    if note is None:
        return BytesParser(policy=SafeHeaders()).parsebytes(raw)
    message = BytesHeaderParser(policy=SafeHeaders()).parsebytes(raw)
    for name in ('Content-Type', 'Content-Transfer-Encoding', 'Content-Disposition'):
        del message[name]
    message.set_payload(note)
    return message


def part_text(part) -> str:
    try:
        return clean_text(part.get_content())
    except (LookupError, ValueError):  # a character set that does not exist
        return clean_text((part.get_payload(decode=True) or b'').decode('utf-8', 'replace'))


def body_text(message) -> str:
    """What the sender wrote: plain text, else the HTML without its code, else the email that was forwarded as a file."""
    for kind in ('plain', 'html'):
        part = message.get_body(preferencelist=(kind,))
        body = part_text(part) if part is not None else ''
        body = plain_html(body) if kind == 'html' else body
        if body.strip():
            return body
    for part in message.walk():
        if part.get_content_type() == 'message/rfc822' and part.is_multipart():
            inner = part.get_payload(0)
            head = '\n'.join(f'{name}: {clean_text(inner.get(name, ""))[:500]}' for name in ('From', 'Subject'))
            return f'{head}\n\n{body_text(inner)}'
    payload = message.get_payload()
    return clean_text(payload) if message.get_content_maintype() == 'multipart' and isinstance(payload, str) else ''


class PlainText(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts, self.hidden = [], 0

    def handle_starttag(self, tag, attrs):
        if tag in ('script', 'style'):
            self.hidden += 1
        if tag in ('br', 'p', 'div', 'tr', 'li'):
            self.parts.append('\n')

    def handle_endtag(self, tag):
        if tag in ('script', 'style'):
            self.hidden = max(0, self.hidden - 1)

    def handle_data(self, data):
        if not self.hidden:
            self.parts.append(data)


def plain_html(value):
    parser = PlainText()
    parser.feed(value)
    parser.close()
    return ''.join(parser.parts).strip()


def pdf_danger(content):
    from pypdf import PdfReader
    from pypdf.generic import ArrayObject, DictionaryObject, IndirectObject

    try:
        # Walk the objects the PDF really uses, so names hidden in compressed objects are found too.
        queue, seen = [PdfReader(BytesIO(content)).trailer.get('/Root')], set()
        for _ in range(PDF_OBJECT_LIMIT):
            if not queue:
                return None
            item = queue.pop()
            if isinstance(item, IndirectObject):
                if item.idnum in seen:
                    continue
                seen.add(item.idnum)
                item = item.get_object()
            if isinstance(item, DictionaryObject):
                if '/JS' in item or item.get('/S') in ('/JavaScript', '/Launch'):
                    return 'PDF that runs a script or program'
                if '/EF' in item and not str(item.get('/UF') or item.get('/F') or '').lower().endswith(EMBEDDED_DATA):
                    return 'PDF with another file hidden inside'
                queue.extend(value for key, value in item.items() if key not in ('/Parent', '/P', '/StructTreeRoot'))
            elif isinstance(item, ArrayObject):
                queue.extend(item)
    except Exception:  # damaged or encrypted: fall back to the visible names
        pass
    return 'PDF that runs a script or program' if re.search(rb'/(?:JavaScript|JS|Launch)\b', content) else None


def office_danger(content):
    try:
        with ZipFile(BytesIO(content)) as archive:
            names = [name.lower() for name in archive.namelist()[:5000]]
            if any(name.endswith('vbaproject.bin') or '/activex/' in name for name in names):
                return 'Office file with macros'
            if 'word/_rels/settings.xml.rels' in names:
                with archive.open('word/_rels/settings.xml.rels') as part:
                    links = part.read(64 * 1024)
                # A template on the sender's own disk is normal; one on a server is loaded when the file opens.
                if b'attachedTemplate' in links and re.search(rb'Target="(?:https?:|\\\\)', links):
                    return 'Office file that loads a remote template'
    except (BadZipFile, OSError, KeyError, ValueError, RuntimeError, NotImplementedError):
        return None  # signature_ok refuses it
    return None


def danger(attachment):
    """Why this file must not reach a person or the AI, or None. The file is never opened or run."""
    content, suffix = attachment.content, attachment.suffix.strip()
    if (suffix in PROGRAM_TYPES or '\u202e' in attachment.filename
            or content.startswith((b'MZ', b'\x7fELF', b'#!'))):
        return 'program or script'
    if suffix in MACRO_TYPES:
        return 'Office file with macros'
    if suffix in WEB_TYPES:
        return 'web page file'
    if suffix == '.pdf':
        return pdf_danger(content)
    return office_danger(content) if suffix in ('.docx', '.xlsx') else None


def signature_ok(attachment):
    content, suffix = attachment.content, attachment.suffix
    if not content or len(content) > MAX_DOCUMENT_BYTES:
        return False
    if suffix == '.pdf':
        return content.startswith(b'%PDF-')
    if suffix in ('.docx', '.xlsx'):
        try:
            with ZipFile(BytesIO(content)) as archive:
                files = archive.infolist()
                names = set(archive.namelist())
                required = 'word/document.xml' if suffix == '.docx' else 'xl/workbook.xml'
                grown = sum(max(0, item.file_size - item.compress_size) for item in files)
                return ('[Content_Types].xml' in names and required in names and len(files) <= 2000
                        and sum(item.file_size for item in files) <= 100 * 1024 * 1024 and grown <= MAX_GROWTH[suffix])
        except (BadZipFile, OSError, ValueError, NotImplementedError):
            return False
    formats = {'.png': 'PNG', '.jpg': 'JPEG', '.jpeg': 'JPEG', '.gif': 'GIF',
               '.webp': 'WEBP', '.tif': 'TIFF', '.tiff': 'TIFF'}
    if suffix in formats:
        from PIL import Image

        try:
            with Image.open(BytesIO(content)) as image:
                valid = image.format == formats[suffix] and image.width * image.height <= 50_000_000
                image.verify()
                return valid
        except Exception:  # Pillow raises many kinds of errors for damaged pictures, SyntaxError too
            return False
    return False
