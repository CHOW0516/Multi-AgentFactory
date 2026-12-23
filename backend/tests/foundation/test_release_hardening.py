"""Regression tests for the December 2026 release review: login, audit log, uploads, request limits, broker."""

import asyncio
import csv
import io
import json
import uuid
import zipfile

import pytest
from sqlalchemy import select

from app.api import action_proposals, auth
from app.core.config import settings
from app.core.db import session_scope
from app.core.http_guard import MAX_BODY_BYTES
from app.main import create_app
from app.messaging import broker as broker_module
from app.models import ActionProposal, AuditLog, SourceDocument
from app.orchestrator.outbox import next_stamp
from tests.conftest import run_alembic


@pytest.fixture(autouse=True)
def fresh_login_limits():
    auth.failed_logins.clear()
    yield
    auth.failed_logins.clear()


async def login(client, email, password):
    return await client.post("/api/auth/login", json={"email": email, "password": password})


# ---- login ----
async def test_a_blocked_client_cannot_fill_memory_with_new_emails(client, users):
    auth.failed_logins["client:127.0.0.1"] = auth.deque([auth.time.monotonic()] * auth.MAX_FAILED_LOGINS_PER_CLIENT)
    for number in range(30):
        assert (await login(client, f"nobody{number}@test.local", "x")).status_code == 429
    assert list(auth.failed_logins) == ["client:127.0.0.1"]
    assert (await login(client, "a" * 1_000_000, "x")).status_code == 422


async def test_parallel_guesses_share_one_limit(client, users):
    responses = await asyncio.gather(*(login(client, "manager@test.local", f"guess-{n}") for n in range(12)))
    assert sorted(r.status_code for r in responses) == [401] * auth.MAX_FAILED_LOGINS + [429] * 7


async def test_correct_logins_do_not_use_up_the_shared_address(client, users):
    for _ in range(3):
        assert (await login(client, "manager@test.local", "test-password")).status_code == 200
    assert auth.failed_logins == {}


@pytest.mark.parametrize("password", ["x" * 73, "nul\x00byte"])
async def test_a_password_bcrypt_refuses_is_only_a_wrong_password(client, users, password):
    assert (await login(client, "manager@test.local", password)).status_code == 401


async def test_password_reset_ends_old_sessions_and_stays_out_of_the_audit_log(client, users, auth_headers, db_session):
    token = (await login(client, "store@test.local", "test-password")).json()["access_token"]
    session_headers = {"Authorization": f"Bearer {token}"}
    assert (await client.get("/api/auth/me", headers=session_headers)).status_code == 200

    url = f"/api/users/{users['store'].id}"
    for bad in ("short", "x" * 73):
        response = await client.patch(url, headers=auth_headers("admin"), json={"password": bad})
        assert response.status_code == 422, bad
    assert (await client.patch(url, headers=auth_headers("admin"), json={"password": "a-new-password"})).status_code == 200

    assert (await client.get("/api/auth/me", headers=session_headers)).status_code == 401
    entry = await db_session.scalar(select(AuditLog).where(AuditLog.entity == "users", AuditLog.action == "update"))
    assert entry.after["password"] == "changed"
    history = await client.get("/api/history", headers=auth_headers("manager"))
    assert history.status_code == 200 and "$2b$" not in history.text and "password_hash" not in history.text


async def test_migration_removes_stored_password_hashes(db_session):
    db_session.add_all([
        AuditLog(action="update", entity="users", agent="test", before={"password_hash": "$2b$x", "name": "A"}, after=None),
        AuditLog(action="update", entity="parts", agent="test", before=None, after={"name": "B"}),
    ])
    await db_session.commit()
    await asyncio.to_thread(run_alembic, "downgrade", "0017")
    await asyncio.to_thread(run_alembic, "upgrade", "head")
    async with session_scope() as session:
        rows = {row.entity: row for row in await session.scalars(select(AuditLog))}
    assert rows["users"].before == {"name": "A"}
    assert rows["parts"].after == {"name": "B"}


async def test_audit_export_is_streamed_and_keeps_its_format(client, auth_headers, db_session):
    db_session.add_all([
        AuditLog(action="=SUM(A1)", entity="parts", agent="test", before=None, after={"name": "螺栓", "n": [1, 2.5]}),
        AuditLog(action="update", entity="parts", agent="test", before={}, after=None),
    ])
    await db_session.commit()
    response = await client.get("/api/history/export.csv", headers=auth_headers("manager"))
    rows = list(csv.DictReader(io.StringIO(response.text)))
    by_action = {row["action"]: row for row in rows if row["entity"] == "parts"}
    formula, update = by_action["'=SUM(A1)"], by_action["update"]
    assert json.loads(formula["after"]) == {"name": "螺栓", "n": [1, 2.5]} and "螺栓" in formula["after"]
    assert (formula["before"], update["before"], update["after"]) == ("", "{}", "")
    assert "content-length" not in response.headers  # sent in parts, not built in memory first


# ---- requests ----
async def test_oversized_bodies_are_refused_before_login(client):
    big = b"x" * (MAX_BODY_BYTES + 1)

    async def chunks():  # no Content-Length
        for start in range(0, len(big), 65536):
            yield big[start:start + 65536]

    json_type = {"Content-Type": "application/json"}
    assert (await client.post("/api/auth/login", content=big, headers=json_type)).status_code == 413
    assert (await client.post("/api/auth/login", content=chunks(), headers=json_type)).status_code == 413
    # An anonymous upload gets the small limit; it would be refused anyway.
    assert (await client.post("/api/orders/upload", files={"file": ("a.pdf", big)})).status_code == 413
    assert (await client.get("/api/health")).headers["x-content-type-options"] == "nosniff"


async def test_upload_refuses_a_file_that_is_not_what_its_name_says(client, auth_headers, db_session, monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "document_storage_path", str(tmp_path))
    bomb = io.BytesIO()
    with zipfile.ZipFile(bomb, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("[Content_Types].xml", "")
        archive.writestr("word/document.xml", b"\0" * (101 * 1024 * 1024))
    for name, content in (("po.docx", bomb.getvalue()), ("po.pdf", b"<html>")):
        response = await client.post("/api/orders/upload", headers=auth_headers("sales"), files={"file": (name, content)})
        assert response.status_code == 422, name[:20]
    # A real PDF with a very long name is taken, with the name cut to what the database holds.
    long_name = {"file": ("p" * 400 + ".pdf", b"%PDF-1.7")}
    response = await client.post("/api/orders/upload", headers=auth_headers("sales"), files=long_name)
    assert response.status_code == 201
    assert await db_session.scalar(select(SourceDocument.file_name)) == "p" * 296 + ".pdf"


def test_api_description_is_only_public_in_the_demo(monkeypatch):
    monkeypatch.setattr(settings, "app_mode", "production")
    paths = {getattr(route, "path", None) for route in create_app().routes}
    assert not paths & {"/docs", "/redoc", "/openapi.json"}


# ---- messaging ----
class FakeConnection:
    def __init__(self, fail):
        self.fail, self.closed = fail, False

    async def channel(self):
        await asyncio.sleep(0)
        if self.fail:
            raise ConnectionError("the broker went away")
        return self

    async def declare_exchange(self, name, *args, **kwargs):
        await asyncio.sleep(0)
        return name

    async def close(self):
        self.closed = True


async def test_broker_connects_once_and_recovers_from_a_half_open_connection(monkeypatch):
    opened = []

    async def connect(url):
        opened.append(FakeConnection(fail=not opened))
        return opened[-1]

    monkeypatch.setattr(broker_module.aio_pika, "connect_robust", connect)
    broker = broker_module.RabbitBroker("amqp://test")
    with pytest.raises(ConnectionError):
        await broker.connect()
    assert opened[0].closed

    async def exchange_after_connect():
        await broker.connect()
        return broker.exchange

    assert await asyncio.gather(*(exchange_after_connect() for _ in range(5))) == ["factory"] * 5
    assert len(opened) == 2


def test_outbox_times_always_increase():
    stamps = [next_stamp() for _ in range(1000)]
    assert stamps == sorted(set(stamps))


async def test_bundle_rereads_each_proposal_after_a_reply_commits(client, users, auth_headers, db_session, monkeypatch):
    bundle = uuid.uuid4()
    rows = [
        ActionProposal(requester_id=users["admin"].id, request_id=uuid.uuid4(), kind=kind, target_id=uuid.uuid4(),
                       target_label="x", change={}, baseline={}, bundle_id=bundle, created_at=next_stamp())
        for kind in ("send_reply", "stock_count")
    ]
    db_session.add_all(rows)
    await db_session.commit()
    second = rows[1].id

    async def reply_that_commits(session, proposal, user, decision):
        proposal.status = "applied"
        await session.commit()  # drops the locks; someone else decides the second card now
        async with session_scope() as other:
            (await other.get(ActionProposal, second)).status = "rejected"

    async def must_not_run(*args):
        raise AssertionError("a decided proposal was applied again")

    monkeypatch.setattr(action_proposals, "decide_reply", reply_that_commits)
    monkeypatch.setattr(action_proposals, "apply_proposal", must_not_run)
    response = await client.post(
        f"/api/action-proposals/bundles/{bundle}/decision", headers=auth_headers("admin"), json={"decision": "approve"}
    )
    assert response.status_code == 200, response.text
    assert [item["status"] for item in response.json()] == ["applied", "rejected"]


BAD_INPUT = [
    ("POST", "/api/auth/login", b'{"email": "a\\u0000b", "password": "wrong"}'),
    ("POST", "/api/parts", b'{"part_number": "P-1", "name": "x", "weight_kg": Infinity}'),
    ("POST", "/api/customers", b'{"name": "a\\u0000b", "code": "C-1"}'),
    ("GET", "/api/orders?page=100000000000000000000000", None),
    ("GET", "/api/orders?search=a%00b", None),
    ("GET", "/api/history/export.csv?q=a%00b", None),
    ("GET", "/api/history/export.csv?from=0001-01-01", None),
    ("GET", "/api/dashboard/kpis?from=9999-12-31&to=9999-12-31", None),
]


@pytest.mark.parametrize(("method", "url", "body"), BAD_INPUT)
async def test_values_that_cannot_be_stored_are_a_client_error(client, auth_headers, method, url, body):
    headers = {**auth_headers("admin"), "Content-Type": "application/json"}
    assert (await client.request(method, url, content=body, headers=headers)).status_code == 422


async def test_a_validation_error_does_not_repeat_the_password(client):
    answer = await client.post("/api/auth/login", json={"email": ["x"], "password": "p" * 2000})
    assert answer.status_code == 422 and "ppp" not in answer.text


@pytest.mark.parametrize(("sqlstate", "expected"), [("40P01", True), ("40001", True), ("23505", False)])
def test_a_deadlock_is_retried_but_bad_data_is_not(sqlstate, expected):
    from sqlalchemy.exc import DBAPIError

    from app.messaging.core import is_transient

    original = Exception()
    original.sqlstate = sqlstate
    assert is_transient(DBAPIError("update", {}, original)) is expected
