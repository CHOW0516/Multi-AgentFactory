"""MIME is untrusted data. No HTML execution or filename-based type trust."""
from email import policy
from email.parser import BytesParser
from html.parser import HTMLParser
from io import BytesIO
from zipfile import BadZipFile, ZipFile

from app.agents.order.intake import MAX_DOCUMENT_BYTES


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
    return ''.join(parser.parts).strip()


def html_body(raw):
    message = BytesParser(policy=policy.default).parsebytes(raw)
    body = message.get_body(preferencelist=('html',))
    return plain_html(body.get_content()) if body is not None else ''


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
                return ('[Content_Types].xml' in names and required in names and len(files) <= 2000
                        and sum(item.file_size for item in files) <= 100 * 1024 * 1024)
        except (BadZipFile, OSError):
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
        except (OSError, ValueError, Image.DecompressionBombError):
            return False
    return False
