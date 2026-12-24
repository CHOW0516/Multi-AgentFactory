"""Damaged and hostile emails and files: one of them must never stop the mailbox, fill the memory or fool sales."""
import asyncio
import base64
import zlib
from datetime import UTC, datetime, timedelta
from io import BytesIO
from struct import pack
from types import SimpleNamespace
from uuid import uuid4
from zipfile import ZIP_DEFLATED, ZipFile

import httpx
import pytest
from fastapi import HTTPException
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, NameObject
from sqlalchemy import select

from app.agents.order import mail, replies
from app.agents.order.extraction import parse_date, pdf_text
from app.agents.order.intake import Attachment
from app.agents.order.po_filter import read_file
from app.api import quotations
from app.mail import sync
from app.mail.content import TOO_BIG, UNREADABLE, danger, signature_ok
from app.models import CustomerReply, Notification, Order
from app.models.mail import InboundMessage
from app.schemas.api import QuotationIn
from tests.mail.test_sync import message

HEAD = b'From: Buyer <buyer@example.invalid>\r\nMessage-ID: <m@example.invalid>\r\n'
TEXT = 'Can you make 50 brackets?'


def both(plain, html):
    return (HEAD + b'Subject: Hi\r\nContent-Type: multipart/alternative; boundary=q\r\n\r\n--q\r\nContent-Type: text/plain\r\n\r\n'
            + plain + b'\r\n--q\r\nContent-Type: text/html\r\n\r\n' + html + b'\r\n--q--\r\n')


@pytest.mark.parametrize('raw', [
    HEAD + b'Subject: Hi\r\nContent-Type: text/plain; charset=foo-8\r\n\r\n' + TEXT.encode(),
    HEAD + b'Subject: Hi\r\nContent-Type: text/html; charset=x-unknown\r\n\r\n<p>' + TEXT.encode(),
    HEAD + b'Subject: Hi\r\nReply-To: "a" <a@[>\r\n\r\n' + TEXT.encode(),
    HEAD + b'Subject: Hi\r\nCc: ' + b'(' * 3000 + b'\r\n\r\n' + TEXT.encode(),
    HEAD + b'Subject: Hi\r\nCc: ' + b'"x" <a@b.example>, ' * 20_000 + b'\r\n\r\n' + TEXT.encode(),
    HEAD + b'Subject: =?utf-8?B?SABp?=\r\n\r\n' + TEXT.replace('50', '5\x000').encode(),  # null characters
    both(b' \r\n', b'<p>' + TEXT.encode() + b'</p>'),
    HEAD + b'Subject: Hi\r\nContent-Type: message/rfc822\r\n\r\nFrom: z@z.example\r\nSubject: Fw\r\n\r\n' + TEXT.encode(),
], ids=['charset', 'html charset', 'address', 'nested comment', 'long header', 'null', 'empty plain part', 'forwarded as file'])
def test_damaged_email_is_read(raw):
    email, files, _ = asyncio.run(asyncio.wait_for(sync.read_raw(raw), 20))
    assert TEXT in email.body and email.subject == 'Hi' and [item.filename for item in files] == ['email-body.txt']
    assert '\x00' not in email.sender + email.subject + email.body


def test_header_lines_in_a_subject_are_joined():
    email, _, _ = mail.message_parts(HEAD + b'Subject: =?utf-8?Q?a=0D=0ABcc:_v@x.example?=\r\n\r\nx')
    assert email.subject == 'a Bcc: v@x.example'


def test_an_email_that_cannot_be_parsed_is_still_shown(monkeypatch):
    real = mail.body_text
    monkeypatch.setattr(mail, 'body_text', lambda item: real(item) if item.get_payload() == UNREADABLE else 1 / 0)
    email, files, skipped = asyncio.run(sync.read_raw(HEAD + b'Subject: PO 77\r\n\r\nx'))
    assert (email.subject, email.body, files) == ('PO 77', UNREADABLE, []) and skipped


async def test_one_bad_email_does_not_stop_the_others(db_session, connection, gmail, users, monkeypatch):
    names = ['deleted', 'bad', 'big', 'good']
    gmail.routes[('GET', '/gmail/v1/users/me/history')] = {
        'historyId': '101', 'history': [{'messagesAdded': [{'message': {'id': name}}]} for name in names]}
    gmail.routes[('GET', '/gmail/v1/users/me/messages/deleted')] = lambda request: httpx.Response(404)
    for name in names[1:]:
        gmail.routes[('GET', f'/gmail/v1/users/me/messages/{name}')] = message(text=TEXT)
    big = HEAD + b'Subject: Huge\r\n\r\n' + b'A' * (31 * 1024 * 1024)
    gmail.routes[('GET', '/gmail/v1/users/me/messages/big')]['raw'] = base64.urlsafe_b64encode(big).decode()
    real = sync.screen_message

    async def fails(session, row, *args):
        if row.gmail_message_id == 'bad':
            raise RuntimeError('synthetic')
        return await real(session, row, *args)
    monkeypatch.setattr(sync, 'screen_message', fails)
    await sync.poll_once()
    rows = {row.gmail_message_id: row for row in await db_session.scalars(select(InboundMessage))}
    assert {name: row.status for name, row in rows.items()} == {'bad': 'error', 'big': 'processed', 'good': 'processed'}
    assert rows['big'].subject == 'Huge' and rows['big'].body == TOO_BIG
    await db_session.refresh(connection)
    assert connection.history_id == '100'  # the bad one is tried again
    rows['bad'].created_at = datetime.now(UTC) - timedelta(days=2)
    await db_session.commit()
    await sync.poll_once()
    await db_session.refresh(connection)
    assert connection.history_id == '101' and connection.status == 'connected'


async def test_a_flood_of_mail_is_read_in_parts(gmail):
    pages = iter(range(100))

    def page(request):
        number = next(pages)
        return httpx.Response(200, json={'historyId': '900', 'nextPageToken': 'more', 'history': [
            {'id': str(200 + number), 'messagesAdded': [{'message': {'id': f'm{number}'}}]}]})
    gmail.routes[('GET', '/gmail/v1/users/me/history')] = page
    async with gmail.client() as client:
        found, cursor = await sync.changes(client, '100')
    assert len(found) == 10 and cursor == '209'


def office(name, text):
    output = BytesIO()
    with ZipFile(output, 'w', ZIP_DEFLATED) as archive:
        archive.writestr('[Content_Types].xml', '<x/>')
        archive.writestr(name, text)
    return output.getvalue()


def test_damaged_and_huge_files_are_refused_without_an_error():
    def chunk(kind, data, crc=None):
        return pack('>I', len(data)) + kind + data + pack('>I', zlib.crc32(kind + data) if crc is None else crc)
    png = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', pack('>IIBBBBB', 9, 9, 8, 2, 0, 0, 0)) + chunk(b'IDAT', b'x', 1) + chunk(b'IEND', b'')
    assert not signature_ok(Attachment('po.png', png))
    docx = office('word/document.xml', '<w/>')
    assert signature_ok(Attachment('po.docx', docx))
    assert not signature_ok(Attachment('po.docx', docx.replace(b'PK\x01\x02\x14\x03\x14', b'PK\x01\x02\x14\x03\xff').replace(
        b'PK\x01\x02\x14\x00\x14', b'PK\x01\x02\x14\x00\xff')))  # a zip version that does not exist
    assert not signature_ok(Attachment('po.docx', office('word/document.xml', '<w:p/>' * 3_000_000)))
    assert not signature_ok(Attachment('po.xlsx', office('xl/workbook.xml', '<row/>' * 6_000_000)))


def test_a_small_pdf_that_unpacks_to_a_huge_page_is_treated_as_a_scan():
    writer, page = PdfWriter(), DecodedStreamObject()
    page.set_data(b'BT /F1 9 Tf (a) Tj ET\n' * 300_000)
    writer.add_blank_page(600, 800)[NameObject('/Contents')] = writer._add_object(page.flate_encode())
    output = BytesIO()
    writer.write(output)
    assert len(output.getvalue()) < 50_000
    assert read_file(Attachment('po.pdf', output.getvalue())) == ('scan', '')
    assert pdf_text(output.getvalue()) == ''


@pytest.mark.parametrize('second, auth, subject, note', [
    (None, 'dmarc=fail', 'Re: PO-7788', 'not proven'),
    ('PO-7799', 'dmarc=pass', 'Re: PO-7788 and PO-7799', 'several orders'),
    ('PO-7799', 'dmarc=pass', 'Re: PO-7788', None),
], ids=['spoofed', 'two orders', 'other order only in the quote'])
async def test_a_doubtful_reply_is_never_shown_as_accepted(
        db_session, gmail, users, mail_order, monkeypatch, second, auth, subject, note):
    mail_order.po_number, mail_order.status = 'PO-7788', 'WAITING_CUSTOMER'
    if second:
        db_session.add(Order(order_number='SO-OTHER', customer_id=mail_order.customer_id, po_number=second,
                             status='WAITING_CUSTOMER', updated_at=datetime.now(UTC) + timedelta(hours=1)))
    await db_session.commit()

    async def accepts(*args):
        return 'accepts', None, 'Yes'
    monkeypatch.setattr(replies, 'read_reply', accepts)
    raw = (HEAD + f'Subject: {subject}\r\n\r\nYes, we accept.\r\n> also PO-7799'.encode())
    raw = f'Authentication-Results: mx.google.com; {auth}\r\n'.encode() + raw
    email, files, _ = mail.message_parts(raw)
    assert await replies.capture(email, files)
    reply = await db_session.scalar(select(CustomerReply))
    notice = await db_session.scalar(select(Notification).where(Notification.kind == 'customer_reply'))
    assert reply.verdict == ('unread' if note else 'accepts')
    assert note in notice.body if note else reply.order_id == mail_order.id


def test_a_mistyped_year_is_not_a_date():
    assert [parse_date(value) for value in ('0206-12-01', '9999-12-31', '2026-02-30')] == [None] * 3
    assert parse_date('2027-01-31').year == 2027


async def test_quote_with_a_mistyped_year_is_refused(monkeypatch):
    async def found(*args):
        return SimpleNamespace(customer_id=None)
    monkeypatch.setattr(quotations, 'get_or_404', found)
    body = QuotationIn(customer_id=uuid4(), part_id=uuid4(), quantity=5, unit_price=1, quoted_due_date='0206-12-01')
    with pytest.raises(HTTPException, match='Check the year'):
        await quotations.validate_quote(None, body)


def test_a_damaged_name_inside_an_office_file_is_not_an_error():
    damaged = office('word/documenté.xml', '<w/>').replace('é'.encode(), b'\xc1\xc1')
    assert danger(Attachment('po.docx', damaged)) is None
    assert not signature_ok(Attachment('po.docx', damaged))
