"""'Send by Gmail' on an order's customer reply: real send, at most once, then the order moves on."""
import base64
import email
import json
import uuid
from datetime import UTC, datetime
from email import policy

import httpx
from sqlalchemy import func, select

from app.core.config import settings
from app.models import ActionProposal, CustomerMessage, WorkflowRun
from app.models.mail import InboundMessage, OutboundEmail

SEND = ('POST', '/gmail/v1/users/me/messages/send')
TEXT = 'Hello,\n\nThank you for your purchase order.\n\nWe confirm delivery of purchase order CORAL-PO-20277 by 13 December 2026.\n\nBest regards,\nSales'


async def drafted(db_session, order, *, inbound=False):
    order.status = 'REPLY_DRAFTED'
    db_session.add(WorkflowRun(order_id=order.id, state='REPLY_DRAFTED', attempts={}))
    message = CustomerMessage(order_id=order.id, subject='Purchase order CORAL-PO-20277', draft_text=TEXT, status='draft')
    db_session.add(message)
    if inbound:
        db_session.add(InboundMessage(gmail_message_id='g-po', rfc822_message_id='<po-1@coral.example>', thread_id='t-po',
                                      received_at=datetime.now(UTC), sender='Coral Buyer <buyer@coral.example>',
                                      subject='PO CORAL-PO-20277', body='See attached', order_id=order.id))
    await db_session.commit()
    return message


def sent_mail(gmail_request):
    data = json.loads(gmail_request.content)
    return data, email.message_from_bytes(base64.urlsafe_b64decode(data['raw']), policy=policy.default)


async def test_send_by_gmail_replies_on_the_po_thread_and_moves_the_order(
    client, auth_headers, db_session, mail_order, connection, gmail
):
    message = await drafted(db_session, mail_order, inbound=True)
    seen = []
    gmail.routes[SEND] = lambda request: seen.append(request) or httpx.Response(200, json={'id': 'sent-9', 'threadId': 't-po'})
    base = f'/api/orders/{mail_order.id}/customer-message'

    preview = (await client.get(base, headers=auth_headers('sales'))).json()
    assert preview['send_to'] == 'buyer@coral.example' and preview['can_send_by_gmail'] is True
    actions = (await client.get(f'/api/orders/{mail_order.id}', headers=auth_headers('sales'))).json()['progress']['actions']
    labels = {action['code']: action['label'] for action in actions}
    assert labels['send_reply'] == 'Approve and send by Gmail' and 'mark_reply_sent' not in labels
    assert preview['requires_gmail']
    assert (await client.post(base + '/sent', headers=auth_headers('sales'))).status_code == 409
    await db_session.refresh(mail_order)
    assert mail_order.status == 'REPLY_DRAFTED'

    approval = {'message_id': str(message.id), 'recipient': 'old@example.test'}
    stale = await client.post(base + '/send', headers=auth_headers('sales'), json=approval)
    assert stale.status_code == 409 and not seen
    approval['recipient'] = preview['send_to']
    response = await client.post(base + '/send', headers=auth_headers('sales'), json=approval)
    assert response.status_code == 200, response.text
    assert response.json()['status'] == 'sent_by_gmail'
    data, wire = sent_mail(seen[0])
    assert data['threadId'] == 't-po'
    assert wire['To'] == 'buyer@coral.example' and wire['Subject'] == 'Re: PO CORAL-PO-20277'
    assert wire['In-Reply-To'] == '<po-1@coral.example>'
    assert 'CORAL-PO-20277 by 13 December 2026' in wire.get_content()
    await db_session.refresh(mail_order)
    assert mail_order.status == 'CUSTOMER_REPLIED'

    again = await client.post(base + '/send', headers=auth_headers('sales'))
    assert again.status_code == 200
    assert gmail.calls.count(SEND) == 1
    await db_session.refresh(message)
    assert message.status == 'sent_by_gmail'


async def test_without_po_email_it_goes_to_the_customer_on_record(client, auth_headers, db_session, mail_order, connection, gmail):
    await drafted(db_session, mail_order)
    seen = []
    gmail.routes[SEND] = lambda request: seen.append(request) or httpx.Response(200, json={'id': 's', 'threadId': 't'})
    response = await client.post(f'/api/orders/{mail_order.id}/customer-message/send', headers=auth_headers('sales'))
    assert response.status_code == 200, response.text
    data, wire = sent_mail(seen[0])
    assert wire['To'] == 'buyer@example.invalid' and wire['Subject'] == 'Purchase order CORAL-PO-20277'
    assert 'threadId' not in data and wire['In-Reply-To'] is None


async def test_uncertain_send_is_never_repeated(client, auth_headers, db_session, mail_order, connection, gmail):
    message = await drafted(db_session, mail_order)
    def timeout(request):
        raise httpx.ReadTimeout('synthetic', request=request)
    gmail.routes[SEND] = timeout
    url = f'/api/orders/{mail_order.id}/customer-message/send'
    first = await client.post(url, headers=auth_headers('sales'))
    assert first.status_code == 409 and 'Sent folder' in first.json()['detail']
    second = await client.post(url, headers=auth_headers('sales'))
    assert second.status_code == 409
    assert gmail.calls.count(SEND) == 1
    await db_session.refresh(message)
    assert message.status == 'draft'

    # The mailbox check later finds it in Sent: the next press only updates the order.
    row = await db_session.scalar(select(OutboundEmail))
    row.status = 'sent'
    await db_session.commit()
    third = await client.post(url, headers=auth_headers('sales'))
    assert third.status_code == 200 and third.json()['status'] == 'sent_by_gmail'
    assert gmail.calls.count(SEND) == 1


async def test_refused_send_can_be_tried_again(client, auth_headers, db_session, mail_order, connection, gmail):
    await drafted(db_session, mail_order)
    gmail.routes[SEND] = lambda request: httpx.Response(403)
    url = f'/api/orders/{mail_order.id}/customer-message/send'
    first = await client.post(url, headers=auth_headers('sales'))
    assert first.status_code == 502 and 'nothing reached the customer' in first.json()['detail']
    gmail.routes[SEND] = {'id': 'ok', 'threadId': 't'}
    second = await client.post(url, headers=auth_headers('sales'))
    assert second.status_code == 200, second.text
    assert gmail.calls.count(SEND) == 2
    assert await db_session.scalar(select(func.count()).select_from(OutboundEmail)) == 2


async def test_refusals_send_nothing(client, auth_headers, db_session, mail_order, connection, gmail, monkeypatch):
    await drafted(db_session, mail_order)
    url = f'/api/orders/{mail_order.id}/customer-message/send'
    assert (await client.post(url, headers=auth_headers('store'))).status_code == 403
    monkeypatch.setattr(settings, 'mail_source', 'imap')
    response = await client.post(url, headers=auth_headers('sales'))
    assert response.status_code == 409 and 'MAIL_SOURCE' in response.json()['detail']
    preview = (await client.get(f'/api/orders/{mail_order.id}/customer-message', headers=auth_headers('sales'))).json()
    assert preview['can_send_by_gmail'] is False
    actions = (await client.get(f'/api/orders/{mail_order.id}', headers=auth_headers('sales'))).json()['progress']['actions']
    assert 'send_reply' not in {action['code'] for action in actions}
    monkeypatch.setattr(settings, 'mail_source', 'gmail')
    connection.status = 'expired'
    await db_session.commit()
    response = await client.post(url, headers=auth_headers('sales'))
    assert response.status_code == 409 and 'Reconnect' in response.json()['detail']
    assert gmail.calls.count(SEND) == 0


async def test_manual_confirmation_without_gmail(client, auth_headers, db_session, mail_order, gmail, monkeypatch):
    monkeypatch.setattr(settings, 'mail_source', 'imap')
    await drafted(db_session, mail_order)
    response = await client.post(f'/api/orders/{mail_order.id}/customer-message/sent', headers=auth_headers('sales'))
    assert response.status_code == 200 and response.json()['status'] == 'sent_by_sales'
    await db_session.refresh(mail_order)
    assert mail_order.status == 'CUSTOMER_REPLIED'
    assert gmail.calls.count(SEND) == 0


async def test_unknown_po_thread_still_sends_without_the_thread(client, auth_headers, db_session, mail_order, connection, gmail):
    """The PO's Gmail thread is not in this mailbox (other Google account, or deleted): Google answers 404."""
    await drafted(db_session, mail_order, inbound=True)
    seen = []
    def send(request):
        seen.append(request)
        if 'threadId' in json.loads(request.content):
            return httpx.Response(404)
        return httpx.Response(200, json={'id': 'sent-1', 'threadId': 'new-thread'})
    gmail.routes[SEND] = send
    response = await client.post(f'/api/orders/{mail_order.id}/customer-message/send', headers=auth_headers('sales'))
    assert response.status_code == 200, response.text
    assert len(seen) == 2
    data, wire = sent_mail(seen[1])
    assert 'threadId' not in data and wire['In-Reply-To'] == '<po-1@coral.example>'


async def test_other_refusals_are_not_resent(client, auth_headers, db_session, mail_order, connection, gmail):
    await drafted(db_session, mail_order, inbound=True)
    gmail.routes[SEND] = lambda request: httpx.Response(403)
    response = await client.post(f'/api/orders/{mail_order.id}/customer-message/send', headers=auth_headers('sales'))
    assert response.status_code == 502
    assert gmail.calls.count(SEND) == 1


async def ask_ping_to_send(client, auth_headers, fake_ai, order, role='sales'):
    fake_ai.add_response(tool_uses=[{'name': 'propose_send_reply', 'input': {'order_number': order.order_number}}])
    fake_ai.add_response(text='Tap Send by Gmail on the card to send it.')
    response = await client.post('/api/chat', headers=auth_headers(role) | {'accept': 'application/x-ndjson'},
                                 json={'message': 'Send the reply to the customer', 'request_id': str(uuid.uuid4())})
    assert response.status_code == 200, response.text


async def test_ping_card_sends_the_reply_only_after_the_tap(
    client, auth_headers, db_session, mail_order, connection, gmail, fake_ai, monkeypatch
):
    monkeypatch.setattr(settings, 'chat_actions_enabled', True)
    message = await drafted(db_session, mail_order, inbound=True)
    seen = []
    gmail.routes[SEND] = lambda request: seen.append(request) or httpx.Response(200, json={'id': 'sent-9', 'threadId': 't-po'})
    await ask_ping_to_send(client, auth_headers, fake_ai, mail_order)
    proposal = await db_session.scalar(select(ActionProposal).where(ActionProposal.kind == 'send_reply'))
    assert proposal is not None and proposal.status == 'pending'
    assert proposal.change['recipient'] == 'buyer@coral.example' and proposal.change['body'] == TEXT
    assert not seen  # Ping never sends by itself.

    url = f'/api/action-proposals/{proposal.id}/decision'
    assert (await client.post(url, headers=auth_headers('planner'), json={'decision': 'approve'})).status_code == 403
    response = await client.post(url, headers=auth_headers('sales'), json={'decision': 'approve'})
    assert response.status_code == 200, response.text
    assert response.json()['status'] == 'applied'
    data, wire = sent_mail(seen[0])
    assert data['threadId'] == 't-po' and wire['To'] == 'buyer@coral.example'
    await db_session.refresh(mail_order)
    await db_session.refresh(message)
    assert mail_order.status == 'CUSTOMER_REPLIED' and message.status == 'sent_by_gmail'
    again = await client.post(url, headers=auth_headers('sales'), json={'decision': 'approve'})
    assert again.status_code == 200 and gmail.calls.count(SEND) == 1


async def test_ping_card_refused_by_google_can_be_tapped_again(
    client, auth_headers, db_session, mail_order, connection, gmail, fake_ai, monkeypatch
):
    monkeypatch.setattr(settings, 'chat_actions_enabled', True)
    await drafted(db_session, mail_order)
    gmail.routes[SEND] = lambda request: httpx.Response(403)
    await ask_ping_to_send(client, auth_headers, fake_ai, mail_order)
    proposal = await db_session.scalar(select(ActionProposal).where(ActionProposal.kind == 'send_reply'))
    url = f'/api/action-proposals/{proposal.id}/decision'
    first = await client.post(url, headers=auth_headers('sales'), json={'decision': 'approve'})
    assert first.status_code == 502 and 'nothing reached the customer' in first.json()['detail']
    await db_session.refresh(proposal)
    assert proposal.status == 'pending'
    gmail.routes[SEND] = {'id': 'ok', 'threadId': 't'}
    second = await client.post(url, headers=auth_headers('sales'), json={'decision': 'approve'})
    assert second.status_code == 200 and second.json()['status'] == 'applied'
    await db_session.refresh(mail_order)
    assert mail_order.status == 'CUSTOMER_REPLIED'


async def test_ping_card_is_not_offered_when_there_is_nothing_to_send(
    client, auth_headers, db_session, mail_order, connection, gmail, fake_ai, monkeypatch
):
    monkeypatch.setattr(settings, 'chat_actions_enabled', True)
    await ask_ping_to_send(client, auth_headers, fake_ai, mail_order)
    assert await db_session.scalar(select(func.count()).select_from(ActionProposal)) == 0
