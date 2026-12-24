"""Realistic emails through the free checks: is it shown in the inbox, and does it become an order?

All names and numbers are invented. No database, AI or Gmail is used by the checks themselves."""
import asyncio
import base64
import time
from email.message import EmailMessage
from io import BytesIO
from pathlib import Path
from random import Random

import httpx
import pytest
from docx import Document
from PIL import Image
from pypdf import PdfWriter
from pypdf.actions import JavaScript
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject, TextStringObject
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen.canvas import Canvas

from app.agents.order.intake import Attachment
from app.agents.order.po_filter import check_po
from app.mail import screening as why
from app.mail import sync
from app.mail.content import danger

FIXTURES = Path(__file__).parents[1] / 'domain' / 'fixtures' / 'pos'
CONTACTS = [('Borneo Hydraulics', 'purchasing@borneo-hydraulics.example'), ('Tanjung Tools', 'tanjungtools@gmail.com')]
KNOWN = 'Aida <aida@borneo-hydraulics.example>'
STRANGER = 'Wei Ming <weiming@newpumps.example>'
GOOD = 'mx.google.com; dkim=pass header.i=@x; spf=pass; dmarc=pass (p=NONE)'
FAILED = 'mx.google.com; dkim=none; spf=fail; dmarc=fail (p=NONE)'


def pdf(*lines):
    output = BytesIO()
    canvas = Canvas(output)
    for number, line in enumerate(lines):
        canvas.drawString(40, 780 - 20 * number, line)
    canvas.showPage()
    canvas.save()
    return output.getvalue()


def photo(kind='JPEG', blank=False):
    image = Image.new('L', (900, 1200), 255)
    if not blank:
        image.putdata(Random(1).choices(range(256), k=900 * 1200))
    output = BytesIO()
    image.save(output, kind)
    return output.getvalue() + (b'\0' * 60_000 if blank else b'')


def scanned_pdf():
    output = BytesIO()
    canvas = Canvas(output)
    canvas.drawImage(ImageReader(BytesIO(photo())), 0, 0, 595, 842)
    canvas.save()
    return output.getvalue()


def altered_pdf(change):
    writer = PdfWriter(clone_from=BytesIO(PO))
    change(writer)
    output = BytesIO()
    writer.write(output)
    return output.getvalue()


def launch(writer):
    writer._root_object[NameObject('/OpenAction')] = DictionaryObject({
        NameObject('/S'): NameObject('/Launch'), NameObject('/F'): TextStringObject('cmd.exe')})


def docx(*lines):
    document, output = Document(), BytesIO()
    for line in lines:
        document.add_paragraph(line)
    document.save(output)
    return output.getvalue()


PO = pdf('BORNEO HYDRAULICS SDN BHD', 'PURCHASE ORDER', 'PO No: BH-4471', 'Part No: BRK-20  Rev B', 'Quantity: 200 pcs',
         'Unit price: RM 12.50', 'Delivery date: 2027-02-15')
MALAY_PO = pdf('PESANAN BELIAN', 'No. Pesanan: PB-2027/08', 'Bahan: plat keluli', 'Kuantiti: 50 keping', 'Tarikh hantar: 12/02/2027')
INVOICE = pdf('TAX INVOICE', 'Invoice No: 9912', 'Your Purchase Order: 4471', 'Quantity: 10 pcs', 'Unit price: RM 5.00')
AGENDA = pdf("Meeting agenda: factory visit and next week's training session", 'Lunch at 12, then the safety talk in room 3')
SCAN, PHOTO, BLANK_PDF, BLANK_PHOTO = scanned_pdf(), photo(), pdf(), photo(blank=True)
PROGRAM = b'MZ' + b'\0' * 200
GROUP = {'To': 'orders@factory.example', 'List_Id': '<orders.factory.example>', 'Precedence': 'list',
         'List_Unsubscribe': '<mailto:orders+unsubscribe@factory.example>'}
FOOTER = '\n\n-- \nYou received this message because you are subscribed to the Google Groups "Orders" group.\nTo unsubscribe from this group, send an email to x@y.example.'


def logo():
    """A colour logo as companies put it in a signature: a big picture, but a small file."""
    image = Image.new('RGB', (700, 450), 'white')
    image.paste(Image.frombytes('RGB', (100, 100), Random(2).randbytes(30_000)), (50, 50))
    output = BytesIO()
    image.save(output, 'PNG')
    return output.getvalue()


LOGO = logo()
NEWS = {'List-Unsubscribe': '<mailto:stop@news.example>', 'Precedence': 'bulk'}


def mail(sender, subject, body='', *files, html=None, auth=GOOD, **headers):
    message = EmailMessage()
    message['From'], message['Subject'], message['Message-ID'] = sender, subject, '<case@example.invalid>'
    message['Authentication-Results'] = auth
    for name, value in headers.items():
        message[name.replace('_', '-')] = value
    message.set_content(body)
    if html:
        message.clear_content()
        message.set_content(html, subtype='html')
    for name, content in files:
        message.add_attachment(content, maintype='application', subtype='octet-stream', filename=name)
    return message.as_bytes()


def intake(raw, *, labels=('INBOX',), in_thread=False, repeated=False):
    """The same steps as sync.process_message, without the database."""
    data = {'raw': base64.urlsafe_b64encode(raw).decode(), 'internalDate': '1798000000000', 'labelIds': list(labels)}

    async def fetch():
        async with httpx.AsyncClient(transport=httpx.MockTransport(lambda _: httpx.Response(200, json=data))) as client:
            return await sync.fetch_message(client, 'case-1')

    _, _, email, files, skipped = asyncio.run(fetch())
    check = check_po(email, files)
    known = any(email.sender.rpartition('@')[2].strip('> ') == address.rpartition('@')[2]
                and 'gmail.com' not in address or address in email.sender for _, address in CONTACTS)
    return check, why.screen(email, check, skipped=skipped, labels=labels, contacts=CONTACTS, known=known,
                             in_thread=in_thread, repeated=repeated), skipped


# name: (email, extra facts, becomes an order, why it is hidden or None, a note the reader must see or None)
CASES = {
    # A clean scan is a small picture file.
    'small clean scan of a PO': (mail(STRANGER, 'scan', 'Our PO', ('scan.png', (FIXTURES / '08-scanned.png').read_bytes())), {}, True, None, None),
    'prize scam': (mail(STRANGER, 'You won', 'You have won USD 1,000,000. Send your bank details to claim the prize.'), {}, False, why.SCAM, None),
    'gift card scam': (mail(STRANGER, 'urgent', 'I need you to buy gift cards for a client and send me the codes.'), {}, False, why.SCAM, why.SUSPICIOUS),
    'a customer who won a tender': (mail(STRANGER, 'Tender', 'We won the tender for the pump house. Can you quote 300 brackets?'), {}, False, None, None),
    # --- real purchase orders
    'small clean scan and no words': (mail(STRANGER, '', '', ('scan.png', (FIXTURES / '08-scanned.png').read_bytes())), {}, True, None, None),
    'empty body, scanned PDF': (mail(KNOWN, '', '', ('scan0001.pdf', SCAN)), {}, True, None, None),
    'new customer, scanned PDF only': (mail(STRANGER, 'Scan', '', ('scan0001.pdf', SCAN)), {}, True, None, None),
    'subject says test order, real file': (mail(KNOWN, 'test order for new part', 'See file.', ('order.pdf', PO)), {}, True, None, None),
    'terse PO attached': (mail(KNOWN, 'PO 4471 attached', '', ('doc.pdf', PO)), {}, True, None, None),
    'terse PO attached, scan': (mail(STRANGER, 'PO 4471 attached', '', ('doc.pdf', SCAN)), {}, True, None, None),
    'subject Test PO, real file': (mail(STRANGER, 'Test PO', '', ('po.pdf', PO)), {}, True, None, None),
    'photo of a PO': (mail(STRANGER, 'Our order', 'Please find our order attached.', ('IMG_1.jpg', PHOTO)), {}, True, None, None),
    'forwarded PO': (mail(KNOWN, 'Fwd: PO BH-4471', '> From: boss@borneo-hydraulics.example\n> Please process.', ('po.pdf', PO)),
                     {}, True, None, None),
    'forwarded PO typed in the text': (mail(KNOWN, 'Fwd: order', 'Begin forwarded message:\n> PO No: 4471\n> Part no BRK-20, 200 pcs\n> Deliver by 15 Feb 2027'),
                                       {}, True, None, None),
    'reply with a revised PO': (mail(KNOWN, 'Re: Your quotation', 'Revised PO attached.\n\nOn Mon, 4 Jan 2027 Sales wrote:\n> Hi', ('rev2.pdf', PO)),
                                {'in_thread': True}, True, None, None),
    'PO typed in the email': (mail(STRANGER, 'Order', 'PO No: 7788\nPart no: SH-10 shaft\nQty: 40 pcs\nDeliver by 20 Jan 2027'), {}, True, None, None),
    'PO in the text that also asks for a status': (mail(KNOWN, 'Urgent order', 'PO#5567 - 100 pcs flange FL-8, RM 8.20 each. Please advise status once ready.'),
                                                   {}, True, None, None),
    'Chinese PO in the text': (mail(STRANGER, '采购订单', '采购订单号：CG-2027-15\n图号：ZJ-88 支架\n数量：300件\n单价：¥12.5\n交货日期：2027-03-01'),
                               {}, True, None, None),
    'Chinese PO without a number': (mail(STRANGER, '订购', '请安排生产：法兰 100件，SUS304，交期 3月15日'), {}, True, None, None),
    'Malay PO in the text': (mail(STRANGER, 'Pesanan Belian', 'No. PO: 5521\nSila bekalkan 150 keping plat keluli sebelum 20 Februari 2027.'),
                             {}, True, None, None),
    'Malay PO file': (mail(STRANGER, 'Pesanan', 'Sila rujuk lampiran.', ('pesanan.pdf', MALAY_PO)), {}, True, None, None),
    'Word PO': (mail(STRANGER, 'Order', 'Attached.', ('order.docx', docx('Purchase Order 881', 'Item code: FL-2 flange', 'Qty 12 pcs'))),
                {}, True, None, None),
    'ERP no-reply sender': (mail('Acme ERP <noreply@erp.example>', 'PO-1234', 'Automatic message', ('PO-1234.pdf', PO), Auto_Submitted='auto-generated'),
                            {}, True, None, None),
    'ERP with bulk headers': (mail('Ariba <no-reply@erp.example>', 'New purchase order', '', ('o.pdf', PO), **{'List_Unsubscribe': '<mailto:x@y.example>'}),
                              {}, True, None, None),
    'new customer without DMARC': (mail(STRANGER, 'Purchase order', '', ('po.pdf', PO), auth=FAILED), {}, True, None, why.SUSPICIOUS),
    'PO text plus drawings in a zip': (mail(KNOWN, 'PO 4480', 'PO 4480, part no BRK-9, 60 pcs.', ('drawings.zip', b'PK\3\4' + b'0' * 90)),
                                       {}, True, None, None),
    # --- a customer's email that is no PO: shown, no order
    'question': (mail(KNOWN, 'Machining', 'Can you drill 5 mm holes in stainless steel?'), {}, False, None, None),
    'please call me, new person': (mail(STRANGER, 'Hello', 'Please call me 012-555 0100'), {}, False, None, None),
    'request for quotation': (mail(STRANGER, 'RFQ brackets', 'Please quote 200 pcs bracket, material SUS304.', ('RFQ.pdf', pdf('REQUEST FOR QUOTATION', 'Part no BRK', 'Qty: 200 pcs', 'Required by 2027-03-01'))),
                              {}, False, None, None),
    'complaint with a photo': (mail(KNOWN, 'PO 4471 rejected parts', '5 pcs are scratched, see photo.', ('IMG_9.jpg', PHOTO)), {}, False, None, why.NO_DETAILS),
    'delivery question': (mail(KNOWN, 'PO 4471', 'Where is PO 4471? It was due 12 Dec 2026, 200 pcs.'), {}, False, None, why.NO_DETAILS),
    'delivery change in Malay': (mail(KNOWN, 'Tukar tarikh', 'Boleh tukar tarikh hantar PO 4471 ke 20 Jan 2027? 200 keping.'), {}, False, None, why.NO_DETAILS),
    'complaint in Chinese': (mail(STRANGER, '投诉', '上次的支架有 10件 不良，请回复。'), {}, False, None, None),
    'reply Thanks under a quoted PO': (mail(KNOWN, 'Re: Purchase order 123', 'Thanks!\n> Purchase order 123, 50 pcs bracket'), {'in_thread': True}, False, None, None),
    'agenda file': (mail(KNOWN, 'Factory visit agenda', 'See you next week.', ('agenda.pdf', AGENDA)), {}, False, None, None),
    'supplier invoice that names our PO': (mail(STRANGER, 'Invoice 9912', 'Our invoice for your PO 4471.', ('INV-9912.pdf', INVOICE)), {}, False, None, why.NO_DETAILS),
    'PO promised but no file': (mail(STRANGER, 'PO 4471 attached', ''), {}, False, None, why.NO_DETAILS),
    'website contact form': (mail('Website <noreply@site.example>', 'New enquiry', 'Name: Siti. Enquiry: can you make 30 gears?'), {}, False, None, None),
    'known customer, empty test': (mail(KNOWN, 'Test PO', ''), {}, False, None, why.NO_DETAILS),
    'known customer with a program': (mail(KNOWN, 'Drawing viewer', 'Use this to open the drawing.', ('PO.pdf.exe', PROGRAM)), {}, False, None, why.UNSAFE_FILE),
    'new customer with a macro form': (mail(STRANGER, 'PO 4471', 'See PO', ('PO-4471.xlsm', b'PK')), {}, False, None, why.UNSAFE_FILE),
    'known customer, newsletter headers': (mail(KNOWN, 'Holiday notice', 'We are closed 1 to 5 Feb.', **{'List_Unsubscribe': '<mailto:x@y.example>'}), {}, False, None, None),
    'known customer without proof asks about a payment': (
        mail(KNOWN, 'Outstanding payment', 'The outstanding payment is urgent. Please see http://portal.example/1',
             auth=FAILED), {}, False, None, why.UNVERIFIED),
    'known name, address not proven': (mail(KNOWN, 'Question', 'Can you send me the drawing again?', auth=FAILED), {}, False, None, why.UNVERIFIED),
    'failed delivery of our own reply': (mail('Mail <mailer-daemon@google.example>', 'Delivery Status Notification', 'Address not found'), {'in_thread': True}, False, None, None),
    'one sales word from a person': (mail(STRANGER, 'Visit', 'I saw your webinar about CNC and want to visit your factory.'), {}, False, None, None),
    'enquiry through a Google Group': (mail(STRANGER, 'Flanges', 'Can you make 300 flanges in SS316? Please quote.' + FOOTER, **GROUP), {}, False, None, None),
    'plain question through our own Google Group': (mail(STRANGER, 'Visit', 'Can we visit you on Friday?' + FOOTER, **GROUP), {}, False, None, None),
    'enquiry through another mailing list': (mail(STRANGER, 'Flanges', 'Can you make 300 flanges in SS316? Please quote.' + FOOTER, **{**GROUP, 'To': 'x@y.example'}), {}, False, None, None),
    'message with a logo': (mail(STRANGER, 'Visit', 'See you on Tuesday at 10.\nWei Ming', ('logo.png', LOGO)), {}, False, None, None),
    'thanks with a logo': (mail(STRANGER, '', 'Thanks, noted.', ('logo.png', LOGO)), {}, False, None, None),
    'question with a logo': (mail(STRANGER, 'Coating', 'Do you do powder coating?', ('logo.png', LOGO)), {}, False, None, None),
    # --- junk: hidden, with the reason kept
    'newsletter that invites enquiries': (mail('Tools <hello@tools.example>', 'March news', 'Our new catalogue is out. For any enquiry reply to this email.\nUnsubscribe here.', **{**NEWS, 'Precedence': 'list'}), {}, False, why.MARKETING, None),
    'bulk newsletter that invites enquiries': (mail('Tools <hello@tools.example>', 'March news', 'Our new catalogue is out. For any enquiry reply to this email.', **NEWS), {}, False, why.MARKETING, None),
    'advertising sent to our Google Group': (mail('Raj <raj@rank.example>', 'Quote', 'Ask for a quote: SEO and backlinks for your company.' + FOOTER, **GROUP), {}, False, why.MARKETING, None),
    'Test PO, empty': (mail(STRANGER, 'Test PO', ''), {}, False, why.EMPTY, None),
    'Test PO with a blank PDF': (mail(STRANGER, 'Test PO', '', ('po.pdf', BLANK_PDF)), {}, False, why.EMPTY, None),
    'Test PO with a file that says Test PO': (mail(STRANGER, 'PO', '', ('PO-1.pdf', pdf('Test PO'))), {}, False, why.EMPTY, None),
    'only the word PO': (mail(STRANGER, 'PO', ''), {}, False, why.EMPTY, None),
    'purchase order, hello': (mail(STRANGER, 'Purchase Order', 'Hi\n\nSent from my iPhone'), {}, False, why.EMPTY, None),
    'sample PO 123': (mail(STRANGER, 'sample PO 123', 'asdf'), {}, False, why.EMPTY, None),
    'trial PO with a made-up number': (mail(STRANGER, 'trial PO 99887', 'please ignore'), {}, False, why.EMPTY, None),
    'Chinese test': (mail(STRANGER, '测试', '采购订单'), {}, False, why.EMPTY, None),
    'Malay test': (mail(STRANGER, 'Cuba', 'pesanan belian ujian'), {}, False, why.EMPTY, None),
    'purchase order with a white picture': (mail(STRANGER, 'Purchase order attached', '', ('po.jpg', BLANK_PHOTO)), {}, False, why.EMPTY, None),
    'newsletter about purchase order software': (mail('Procure <hello@procure.example>', 'Purchase order software: 20% off', 'Create a purchase order in 5 minutes. Qty and price fields included. Book a demo.', **{'List_Unsubscribe': '<mailto:x@y.example>'}),
                                                 {}, False, why.MARKETING, None),
    'promotion label': (mail('Shop <hi@shop.example>', 'New phone is waiting', 'Order the new phone today.'), {'labels': ('INBOX', 'CATEGORY_PROMOTIONS')}, False, why.MARKETING, None),
    'cold selling': (mail('Raj <raj@rank.example>', 'Website traffic', 'We offer SEO and backlinks for your company.'), {}, False, why.MARKETING, None),
    'Chinese cold selling': (mail('李 <li@promo.example>', '合作', '专业网站推广，也可代开发票。'), {}, False, why.MARKETING, None),
    'fake invoice phishing': (mail('Accounts <billing@pay-now.example>', 'Invoice overdue', 'Your invoice 8841 is overdue. Pay at https://pay-now.example/x or your account will be suspended.'),
                              {}, False, why.SCAM, None),
    'copied domain with new bank details': (mail('Borneo Hydraulics <aida@borne0-hydraulics.example>', 'New bank account', 'Please use our new bank details for payment.'),
                                            {}, False, why.SCAM, None),
    'link and nothing else': (mail(STRANGER, 'PO', 'https://files.example/a1b2'), {}, False, why.SCAM, None),
    'web page file asking for a password': (mail(STRANGER, 'Shared purchase order', 'Verify your account to open it.', ('PO.html', b'<form>')), {}, False, why.SCAM, None),
    'program named like a PO': (mail(STRANGER, 'PO 4471', 'See PO', ('PO-4471.pdf', PROGRAM)), {}, False, why.PROGRAM, None),
    'account notice': (mail('Google <no-reply@accounts.example>', 'Security alert', 'A new sign-in on Windows.'), {}, False, why.AUTOMATED, None),
    'away message': (mail(STRANGER, 'Automatic reply', 'I am away until Monday.', Auto_Submitted='auto-replied'), {}, False, why.BOUNCE, None),
    'failed delivery not ours': (mail('mailer-daemon@mx.example', 'Undelivered', 'Purchase order 1 could not be sent'), {}, False, why.BOUNCE, None),
    'spam label': (mail(STRANGER, 'Hello friend', 'I have a proposal for you.'), {'labels': ('SPAM',)}, False, why.SPAM, None),
    'the same text again and again': (mail(STRANGER, 'Partnership', 'We make machines. Reply to us.'), {'repeated': True}, False, why.REPEATED, None),
}


@pytest.mark.parametrize('name', CASES)
def test_case(name):
    raw, facts, order, hidden, note = CASES[name]
    check, screened, _ = intake(raw, **facts)
    assert (bool(check.files), screened.hidden) == (order, hidden)
    assert note is None or note in screened.notes
    assert note or hidden or screened.notes == ()


def test_only_the_po_file_is_read_and_unsafe_files_are_named():
    check, _, _ = intake(mail(KNOWN, 'PO', 'Documents', ('po.pdf', PO), ('agenda.pdf', AGENDA), ('inv.pdf', INVOICE)))
    assert [item.filename for item in check.files] == ['po.pdf']
    check, screened, skipped = intake(mail(STRANGER, 'PO 4471', '', ('po.pdf', altered_pdf(launch)), ('po2.pdf', PO)))
    assert [item.filename for item in check.files] == ['po2.pdf'] and screened.hidden is None
    assert skipped == ['po.pdf (PDF that runs a script or program)']


def test_pdf_features_are_found_without_running_them():
    assert danger(Attachment('po.pdf', PO)) is None and danger(Attachment('scan.pdf', SCAN)) is None
    assert danger(Attachment('po.pdf', altered_pdf(lambda pdf: pdf.add_open_action(JavaScript('app.alert(1)')))))
    assert danger(Attachment('po.pdf', altered_pdf(lambda pdf: pdf.add_attachment('run.exe', b'MZ'))))
    # Electronic-order PDFs carry their data as XML.
    assert danger(Attachment('po.pdf', altered_pdf(lambda pdf: pdf.add_attachment('order-x.xml', b'<x/>')))) is None


def test_only_the_mail_servers_own_result_is_trusted():
    raw = mail(KNOWN, 'Question', 'Can you call me?', auth='mx.attacker.example; dmarc=fail')
    assert intake(raw)[1].notes == ()  # a header the sender wrote says nothing
    forwarded = mail(KNOWN, 'Question', 'Can you call me?', auth='mx.google.com; dkim=pass; spf=fail; dmarc=none')
    assert intake(forwarded)[1].notes == ()


def test_hostile_text_and_a_pdf_bomb_stay_fast():
    page = DecodedStreamObject()
    page.set_data(b' ' * 90_000_000)
    bomb = altered_pdf(lambda pdf: pdf.pages[0].__setitem__(NameObject('/Contents'), pdf._add_object(page.flate_encode())))
    assert len(bomb) < 1_000_000
    for body in ('PO ' * 200_000, 'On ' + 'a ' * 200_000, 'qty ' * 100_000, 'password ' * 50_000, 'x@' * 200_000,
                 'http://' * 100_000, 'purchase ' + ' ' * 400_000, '> ' * 200_000, '2 x ' * 100_000):
        started = time.perf_counter()
        intake(mail(STRANGER, 'PO', body))
        assert time.perf_counter() - started < 5, body[:20]
    started = time.perf_counter()
    intake(mail(STRANGER, 'PO', '', ('po.pdf', bomb)))
    assert time.perf_counter() - started < 15
