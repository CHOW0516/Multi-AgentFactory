import uuid
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from sqlalchemy import func, select

from app.api import action_proposals
from app.core.permissions import load_capabilities
from app.mail.outbound import draft_email, reconcile_unknown
from app.models import AuditLog, DepartmentPermission, SourceDocument
from app.models.mail import OutboundEmail


async def proposal(session, users, order, *, document_ids=()):
    actor = await load_capabilities(session, users['sales'])
    row = await draft_email(session, actor, order.id, uuid.uuid4(), document_ids=document_ids)
    result = await action_proposals.draft(session, actor, 'send_email', {'outbound_id': str(row.id)}, order.id, uuid.uuid4())
    await session.commit()
    return row, result


async def test_send_requires_capability_and_is_idempotent(client, auth_headers, db_session, users, mail_order, connection, gmail):
    row, action = await proposal(db_session, users, mail_order)
    response = await client.post(f'/api/action-proposals/{action.id}/decision', headers=auth_headers('planner'), json={'decision': 'approve'})
    assert response.status_code == 403
    for _ in range(2):
        response = await client.post(f'/api/action-proposals/{action.id}/decision', headers=auth_headers('sales'), json={'decision': 'approve'})
        assert response.status_code == 200, response.text
        assert response.json()['result']['status'] == 'sent'
    await db_session.refresh(row)
    assert row.status == 'sent' and row.attempts == 1 and row.sent_at
    assert gmail.calls.count(('POST', '/gmail/v1/users/me/messages/send')) == 1


@pytest.mark.parametrize('mode,status', [('refused','failed'), ('timeout','unknown'), ('server','unknown')])
async def test_failure_unknown_and_sent_reconciliation(client, auth_headers, db_session, users, mail_order, connection, gmail, mode, status):
    row, action = await proposal(db_session, users, mail_order)
    def send(request):
        if mode == 'timeout':
            raise httpx.ReadTimeout('synthetic timeout', request=request)
        return httpx.Response(403 if mode == 'refused' else 503)
    gmail.routes[('POST', '/gmail/v1/users/me/messages/send')] = send
    response = await client.post(f'/api/action-proposals/{action.id}/decision', headers=auth_headers('sales'), json={'decision':'approve'})
    assert response.status_code == 200
    assert response.json()['result']['status'] == status
    await db_session.refresh(row)
    assert row.status == status and row.sent_at is None
    assert gmail.calls.count(('POST', '/gmail/v1/users/me/messages/send')) == 1
    if status == 'unknown':
        row.sending_at = datetime.now(UTC) - timedelta(minutes=2)
        await db_session.commit()
        gmail.routes[('GET', '/gmail/v1/users/me/messages')] = {'messages':[{'id':'found-in-sent'}]}
        async with gmail.client() as client:
            await reconcile_unknown(client)
        await db_session.refresh(row)
        assert row.status == 'sent' and row.gmail_message_id == 'found-in-sent'
        assert gmail.calls.count(('POST', '/gmail/v1/users/me/messages/send')) == 1


async def test_unknown_without_match_fails_after_window_no_resend(client, auth_headers, db_session, users, mail_order, connection, gmail):
    row, action = await proposal(db_session, users, mail_order)
    row.status, row.sending_at, row.attempts = 'unknown', datetime.now(UTC)-timedelta(minutes=11), 1
    await db_session.commit()
    async with gmail.client() as transport:
        await reconcile_unknown(transport)
    await db_session.refresh(row)
    assert row.status == 'failed'
    assert not any(path.endswith('/send') for _, path in gmail.calls)


async def test_request_id_dedupe_and_recipient_injection(client, auth_headers, db_session, mail_order, connection, gmail):
    payload = {'order_id':str(mail_order.id), 'request_id':str(uuid.uuid4())}
    responses = [await client.post('/api/emails/outbound', headers=auth_headers('sales'), json=payload) for _ in range(2)]
    assert all(response.status_code == 201 for response in responses)
    assert responses[0].json()['id'] == responses[1].json()['id']
    assert responses[0].json()['recipient'] == 'buyer@example.invalid'
    assert await db_session.scalar(select(func.count()).select_from(OutboundEmail)) == 1
    response = await client.post('/api/emails/outbound', headers=auth_headers('sales'), json=payload | {'recipient':'attacker@example.invalid'})
    assert response.status_code == 422


async def test_recipient_record_change_and_wrong_order_attachment_refused(client, auth_headers, db_session, users, mail_order, connection, gmail):
    row, action = await proposal(db_session, users, mail_order)
    row.recipient = 'attacker@example.invalid'
    await db_session.commit()
    response = await client.post(f'/api/action-proposals/{action.id}/decision', headers=auth_headers('sales'), json={'decision':'approve'})
    assert response.status_code == 409
    assert not any(path.endswith('/send') for _, path in gmail.calls)
    audit = await db_session.scalar(select(AuditLog).where(AuditLog.action == 'decide_action', AuditLog.entity_id == str(action.id)))
    assert audit.after['status'] == 'stale'
    document = SourceDocument(file_name='other.pdf',file_path='other.pdf',mime_type='application/pdf')
    db_session.add(document)
    await db_session.commit()
    response = await client.post('/api/emails/outbound', headers=auth_headers('sales'), json={
        'order_id':str(mail_order.id),'request_id':str(uuid.uuid4()),'document_ids':[str(document.id)]})
    assert response.status_code == 400


async def test_reject_never_sends_and_explicit_resend_is_only_draft(client, auth_headers, db_session, users, mail_order, connection, gmail):
    row, action = await proposal(db_session, users, mail_order)
    response = await client.post(f'/api/action-proposals/{action.id}/decision', headers=auth_headers('sales'), json={'decision':'reject'})
    assert response.status_code == 200 and not any(path.endswith('/send') for _, path in gmail.calls)
    row.status, row.attempts, row.sending_at = 'unknown', 1, datetime.now(UTC)
    await db_session.commit()
    payload = {'request_id':str(uuid.uuid4())}
    response = await client.post(f'/api/emails/outbound/{row.id}/resend', headers=auth_headers('sales'), json=payload)
    assert response.status_code == 409
    response = await client.post(f'/api/emails/outbound/{row.id}/resend', headers=auth_headers('sales'), json=payload | {'acknowledge_unknown':True})
    assert response.status_code == 201 and response.json()['status'] == 'draft'
    assert response.json()['rfc822_message_id'] != row.rfc822_message_id
    assert not any(path.endswith('/send') for _, path in gmail.calls)


async def test_decided_email_cannot_leak_after_view_permission_removed(client, auth_headers, db_session, users, mail_order, connection, gmail):
    row, action = await proposal(db_session, users, mail_order)
    response = await client.post(f'/api/action-proposals/{action.id}/decision', headers=auth_headers('sales'), json={'decision':'approve'})
    assert response.status_code == 200
    grant = await db_session.scalar(select(DepartmentPermission).where(DepartmentPermission.role == 'sales', DepartmentPermission.capability == 'email.view'))
    await db_session.delete(grant)
    await db_session.commit()
    response = await client.post(f'/api/action-proposals/{action.id}/decision', headers=auth_headers('sales'), json={'decision':'approve'})
    assert response.status_code == 403
    assert gmail.calls.count(('POST', '/gmail/v1/users/me/messages/send')) == 1
