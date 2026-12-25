import asyncio
from datetime import datetime, timedelta, timezone

from fastapi import FastAPI
from fastapi.testclient import TestClient
from mongomock_motor import AsyncMongoMockClient

from identity_core import digest, initialize as identity_initialize, now
import messenger as messenger_module
from messenger import api as messenger_api
from messenger_core import initialize as messenger_initialize


def make_app():
    app = FastAPI()
    app.state.db = AsyncMongoMockClient(tz_aware=True).conversation_pagination_tests
    app.include_router(messenger_api)

    async def seed():
        db = app.state.db
        await messenger_initialize(db)
        await identity_initialize(db)
        await db.users.insert_one({
            "id": "alice", "username": "Alice", "email": "alice@example.com",
            "role": "user", "status": "active", "email_verified": True,
            "email_verified_address": "alice@example.com",
        })
        await db.identity_chat_sessions.insert_one({
            "id": "session_alice", "digest": digest("chat_alice"), "user_id": "alice",
            "email_digest": digest("alice@example.com"), "revoked": False,
            "expires_at": now() + timedelta(days=1),
            "absolute_expires_at": now() + timedelta(days=30), "last_seen": now(),
        })
        base = datetime(2026, 12, 1, tzinfo=timezone.utc)
        for index in range(325):
            await db.spv_conversations.insert_one({
                "id": f"conv-{index:03d}", "kind": "group", "title": f"Discussion {index}",
                "members": ["alice"], "admins": ["alice"], "owner_id": "alice",
                "created_at": (base + timedelta(seconds=index)).isoformat(),
                "updated_at": (base + timedelta(seconds=index)).isoformat(),
            })
        await db.spv_preferences.insert_one({
            "user_id": "alice", "conversation_id": "conv-010", "archived": True,
        })
        await db.spv_preferences.insert_one({
            "user_id": "alice", "conversation_id": "conv-011", "deleted": True,
        })

    asyncio.run(seed())
    return app


def test_conversation_pages_retrieve_more_than_300_rows_without_gaps_or_duplicates():
    app = make_app()
    with TestClient(app) as client:
        headers = {"Cookie": "spv_chat_session=chat_alice"}
        rows = []
        cursor = None
        while True:
            params = {"limit": 75}
            if cursor:
                params["cursor"] = cursor
            response = client.get("/api/messenger/conversations", params=params, headers=headers)
            assert response.status_code == 200, response.text
            page = response.json()
            rows.extend(page["items"])
            cursor = page["next_cursor"]
            if cursor is None:
                break

        ids = [row["id"] for row in rows]
        assert len(ids) == 323
        assert len(set(ids)) == 323
        assert "conv-010" not in ids
        assert "conv-011" not in ids
        assert ids[0] == "conv-324"
        assert ids[-1] == "conv-000"
        assert sum(row["archived"] for row in rows) == 0


def test_first_conversation_page_does_not_build_an_extra_view_batch(monkeypatch):
    app = make_app()
    original_view = messenger_module.conversation_view
    viewed = 0

    async def counted_view(*args, **kwargs):
        nonlocal viewed
        viewed += 1
        return await original_view(*args, **kwargs)

    monkeypatch.setattr(messenger_module, "conversation_view", counted_view)
    with TestClient(app) as client:
        response = client.get(
            "/api/messenger/conversations",
            params={"limit": 50},
            headers={"Cookie": "spv_chat_session=chat_alice"},
        )

    assert response.status_code == 200, response.text
    assert len(response.json()["items"]) == 50
    assert response.json()["next_cursor"]
    assert viewed == 50


def test_archived_pages_scan_past_active_conversations_and_invalid_cursor_is_rejected():
    app = make_app()
    with TestClient(app) as client:
        headers = {"Cookie": "spv_chat_session=chat_alice"}
        response = client.get(
            "/api/messenger/conversations",
            params={"archived": "true", "limit": 10},
            headers=headers,
        )
        assert response.status_code == 200, response.text
        assert [row["id"] for row in response.json()["items"]] == ["conv-010"]
        assert response.json()["next_cursor"] is None

        invalid = client.get(
            "/api/messenger/conversations",
            params={"limit": 10, "cursor": "not-a-valid-cursor"},
            headers=headers,
        )
        assert invalid.status_code == 400
