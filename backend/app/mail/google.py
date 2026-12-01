"""Fixed Google endpoints. Never log credentials or provider error descriptions."""
import asyncio
from contextlib import asynccontextmanager
from datetime import UTC, datetime

import httpx
from cryptography.fernet import Fernet, InvalidToken

from app.core.config import settings

SCOPES = ('https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/gmail.send')
TOKEN_URL = 'https://oauth2.googleapis.com/token'
GMAIL_URL = 'https://gmail.googleapis.com/gmail/v1/users/me'


class GoogleError(Exception):
    def __init__(self, reason, *, state='error', uncertain=False, http_status=None):
        super().__init__(reason)
        self.state, self.uncertain = state, uncertain
        self.http_status = http_status


def cipher():
    try:
        key = settings.mail_token_key.get_secret_value()
        if not key:
            raise ValueError()
        return Fernet(key.encode('ascii'))
    except (ValueError, UnicodeError):
        raise ValueError('MAIL_TOKEN_KEY must be a valid Fernet key; Gmail is disabled') from None


def encrypt(value):
    return cipher().encrypt(value.encode()).decode('ascii')


def decrypt(value):
    try:
        return cipher().decrypt(value.encode('ascii')).decode()
    except (InvalidToken, UnicodeError, AttributeError):
        raise GoogleError('Stored mailbox credential cannot be decrypted; reconnect') from None


def http_client():
    return httpx.AsyncClient(timeout=20, follow_redirects=False)


async def request(client, method, url, *, sending=False, **kwargs):
    for attempt in range(3):
        try:
            response = await client.request(method, url, **kwargs)
        except httpx.RequestError:
            if sending or attempt == 2:
                raise GoogleError('Google connection failed', uncertain=sending) from None
            await asyncio.sleep(2**attempt)
            continue
        if response.status_code == 400:
            try:
                invalid = response.json().get('error') == 'invalid_grant'
            except ValueError:
                invalid = False
            if invalid:
                raise GoogleError('Google authorization expired; reconnect', state='expired')
        if response.status_code == 401:
            raise GoogleError('Google authorization revoked; reconnect', state='revoked')
        if response.status_code == 429 or response.status_code >= 500:
            if sending or attempt == 2:
                raise GoogleError('Google temporarily unavailable', uncertain=sending and response.status_code >= 500)
            try:
                delay = min(30, max(1, float(response.headers.get('Retry-After', 2**attempt))))
            except ValueError:
                delay = 2**attempt
            await asyncio.sleep(delay)
            continue
        if not response.is_success:
            raise GoogleError(f'Google request refused (HTTP {response.status_code})', http_status=response.status_code)
        try:
            result = response.json()
            if not isinstance(result, dict):
                raise ValueError()
            return result
        except ValueError:
            raise GoogleError('Invalid Google response', uncertain=sending) from None
    raise AssertionError('unreachable')


def oauth_configured():
    cipher()
    if not settings.google_client_id or not settings.google_client_secret.get_secret_value():
        raise ValueError('Google Desktop client credentials are not configured')


@asynccontextmanager
async def authenticated(connection):
    oauth_configured()
    if not connection or not connection.encrypted_token or connection.status in ('expired', 'revoked'):
        raise GoogleError('Mailbox is not connected', state='revoked')
    async with http_client() as client:
        data = await request(client, 'POST', TOKEN_URL, data={
            'grant_type': 'refresh_token', 'refresh_token': decrypt(connection.encrypted_token),
            'client_id': settings.google_client_id, 'client_secret': settings.google_client_secret.get_secret_value(),
        })
        access = data.get('access_token')
        if not isinstance(access, str) or not access:
            raise GoogleError('Google did not return an access credential')
        client.headers['Authorization'] = f'Bearer {access}'
        yield client


async def mailbox_problem(session, connection, error):
    from app.core.permissions import users_with
    from app.orchestrator.outbox import notify_once
    changed = connection.status != error.state or connection.last_error != str(error)
    since = datetime.now(UTC).isoformat()
    connection.status, connection.last_error = error.state, str(error)
    if error.state in ('expired', 'revoked'):
        connection.encrypted_token = None
    if not changed:
        return
    await notify_once(session, await users_with(session, 'mail.connect'), 'mail_connection',
                      'Shared Gmail needs attention', str(error), '/settings',
                      dedupe_key=f'gmail:{connection.id}:{error.state}:{since}', severity='warning', actionable=True)
