import secrets
from datetime import UTC, datetime

import httpx
import pytest
from cryptography.fernet import Fernet
from pydantic import SecretStr

from app.core.config import settings
from app.mail import google, oauth
from app.models import Customer, Order, SourceDocument
from app.models.mail import MailConnection


@pytest.fixture
def gmail(monkeypatch, tmp_path):
    monkeypatch.setattr(settings, 'mail_source', 'gmail')
    monkeypatch.setattr(settings, 'mail_token_key', SecretStr(Fernet.generate_key().decode()))
    monkeypatch.setattr(settings, 'google_client_id', 'desktop-test.apps.googleusercontent.com')
    monkeypatch.setattr(settings, 'google_client_secret', SecretStr(secrets.token_urlsafe(32)))
    monkeypatch.setattr(settings, 'document_storage_path', str(tmp_path))
    calls, routes = [], {}
    # All credentials are generated in memory per test. No live Google secrets or recorded tokens.
    access, refresh = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
    def handler(request):
        key = request.method, request.url.path
        calls.append(key)
        if key in routes:
            result = routes[key]
            return result(request) if callable(result) else httpx.Response(200, json=result)
        if request.url.path == '/token':
            return httpx.Response(200, json={'access_token': access, 'refresh_token': refresh, 'scope': ' '.join(google.SCOPES)})
        if request.url.path.endswith('/profile'):
            return httpx.Response(200, json={'emailAddress': 'organisation@example.invalid', 'historyId': '100'})
        if request.url.path.endswith('/messages/send'):
            return httpx.Response(200, json={'id': 'sent-1', 'threadId': 'thread-1'})
        if request.url.path.endswith('/messages'):
            return httpx.Response(200, json={'messages': []})
        if request.url.path.endswith('/history'):
            return httpx.Response(200, json={'historyId': '101', 'history': []})
        raise AssertionError('Unexpected fake Google request')
    def client():
        return httpx.AsyncClient(transport=httpx.MockTransport(handler), timeout=1)
    monkeypatch.setattr(google, 'http_client', client)
    monkeypatch.setattr(oauth, 'http_client', client)
    return type('FakeGmail', (), {'calls': calls, 'routes': routes, 'access': access, 'refresh': refresh, 'client': staticmethod(client)})()


@pytest.fixture
async def connection(db_session, gmail):
    row = MailConnection(account_email='organisation@example.invalid', encrypted_token=google.encrypt(gmail.refresh),
                         scopes=list(google.SCOPES), status='connected', history_id='100')
    db_session.add(row)
    await db_session.commit()
    return row


@pytest.fixture
async def mail_order(db_session, gmail):
    customer = Customer(code='GMAIL', name='Gmail buyer', email='buyer@example.invalid')
    document = SourceDocument(file_name='po.pdf', file_path='po.pdf', mime_type='application/pdf')
    db_session.add_all([customer, document])
    await db_session.flush()
    order = Order(order_number='SO-GMAIL', customer_id=customer.id, source_document_id=document.id,
                  status='VERIFIED', due_date=datetime.now(UTC).date())
    db_session.add(order)
    await db_session.commit()
    return order
