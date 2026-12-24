"""The order confirmation PDF: attached when a reply accepts the order, and only then."""
import base64
import email
import io
import json
from datetime import date
from decimal import Decimal
from email import policy

import httpx
import pytest
from pypdf import PdfReader
from sqlalchemy import select

from app.agents.order.customer import draft_customer_reply
from app.models import Customer, CustomerMessage, OrderLine, PlanOption, WorkflowRun

SEND = ('POST', '/gmail/v1/users/me/messages/send')
COMPANY = {'company_name': 'Example Precision Sdn Bhd', 'company_address': '1 Jalan Contoh, Penang',
           'company_phone': '04-000 0000', 'company_email': 'sales@example.invalid', 'payment_terms': '30 days from invoice date'}


def words(content):
    return ' '.join(' '.join(page.extract_text() for page in PdfReader(io.BytesIO(content)).pages).split())


async def save_company(client, auth_headers, **change):
    response = await client.put('/api/settings/company', headers=auth_headers('admin'), json=COMPANY | change)
    assert response.status_code == 200, response.text


async def confirmed(session, order, *, status='CONFIRMED', finish=date(2026, 12, 13), due=date(2026, 12, 20), attempts=None, **option):
    order.status, order.po_number, order.due_date, order.promised_date = status, 'PO-7781', due, finish
    plan = PlanOption(order_id=order.id, **{'option_type': 'normal', 'finish_date': finish, 'status': 'chosen'} | option)
    session.add_all([plan, OrderLine(order_id=order.id, line_number=1, part_number_text='BRISK-1007', revision_text='B',
                                     quantity=Decimal(120), unit_price=Decimal('18.50'))])
    await session.flush()
    run = WorkflowRun(order_id=order.id, state=status, attempts=attempts(plan) if attempts else {})
    session.add(run)
    drafted = await draft_customer_reply(session, order.id, plan.id)
    order.status = run.state = 'REPLY_DRAFTED'
    await session.commit()
    return await session.get(CustomerMessage, drafted.customer_message_id)


async def approve_and_send(client, gmail, headers, order):
    seen = []
    gmail.routes[SEND] = lambda request: seen.append(request) or httpx.Response(200, json={'id': 'sent', 'threadId': 't'})
    base = f'/api/orders/{order.id}/customer-message'
    preview = (await client.get(base, headers=headers)).json()
    response = await client.post(base + '/send', headers=headers, json={
        'message_id': preview['id'], 'recipient': preview['send_to'],
        'subject': preview['subject'], 'draft_text': preview['draft_text']})
    assert response.status_code == 200, response.text
    wire = email.message_from_bytes(base64.urlsafe_b64decode(json.loads(seen[0].content)['raw']), policy=policy.default)
    return preview, wire, list(wire.iter_attachments())


async def test_the_pdf_you_view_is_attached_to_the_email(client, auth_headers, db_session, mail_order, connection, gmail):
    await save_company(client, auth_headers)
    await confirmed(db_session, mail_order)
    sales = auth_headers('sales')
    url = f'/api/orders/{mail_order.id}/customer-message/confirmation'
    assert (await client.get(url, headers=auth_headers('store'))).status_code == 403
    viewed = await client.get(url, headers=sales)
    assert viewed.status_code == 200 and viewed.headers['content-type'] == 'application/pdf'
    preview, wire, (attached,) = await approve_and_send(client, gmail, sales, mail_order)
    assert preview['confirmation'] == 'ready'
    assert attached.get_filename() == 'Order confirmation SO-GMAIL.pdf' and attached.get_content_type() == 'application/pdf'
    assert 'by 13 December 2026' in wire.get_body().get_content()
    text = words(attached.get_content())
    assert text == words(viewed.content)
    for expected in ('Example Precision Sdn Bhd', 'Gmail buyer', 'PO-7781', 'SO-GMAIL', 'BRISK-1007', '120', '18.50', '2,220.00',
                     'MYR 2,220.00', '13 December 2026', '30 days from invoice date', 'needs no signature'):
        assert expected in text
    assert (await client.get(url, headers=sales)).status_code == 404  # already sent


async def test_without_a_company_name_the_email_still_goes_out(client, auth_headers, db_session, mail_order, connection, gmail):
    await confirmed(db_session, mail_order)
    preview, _, attached = await approve_and_send(client, gmail, auth_headers('sales'), mail_order)
    assert preview['confirmation'] == 'needs_company' and not attached


async def test_a_later_date_the_customer_has_not_accepted_has_no_pdf(client, auth_headers, db_session, mail_order, connection, gmail):
    await save_company(client, auth_headers)
    message = await confirmed(db_session, mail_order, due=date(2026, 12, 1))
    assert 'We can deliver' in message.draft_text
    preview, _, attached = await approve_and_send(client, gmail, auth_headers('sales'), mail_order)
    assert preview['confirmation'] is None and not attached


async def test_an_offer_that_is_on_time_is_not_a_confirmation_yet(db_session, mail_order):
    message = await confirmed(db_session, mail_order, status='WAITING_APPROVAL')
    assert message.confirmed_date is None


async def test_an_accepted_split_delivery_lists_both_dates(client, auth_headers, db_session, mail_order, connection, gmail):
    await save_company(client, auth_headers)
    message = await confirmed(db_session, mail_order, due=date(2026, 12, 1), option_type='split', split_quantity_first=50,
                              split_finish_date_first=date(2026, 12, 5), attempts=lambda plan: {'customer_accepted': str(plan.id)})
    assert 'we will deliver 50 by 05 December 2026 and the remaining 70 by 13 December 2026' in message.draft_text
    _, _, (attached,) = await approve_and_send(client, gmail, auth_headers('sales'), mail_order)
    assert '50 pcs by 05 December 2026 70 pcs by 13 December 2026' in words(attached.get_content())


async def test_the_offer_never_sent_is_replaced(db_session, mail_order):
    offer = await confirmed(db_session, mail_order, status='WAITING_APPROVAL', due=date(2026, 12, 1))
    run = await db_session.scalar(select(WorkflowRun).where(WorkflowRun.order_id == mail_order.id))
    run.attempts, mail_order.status = {'customer_accepted': str(offer.plan_option_id)}, 'CONFIRMED'
    await db_session.commit()
    final = await draft_customer_reply(db_session, mail_order.id, offer.plan_option_id)
    assert final.customer_message_id != offer.id and offer.status == 'superseded'


async def test_editing_the_reply_keeps_the_pdf(client, auth_headers, db_session, mail_order, connection, gmail):
    await save_company(client, auth_headers)
    message = await confirmed(db_session, mail_order)
    edited = await client.patch(f'/api/orders/{mail_order.id}/customer-message', headers=auth_headers('sales'), json={
        'message_id': str(message.id), 'opening': 'Dear buyer,', 'closing': 'Regards'})
    assert edited.status_code == 200 and edited.json()['confirmation'] == 'ready'


@pytest.mark.parametrize('name', ['<b>Tan & Sons</b> <', '精密工程有限公司', 'Şahin Çelik', 'W' * 200])
async def test_unusual_names_and_long_orders_still_make_a_pdf(client, auth_headers, db_session, mail_order, connection, gmail, name):
    await save_company(client, auth_headers, company_name=name, payment_terms='')
    await confirmed(db_session, mail_order)
    customer = await db_session.get(Customer, mail_order.customer_id)
    customer.name = name
    db_session.add_all(OrderLine(order_id=mail_order.id, line_number=number, part_number_text='LONG-PART-NUMBER-' + 'X' * 60,
                                 quantity=Decimal('1.5'), unit_price=None) for number in range(2, 60))
    await db_session.commit()
    viewed = await client.get(f'/api/orders/{mail_order.id}/customer-message/confirmation', headers=auth_headers('sales'))
    assert viewed.status_code == 200, viewed.text
    text = words(viewed.content)
    assert len(PdfReader(io.BytesIO(viewed.content)).pages) > 1
    assert 'Total' not in text and 'Payment terms' not in text  # one line has no price, and no terms are saved
    if name.startswith('<'):
        assert '<b>Tan & Sons</b> <' in text


async def test_only_an_admin_reads_and_changes_company_details(client, auth_headers):
    assert (await client.get('/api/settings/company', headers=auth_headers('sales'))).status_code == 403
    assert (await client.put('/api/settings/company', headers=auth_headers('manager'), json=COMPANY)).status_code == 403
    await save_company(client, auth_headers, company_name='  Example  ')
    saved = (await client.get('/api/settings/company', headers=auth_headers('admin'))).json()
    assert saved == COMPANY | {'company_name': 'Example'}
    too_long = await client.put('/api/settings/company', headers=auth_headers('admin'), json=COMPANY | {'company_name': 'x' * 201})
    assert too_long.status_code == 422
