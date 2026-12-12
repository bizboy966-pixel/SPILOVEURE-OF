import asyncio
from datetime import timedelta

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from mongomock_motor import AsyncMongoMockClient

from identity_core import digest, initialize as identity_initialize, now
from messenger import api as messenger_api
from messenger_core import initialize as messenger_initialize


@pytest.fixture
def phone_app():
    app = FastAPI()
    app.state.db = AsyncMongoMockClient(tz_aware=True).messenger_phone_tests
    app.include_router(messenger_api)

    async def seed():
        db = app.state.db
        await messenger_initialize(db)
        await identity_initialize(db)
        users = [
            {
                "id": "alice", "username": "Alice", "email": "alice@example.com",
                "phone": "+228 90 11 22 33", "country": "Togo",
                "role": "user", "status": "active", "max_level": 1,
                "email_verified": True, "email_verified_address": "alice@example.com",
            },
            {
                "id": "bob", "username": "Bob", "chat_username": "BobChat", "email": "bob@example.com",
                "phone": "+228 91 22 33 44", "country": "Togo",
                "role": "user", "status": "active", "max_level": 1,
                "email_verified": True, "email_verified_address": "bob@example.com",
            },
            {
                # Registered on SPILOVEURE, email verified, but NEVER opened SPILOVEURE Chat.
                "id": "charlie", "username": "Charlie", "chat_username": "CharlieChat", "email": "charlie@example.com",
                "phone": "+228 92 33 44 55", "country": "Togo",
                "role": "user", "status": "active", "max_level": 1,
                "email_verified": True, "email_verified_address": "charlie@example.com",
            },
            {
                # Registered with local phone format + has a Chat session.
                "id": "diana", "username": "Diana", "email": "diana@example.com",
                "phone": "93 44 55 66", "country": "Togo",
                "role": "user", "status": "active", "max_level": 1,
                "email_verified": True, "email_verified_address": "diana@example.com",
            },
            {
                # Blocked by Alice, even though on Chat.
                "id": "eve", "username": "Eve", "email": "eve@example.com",
                "phone": "+228 94 55 66 77", "country": "Togo",
                "role": "user", "status": "active", "max_level": 1,
                "email_verified": True, "email_verified_address": "eve@example.com",
            },
        ]
        for user in users:
            await db.users.insert_one(user)
        for uid in ("alice", "bob", "diana", "eve"):
            await db.identity_chat_sessions.insert_one({
                "id": f"session_{uid}", "digest": digest(f"chat_{uid}"),
                "user_id": uid, "email_digest": digest(f"{uid}@example.com"),
                "revoked": False, "expires_at": now() + timedelta(days=1),
                "absolute_expires_at": now() + timedelta(days=30), "last_seen": now(),
            })
        await db.spv_blocks.insert_one({"user_id": "alice", "peer_id": "eve"})

    asyncio.run(seed())
    with TestClient(app) as client:
        yield client, app.state.db


def call(phone_app, method, path, uid="alice", **kwargs):
    return getattr(phone_app[0], method)(
        "/api/messenger" + path,
        headers={"Cookie": f"spv_chat_session=chat_{uid}"},
        **kwargs,
    )


def test_lookup_phone_recognizes_chat_members_across_formats(phone_app):
    # Full international format
    res = call(phone_app, "get", "/phones/lookup", params={"phone": "+228 91-22-33-44"})
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["on_chat"] is True
    assert body["is_self"] is False
    assert body["person"]["id"] == "bob"
    assert body["person"]["username"] == "BobChat"

    # Local number without country code (matched via caller country Togo -> 228)
    local_res = call(phone_app, "get", "/phones/lookup", params={"phone": "91223344"})
    assert local_res.status_code == 200
    assert local_res.json()["on_chat"] is True
    assert local_res.json()["person"]["id"] == "bob"

    # International query against user stored in local format (Diana)
    diana_res = call(phone_app, "get", "/phones/lookup", params={"phone": "+22893445566"})
    assert diana_res.status_code == 200
    assert diana_res.json()["on_chat"] is True
    assert diana_res.json()["person"]["id"] == "diana"

    # Caller's own phone
    self_res = call(phone_app, "get", "/phones/lookup", params={"phone": "+228 90 11 22 33"})
    assert self_res.status_code == 200
    assert self_res.json()["on_chat"] is True
    assert self_res.json()["is_self"] is True
    assert self_res.json()["person"] is None


def test_lookup_phone_excludes_users_without_chat_unknown_and_blocked(phone_app):
    # Charlie has a SPILOVEURE account but never opened SPILOVEURE Chat
    charlie = call(phone_app, "get", "/phones/lookup", params={"phone": "+228 92 33 44 55"})
    assert charlie.status_code == 200
    assert charlie.json()["on_chat"] is False
    assert charlie.json()["person"] is None

    # Unknown number
    unknown = call(phone_app, "get", "/phones/lookup", params={"phone": "+228 99 88 77 66"})
    assert unknown.status_code == 200
    assert unknown.json()["on_chat"] is False

    # Blocked user
    blocked = call(phone_app, "get", "/phones/lookup", params={"phone": "+228 94 55 66 77"})
    assert blocked.status_code == 200
    assert blocked.json()["on_chat"] is False


def test_batch_match_and_people_phone_search(phone_app):
    res = call(phone_app, "post", "/phones/match", json={
        "phones": [
            "+228 91 22 33 44",  # Bob (on Chat)
            "0022893445566",     # Diana (on Chat)
            "+228 92 33 44 55",  # Charlie (not on Chat)
            "+228 94 55 66 77",  # Eve (blocked)
            "+228 90 11 22 33",  # Alice (self)
            "+228 99 00 00 00",  # Unknown
        ],
    })
    assert res.status_code == 200, res.text
    matches = res.json()["matches"]
    matched_ids = {row["person"]["id"] for row in matches}
    assert matched_ids == {"bob", "diana"}

    people_res = call(phone_app, "get", "/people", params={"q": "+228 91 22 33 44"})
    assert people_res.status_code == 200
    assert [p["id"] for p in people_res.json()] == ["bob"]
