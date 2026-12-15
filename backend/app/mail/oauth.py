"""Backend-held PKCE, with an Electron-owned IPv4 loopback callback."""
import base64
import hashlib
import secrets
from datetime import UTC, datetime, timedelta
from urllib.parse import urlencode, urlsplit

from sqlalchemy import delete, select, text

from app.core.audit import write_audit
from app.core.config import settings
from app.models.mail import MailConnection, MailOAuthState

from .google import (
    GMAIL_URL,
    SCOPES,
    TOKEN_URL,
    GoogleError,
    decrypt,
    encrypt,
    http_client,
    oauth_configured,
    request,
)


async def lock_mailbox(session):
    await session.execute(text("SELECT pg_advisory_xact_lock(hashtextextended('gmail.connection', 0))"))


def redirect_uri(value):
    try:
        url = urlsplit(value)
        valid = (url.scheme == 'http' and url.hostname == '127.0.0.1' and url.port is not None
                 and 1024 <= url.port <= 65535 and url.path == '/oauth/google/callback'
                 and not url.username and not url.password and not url.query and not url.fragment)
    except ValueError:
        valid = False
    if not valid:
        raise ValueError('Use the Electron IPv4 loopback callback on an ephemeral port')
    return value


async def start(session, admin, redirect):
    oauth_configured()
    if settings.mail_source != 'gmail':
        raise ValueError('Set MAIL_SOURCE=gmail before connecting the shared mailbox')
    redirect = redirect_uri(redirect)
    now = datetime.now(UTC)
    await session.execute(delete(MailOAuthState).where(MailOAuthState.expires_at < now))
    state, verifier = secrets.token_urlsafe(32), secrets.token_urlsafe(64)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b'=').decode()
    session.add(MailOAuthState(state_digest=hashlib.sha256(state.encode()).hexdigest(), admin_id=admin.id,
                              encrypted_verifier=encrypt(verifier), redirect_uri=redirect,
                              expires_at=now + timedelta(minutes=10)))
    await session.commit()
    return {'authorization_url': 'https://accounts.google.com/o/oauth2/v2/auth?' + urlencode({
        'client_id': settings.google_client_id, 'redirect_uri': redirect, 'response_type': 'code',
        'scope': ' '.join(SCOPES), 'state': state, 'code_challenge': challenge,
        'code_challenge_method': 'S256', 'access_type': 'offline', 'prompt': 'select_account consent',  # always let the admin pick which Google account to connect
        'include_granted_scopes': 'false',
    })}


async def complete(session, admin, code, state):
    oauth_configured()
    if settings.mail_source != 'gmail' or not 1 <= len(code) <= 4096 or not 20 <= len(state) <= 200:
        raise ValueError('Invalid or expired Google connection request')
    row = await session.scalar(select(MailOAuthState).where(
        MailOAuthState.state_digest == hashlib.sha256(state.encode()).hexdigest()).with_for_update())
    now = datetime.now(UTC)
    if not row or row.admin_id != admin.id or row.consumed_at or row.expires_at <= now:
        raise ValueError('Invalid or expired Google connection request')
    verifier, redirect = decrypt(row.encrypted_verifier), row.redirect_uri
    row.consumed_at, row.encrypted_verifier = now, ''
    # Consume even on timeout; reconnect creates a fresh state instead of reusing a code.
    await session.commit()
    async with http_client() as client:
        token = await request(client, 'POST', TOKEN_URL, data={
            'client_id': settings.google_client_id, 'client_secret': settings.google_client_secret.get_secret_value(),
            'code': code, 'code_verifier': verifier, 'redirect_uri': redirect, 'grant_type': 'authorization_code',
        })
        if set(str(token.get('scope', '')).split()) != set(SCOPES):
            raise ValueError('Google must grant exactly the two configured Gmail scopes')
        if not isinstance(token.get('refresh_token'), str) or not isinstance(token.get('access_token'), str):
            raise ValueError('Google did not provide offline access; reconnect with consent')
        client.headers['Authorization'] = 'Bearer ' + token['access_token']
        profile = await request(client, 'GET', GMAIL_URL + '/profile')
    address = profile.get('emailAddress', '')
    if not isinstance(address, str) or len(address) > 254 or '@' not in address or any(c in address for c in '\r\n'):
        raise GoogleError('Google returned an invalid mailbox profile')
    await lock_mailbox(session)
    await session.refresh(row)
    if row.expires_at <= datetime.now(UTC):
        raise ValueError('Google connection request expired or disconnected; start again')
    connection = await session.scalar(select(MailConnection).with_for_update())
    if connection is None:
        connection = MailConnection(account_email=address, scopes=list(SCOPES), status='connected')
        session.add(connection)
    elif connection.account_email.casefold() != address.casefold():
        connection.account_email = address
        connection.scopes = list(SCOPES)
        connection.history_id = None
        connection.last_sync_at = None
    connection.encrypted_token, connection.status, connection.last_error = encrypt(token['refresh_token']), 'connected', None
    await session.flush()
    await write_audit(session, admin, 'connect_mailbox', 'mail_connection', connection.id,
                      after={'account_email': address, 'status': 'connected'})
    await session.commit()
    return connection


async def disconnect(session, admin):
    await lock_mailbox(session)
    now = datetime.now(UTC)
    for state in await session.scalars(select(MailOAuthState)):
        state.expires_at, state.encrypted_verifier = now, ''
    connection = await session.scalar(select(MailConnection).with_for_update())
    if connection:
        connection.encrypted_token, connection.status = None, 'revoked'
        connection.last_error = 'Disconnected by admin'
        await write_audit(session, admin, 'disconnect_mailbox', 'mail_connection', connection.id,
                          after={'status': 'revoked'})
    await session.commit()
