"""Someone else's wrong guesses must not lock a person out, and guessing from many addresses must still be stopped."""

import httpx
import pytest

from app.api import auth


@pytest.fixture(autouse=True)
def _clear_login_memory():
    auth.failed_logins.clear()
    yield
    auth.failed_logins.clear()


async def login_from(client, address, password):
    transport = httpx.ASGITransport(app=client._transport.app, client=(address, 1234))
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as other:
        answer = await other.post("/api/auth/login", json={"email": "manager@test.local", "password": password})
    return answer.status_code


async def test_wrong_guesses_elsewhere_do_not_lock_the_person_out(client, users):
    guesses = [await login_from(client, "10.0.0.9", "nope") for _ in range(auth.MAX_FAILED_LOGINS + 1)]
    assert guesses == [401] * auth.MAX_FAILED_LOGINS + [429]
    assert await login_from(client, "10.0.0.9", "test-password") == 429  # the guesser learns nothing more
    assert await login_from(client, "10.0.0.1", "test-password") == 200


async def test_the_answer_says_how_long_to_wait(client, users, monkeypatch):
    clock = [1000.0]
    monkeypatch.setattr(auth.time, "monotonic", lambda: clock[0])
    wrong = {"email": "manager@test.local", "password": "nope"}
    for _ in range(auth.MAX_FAILED_LOGINS):
        await client.post("/api/auth/login", json=wrong)
    clock[0] += 5 * 60
    assert "Try again in 10 minute(s)." in (await client.post("/api/auth/login", json=wrong)).text
    clock[0] += 10 * 60
    assert (await client.post("/api/auth/login", json={**wrong, "password": "test-password"})).status_code == 200


async def test_guessing_from_many_addresses_is_stopped(client, users, monkeypatch):
    monkeypatch.setattr(auth, "MAX_FAILED_LOGINS_PER_EMAIL", 4)
    for number in range(4):
        assert await login_from(client, f"10.0.1.{number}", "nope") == 401
    assert await login_from(client, "10.0.2.1", "test-password") == 429
