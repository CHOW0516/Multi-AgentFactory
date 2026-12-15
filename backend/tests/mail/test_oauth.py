import secrets
from datetime import UTC, datetime, timedelta
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
from sqlalchemy import func, select

from app.mail import google, oauth, sync
from app.models import AuditLog, Notification, User
from app.models.mail import MailConnection, MailOAuthState


async def start(client, headers):
    response = await client.post('/api/integrations/google/connect/start', headers=headers,
                                 json={'redirect_uri': 'http://127.0.0.1:49321/oauth/google/callback'})
    assert response.status_code == 200
    query = parse_qs(urlsplit(response.json()['authorization_url']).query)
    assert set(query['scope'][0].split()) == set(google.SCOPES)
    assert query['code_challenge_method'] == ['S256']
    assert set(query['prompt'][0].split()) == {'select_account', 'consent'}  # admin picks the account
    return query['state'][0]


async def test_admin_pkce_single_use_state_encrypted_and_redacted(client, auth_headers, db_session, gmail, caplog):
    headers = auth_headers('admin')
    state = await start(client, headers)
    row = await db_session.scalar(select(MailOAuthState))
    assert row.encrypted_verifier and row.state_digest != state
    response = await client.post('/api/integrations/google/connect/complete', headers=headers,
                                 json={'code': secrets.token_urlsafe(24), 'state': state})
    assert response.status_code == 200, response.text
    assert response.json()['account_email'] == 'organisation@example.invalid'
    connection = await db_session.scalar(select(MailConnection))
    if connection.encrypted_token == gmail.refresh:
        pytest.fail('Refresh credential was stored without encryption')
    for value in (gmail.access, gmail.refresh):
        if value in response.text or value in caplog.text:
            pytest.fail('Credential leaked in an API response or logs')
    audits = str([item.after for item in await db_session.scalars(select(AuditLog))])
    if gmail.access in audits or gmail.refresh in audits:
        pytest.fail('Credential leaked into audit rows')
    response = await client.post('/api/integrations/google/connect/complete', headers=headers,
                                 json={'code': secrets.token_urlsafe(24), 'state': state})
    assert response.status_code == 400


@pytest.mark.parametrize('redirect', ['http://192.168.1.10:8000/oauth/google/callback', 'https://evil.invalid/callback',
                                    'http://127.0.0.1:49321/other', 'http://user@127.0.0.1:49321/oauth/google/callback'])
async def test_rejects_non_loopback_redirect(client, auth_headers, gmail, redirect):
    response = await client.post('/api/integrations/google/connect/start', headers=auth_headers('admin'), json={'redirect_uri': redirect})
    assert response.status_code == 400


async def test_state_bound_to_admin_expiry_and_disconnect(client, auth_headers, db_session, gmail, users):
    headers = auth_headers('admin')
    state = await start(client, headers)
    other = User(name='Other admin', email='other@example.invalid', password_hash='unused', role='admin')
    db_session.add(other)
    await db_session.commit()
    with pytest.raises(ValueError):
        await oauth.complete(db_session, other, secrets.token_urlsafe(24), state)
    await db_session.rollback()
    row = await db_session.scalar(select(MailOAuthState))
    row.expires_at = datetime.now(UTC) - timedelta(seconds=1)
    await db_session.commit()
    response = await client.post('/api/integrations/google/connect/complete', headers=headers, json={'code': 'unused', 'state': state})
    assert response.status_code == 400
    state = await start(client, headers)
    await client.post('/api/integrations/google/disconnect', headers=headers)
    response = await client.post('/api/integrations/google/connect/complete', headers=headers, json={'code': 'unused', 'state': state})
    assert response.status_code == 400


@pytest.mark.parametrize('role', ['manager', 'sales', 'planner', 'store'])
async def test_connect_admin_only(client, auth_headers, gmail, role):
    assert (await client.get('/api/integrations/google/status', headers=auth_headers(role))).status_code == 403
    assert (await client.post('/api/integrations/google/disconnect', headers=auth_headers(role))).status_code == 403


@pytest.mark.parametrize('revoked', [False, True])
async def test_expired_revoked_no_hot_loop_and_reconnect(client, auth_headers, db_session, connection, gmail, users, revoked):
    if revoked:
        gmail.routes[('GET', '/gmail/v1/users/me/history')] = lambda request: httpx.Response(401)
    else:
        gmail.routes[('POST', '/token')] = lambda request: httpx.Response(400, json={'error': 'invalid_grant'})
    await sync.poll_once()
    await db_session.refresh(connection)
    assert connection.status == ('revoked' if revoked else 'expired')
    assert connection.encrypted_token is None
    count = len(gmail.calls)
    await sync.poll_once()
    assert len(gmail.calls) == count
    assert await db_session.scalar(select(func.count()).select_from(Notification).where(Notification.user_id == users['admin'].id)) == 1
    gmail.routes.clear()
    state = await start(client, auth_headers('admin'))
    response = await client.post('/api/integrations/google/connect/complete', headers=auth_headers('admin'),
                                 json={'code': secrets.token_urlsafe(24), 'state': state})
    assert response.status_code == 200 and response.json()['status'] == 'connected'


async def test_missing_key_refuses_start(client, auth_headers, gmail, monkeypatch):
    from pydantic import SecretStr

    from app.core.config import settings
    monkeypatch.setattr(settings, 'mail_token_key', SecretStr(''))
    response = await client.post('/api/integrations/google/connect/start', headers=auth_headers('admin'),
                                 json={'redirect_uri': 'http://127.0.0.1:49321/oauth/google/callback'})
    assert response.status_code == 400
    assert 'MAIL_TOKEN_KEY' in response.json()['detail']


async def test_scopes_cannot_expand(client, auth_headers, gmail):
    gmail.routes[('POST', '/token')] = lambda request: httpx.Response(200, json={
        'access_token': gmail.access, 'refresh_token': gmail.refresh, 'scope': ' '.join(google.SCOPES) + ' https://mail.google.com/'})
    state = await start(client, auth_headers('admin'))
    response = await client.post('/api/integrations/google/connect/complete', headers=auth_headers('admin'), json={'code': 'unused', 'state': state})
    assert response.status_code == 400
