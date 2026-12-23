"""Tests for the show_ping_mascot user preference (CONTRACT-FU.md)."""

import pytest
from pydantic import ValidationError

from app.schemas.preferences import Preferences, PreferencesPatch


def test_preferences_schema_defaults_and_patch():
    default = Preferences.model_validate({})
    assert default.show_ping_mascot is True
    assert default.popups is True

    patch = PreferencesPatch.model_validate({"show_ping_mascot": False})
    assert patch.model_dump(exclude_none=True) == {"show_ping_mascot": False}

    merged = Preferences.model_validate(default.model_dump() | patch.model_dump(exclude_none=True))
    assert merged.show_ping_mascot is False
    assert merged.popups is True

    with pytest.raises(ValidationError):
        PreferencesPatch.model_validate({"unknown_key": True})


async def test_show_ping_mascot_preference_roundtrip_and_isolation(client, auth_headers):
    planner, manager = auth_headers("planner"), auth_headers("manager")

    initial = await client.get("/api/me/preferences", headers=planner)
    assert initial.status_code == 200, initial.text
    assert initial.json()["show_ping_mascot"] is True
    assert initial.json()["popups"] is True

    updated = await client.patch(
        "/api/me/preferences", headers=planner, json={"show_ping_mascot": False}
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["show_ping_mascot"] is False
    assert updated.json()["popups"] is True  # separate from popups

    # Scoped to the requesting user only
    assert (await client.get("/api/me/preferences", headers=manager)).json()["show_ping_mascot"] is True
    assert (await client.get("/api/me/preferences", headers=planner)).json()["show_ping_mascot"] is False


async def test_tutorial_is_offered_until_it_was_closed_once(client, auth_headers):
    planner, manager = auth_headers("planner"), auth_headers("manager")
    assert (await client.get("/api/me/preferences", headers=planner)).json()["tutorial_seen"] is False
    updated = await client.patch("/api/me/preferences", headers=planner, json={"tutorial_seen": True})
    assert updated.status_code == 200, updated.text
    assert (await client.get("/api/me/preferences", headers=planner)).json()["tutorial_seen"] is True
    # Every person gets the offer once.
    assert (await client.get("/api/me/preferences", headers=manager)).json()["tutorial_seen"] is False
