"""Factory Mail page: Gmail conversations with the order each email made and the replies we sent."""
from datetime import UTC, datetime, timedelta
from decimal import Decimal

from app.models import CustomerMessage, CustomerReply, OrderLine, SourceDocument
from app.models.mail import InboundMessage, OutboundEmail

NOW = datetime(2026, 12, 15, 2, 0, tzinfo=UTC)


async def conversation(db_session, mail_order, users):
    """A PO email that made mail_order, our Gmail reply on the same thread, and a customer answer."""
    document = await db_session.get(SourceDocument, mail_order.source_document_id)
    document.email_message_id = '<po-1@coral.example>'
    db_session.add(SourceDocument(file_name='email-body.txt', file_path='b.txt', mime_type='text/plain',
                                  email_message_id='<po-1@coral.example>'))
    mail_order.po_number = 'PO-4521'
    db_session.add(OrderLine(order_id=mail_order.id, line_number=1, part_number_text='CORAL-1084', revision_text='C',
                             quantity=Decimal('500'), unit_price=Decimal('2.40')))
    po = InboundMessage(gmail_message_id='g-po', rfc822_message_id='<po-1@coral.example>', thread_id='t-po',
                        received_at=NOW, sender='Coral Buyer <buyer@coral.example>', subject='PO 4521',
                        body='Please see attached PO.', status='processed', order_id=mail_order.id)
    db_session.add(po)
    await db_session.flush()
    reply = CustomerReply(order_id=mail_order.id, email_message_id='<ans-1@coral.example>', sender='buyer@coral.example',
                          subject='Re: PO 4521', body='OK for us', verdict='accepts', confidence=Decimal('0.9'), quote='OK')
    db_session.add(reply)
    await db_session.flush()
    db_session.add_all([
        OutboundEmail(request_id=po.id, rfc822_message_id='<out-1@factory.local>', order_id=mail_order.id, inbound_id=po.id,
                      recipient='buyer@coral.example', subject='Re: PO 4521', body='We confirm delivery.', status='sent',
                      created_by=users['sales'].id, sent_at=NOW + timedelta(hours=1), gmail_thread_id='t-po'),
        InboundMessage(gmail_message_id='g-ans', rfc822_message_id='<ans-1@coral.example>', thread_id='t-po',
                       received_at=NOW + timedelta(hours=2), sender='buyer@coral.example', subject='Re: PO 4521',
                       body='OK for us', status='processed', order_id=mail_order.id, customer_reply_id=reply.id),
        InboundMessage(gmail_message_id='g-bad', rfc822_message_id='<bad@x.example>', thread_id='t-bad',
                       received_at=NOW - timedelta(days=1), sender='someone@x.example', subject='Scanned PO',
                       body='', status='error', last_error='Message intake failed; Sales review required'),
    ])
    await db_session.commit()
    return po


async def test_list_groups_a_thread_and_shows_order_reply_and_errors(client, auth_headers, db_session, mail_order, users):
    po = await conversation(db_session, mail_order, users)
    response = await client.get('/api/mailbox/threads', headers=auth_headers('sales'))
    assert response.status_code == 200, response.text
    threads = response.json()['threads']
    assert [thread['subject'] for thread in threads] == ['PO 4521', 'Scanned PO']
    main = threads[0]
    assert main['id'] == str(po.id) and main['message_count'] == 3 and main['sent_count'] == 1
    assert main['order']['order_number'] == 'SO-GMAIL' and main['order']['customer_name'] == 'Gmail buyer'
    assert main['reply'] == {'verdict': 'accepts', 'status': 'open'}
    assert main['has_attachment'] is True and main['snippet'] == 'OK for us' and main['last_from_us'] is False
    assert threads[1]['intake_error'] is True and threads[1]['order'] is None


async def test_thread_shows_email_then_what_was_read_then_our_reply(client, auth_headers, db_session, mail_order, users):
    po = await conversation(db_session, mail_order, users)
    db_session.add(CustomerMessage(order_id=mail_order.id, subject='Order confirmed', draft_text='Sent by phone too',
                                   status='sent_by_sales', sent_by=users['sales'].id, sent_at=NOW + timedelta(hours=3)))
    await db_session.commit()
    data = (await client.get(f'/api/mailbox/threads/{po.id}', headers=auth_headers('sales'))).json()
    assert [message['kind'] for message in data['messages']] == ['received', 'sent', 'received', 'sent_outside']
    first = data['messages'][0]
    assert first['order_ids'] == [str(mail_order.id)]
    assert [item['name'] for item in first['attachments']] == ['po.pdf']  # the body text file is not an attachment
    assert data['messages'][1]['by'] == users['sales'].name and data['messages'][1]['status'] == 'sent'
    assert data['messages'][2]['reply']['verdict'] == 'accepts'
    order = data['orders'][0]
    assert order['po_number'] == 'PO-4521'
    line = order['lines'][0]
    assert (line['part_number'], line['revision'], float(line['quantity']), float(line['unit_price'])) == ('CORAL-1084', 'C', 500, 2.4)


async def test_sent_only_thread_and_missing_thread(client, auth_headers, db_session, mail_order, users):
    sent = OutboundEmail(request_id=mail_order.id, rfc822_message_id='<out-2@factory.local>', order_id=mail_order.id,
                         recipient='buyer@example.invalid', subject='Purchase order', body='Confirmed', status='failed',
                         last_error='Google refused', created_by=users['sales'].id)
    db_session.add(sent)
    await db_session.commit()
    threads = (await client.get('/api/mailbox/threads', headers=auth_headers('manager'))).json()['threads']
    assert threads[0]['id'] == str(sent.id) and threads[0]['send_failed'] is True and threads[0]['sender'] is None
    data = (await client.get(f'/api/mailbox/threads/{sent.id}', headers=auth_headers('manager'))).json()
    assert data['messages'][0]['last_error'] == 'Google refused'
    missing = await client.get(f'/api/mailbox/threads/{mail_order.id}', headers=auth_headers('manager'))
    assert missing.status_code == 404


async def test_people_without_email_access_cannot_read_the_mailbox(client, auth_headers):
    assert (await client.get('/api/mailbox/threads', headers=auth_headers('planner'))).status_code == 403


async def test_search_and_order_links_beyond_first_500(client, auth_headers, db_session, mail_order, users):
    po = await conversation(db_session, mail_order, users)
    for i in range(501):
        db_session.add(InboundMessage(
            gmail_message_id=f'other-{i}', rfc822_message_id=f'<{i}@example.invalid>', thread_id=f'other-{i}',
            received_at=NOW + timedelta(days=1, minutes=i), sender='other@example.invalid',
            subject='Newer mail', body='unrelated', status='processed',
        ))
    await db_session.commit()
    url = '/api/mailbox/threads'
    headers = auth_headers('sales')
    first = (await client.get(url, headers=headers)).json()
    assert first['has_more'] and len(first['threads']) == 500
    for params in ({'page': 2}, {'search': 'please see attached'}, {'order_id': str(mail_order.id)},
                   {'search': 'SO-GMAIL'}, {'search': 'PO-4521'}):
        response = await client.get(url, headers=headers, params=params)
        assert response.status_code == 200, response.text
        matches = [thread for thread in response.json()['threads'] if thread['id'] == str(po.id)]
        assert len(matches) == 1, params
        thread = matches[0]
        assert thread['message_count'] == 3
        assert thread['sent_count'] == 1 and thread['snippet'] == 'OK for us'


async def test_only_confirmed_mail_counts_as_sent(client, auth_headers, db_session, mail_order, users):
    po = await conversation(db_session, mail_order, users)
    outbound = OutboundEmail(request_id=mail_order.id, rfc822_message_id='<draft@factory.local>',
                             order_id=mail_order.id, inbound_id=po.id, recipient='buyer@coral.example',
                             subject='Re: PO 4521', body='Draft', created_by=users['sales'].id,
                             created_at=NOW + timedelta(days=1))
    db_session.add(outbound)
    for status in ('draft', 'approved', 'sending', 'unknown', 'failed', 'sent'):
        outbound.status = status
        await db_session.commit()
        response = await client.get('/api/mailbox/threads', headers=auth_headers('sales'))
        thread = response.json()['threads'][0]
        assert thread['sent_count'] == (2 if status == 'sent' else 1)
        assert thread['send_failed'] == (status == 'failed')
        assert thread['delivery_unknown'] == (status == 'unknown')


async def test_prices_are_hidden_without_price_access(client, auth_headers, db_session, mail_order, users, monkeypatch):
    from app.api import mailbox
    po = await conversation(db_session, mail_order, users)
    monkeypatch.setattr(mailbox, 'has', lambda user, capability: False)
    data = (await client.get(f'/api/mailbox/threads/{po.id}', headers=auth_headers('sales'))).json()
    assert data['orders'][0]['lines'][0]['unit_price'] is None


async def test_sync_pulls_mail_now_and_needs_email_access(client, auth_headers, monkeypatch):
    import app.mail.sync as sync

    calls = []

    async def fake_poll():
        calls.append(1)

    monkeypatch.setattr(sync, "poll_once", fake_poll)
    response = await client.post("/api/mailbox/sync", headers=auth_headers("sales"))
    assert response.status_code == 200 and calls == [1]
    assert (await client.post("/api/mailbox/sync", headers=auth_headers("planner"))).status_code == 403


async def test_translates_one_saved_email_only_when_asked(client, auth_headers, db_session, mail_order, users, fake_ai):
    po = await conversation(db_session, mail_order, users)
    po.body = 'Please deliver 1,000 pcs of CORAL-1084 by 05 January 2027.'
    await db_session.commit()
    url = f'/api/mailbox/messages/received/{po.id}/translation?language=zh-Hans'
    fake_ai.add_response(text='请在2027年1月5日前交付1000件 CORAL-1084。')
    response = await client.post(url, headers=auth_headers('sales'))
    assert response.status_code == 200, response.text
    assert response.json() == {'text': '请在2027年1月5日前交付1000件 CORAL-1084。', 'shortened': False, 'numbers_match': True}
    system, email = fake_ai.requests[0]['messages']
    assert 'Simplified Chinese' in system['content'] and email['content'] == po.body
    await db_session.refresh(po)
    assert po.body.startswith('Please deliver')  # the saved email is never changed

    fake_ai.add_response(text='请交付100件 CORAL-1084。')
    assert (await client.post(url, headers=auth_headers('sales'))).json()['numbers_match'] is False


async def test_translation_refuses_unknown_email_language_role_and_empty_text(
    client, auth_headers, db_session, mail_order, users, fake_ai,
):
    po = await conversation(db_session, mail_order, users)
    url = f'/api/mailbox/messages/received/{po.id}/translation'
    assert (await client.post(f'{url}?language=fr', headers=auth_headers('sales'))).status_code == 422
    assert (await client.post(f'{url}?language=ms')).status_code == 401
    unknown = url.replace(str(po.id), str(users['sales'].id))
    assert (await client.post(f'{unknown}?language=ms', headers=auth_headers('sales'))).status_code == 404
    po.body = ' '
    await db_session.commit()
    assert (await client.post(f'{url}?language=ms', headers=auth_headers('sales'))).status_code == 422
    assert fake_ai.requests == []


async def test_translation_shortens_a_long_email_and_reports_ai_problems(
    client, auth_headers, db_session, mail_order, users, fake_ai, monkeypatch,
):
    from app.api import mailbox
    from app.llm.client import DailyCostLimitReached

    po = await conversation(db_session, mail_order, users)
    po.body = 'word ' * 2000
    await db_session.commit()
    url = f'/api/mailbox/messages/received/{po.id}/translation?language=ms'
    fake_ai.add_response(text='perkataan')
    assert (await client.post(url, headers=auth_headers('sales'))).json()['shortened'] is True
    assert len(fake_ai.requests[0]['messages'][1]['content']) <= mailbox.TRANSLATE_CHARS
    fake_ai.add_response(text='perkat', stop_reason='length')
    assert (await client.post(url, headers=auth_headers('sales'))).status_code == 503

    async def limit_reached(*args, **kwargs):
        raise DailyCostLimitReached('limit')

    monkeypatch.setattr(mailbox, 'call_ai', limit_reached)
    assert (await client.post(url, headers=auth_headers('sales'))).status_code == 429
