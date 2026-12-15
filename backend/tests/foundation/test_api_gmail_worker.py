"""Gmail polling belongs to one worker in each deployment layout."""

import asyncio
from unittest.mock import AsyncMock

import pytest

from app import cloud_workers, main
from app.agents.order import mail
from app.api import chat


@pytest.mark.parametrize(
    ("source", "poll_in_api", "embed_workers", "expect_poll"),
    [
        ("gmail", True, False, True),
        ("gmail", False, False, False),
        ("imap", True, False, False),
        ("gmail", True, True, False),
    ],
)
async def test_api_gmail_worker(monkeypatch, source, poll_in_api, embed_workers, expect_poll):
    monkeypatch.setattr(main.settings, "mail_source", source)
    monkeypatch.setattr(main.settings, "gmail_poll_in_api", poll_in_api)
    monkeypatch.setenv("EMBED_WORKERS", "true" if embed_workers else "false")
    monkeypatch.setattr(chat, "chat_worker", AsyncMock())
    monkeypatch.setattr(main, "get_broker", lambda: AsyncMock())
    monkeypatch.setattr(cloud_workers, "start_embedded_workers", AsyncMock(return_value=[]))
    started = asyncio.Event()
    stopped = asyncio.Event()

    async def poll():
        started.set()
        try:
            await asyncio.Future()
        finally:
            stopped.set()

    monkeypatch.setattr(mail, "poll_periodically", poll)
    async with main.lifespan(main.app):
        await asyncio.sleep(0)
        assert started.is_set() is expect_poll

    assert stopped.is_set() is expect_poll
    assert cloud_workers.start_embedded_workers.await_count == int(embed_workers)
