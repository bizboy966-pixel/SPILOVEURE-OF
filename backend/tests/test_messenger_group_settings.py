import asyncio
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from mongomock_motor import AsyncMongoMockClient

from identity_core import digest, initialize as identity_initialize, now
from messenger import api as messenger_api
from messenger_core import initialize as messenger_initialize
from messenger_social import api as messenger_social_api


@pytest.fixture
def messenger_app():
    app = FastAPI()
    app.state.db = AsyncMongoMockClient(tz_aware=True).group_settings_tests
    app.include_router(messenger_api)
    app.include_router(messenger_social_api, prefix="/api/messenger")

    async def seed():
        db = app.state.db
        await messenger_initialize(db)
        await identity_initialize(db)
        for uid in ("alice", "bob", "eve"):
            await db.users.insert_one({
                "id": uid, "username": uid.title(), "email": f"{uid}@example.com",
                "role": "admin" if uid == "alice" else "user", "status": "active", "max_level": 1,
                "email_verified": True, "email_verified_address": f"{uid}@example.com",
            })
            await db.identity_chat_sessions.insert_one({
                "id": "session_" + uid, "digest": digest("chat_" + uid),
                "user_id": uid, "email_digest": digest(f"{uid}@example.com"),
                "revoked": False, "expires_at": now() + timedelta(days=1),
                "absolute_expires_at": now() + timedelta(days=30), "last_seen": now(),
            })

    asyncio.run(seed())
    with TestClient(app) as client:
        yield client, app.state.db


def call(messenger_app, method, path, uid="alice", **kwargs):
    return getattr(messenger_app[0], method)(
        "/api/messenger" + path,
        headers={"Cookie": "spv_chat_session=chat_" + uid},
        **kwargs,
    )


def create_group(messenger_app):
    response = call(messenger_app, "post", "/conversations", json={
        "kind": "group", "title": "Équipe", "member_ids": ["bob"],
    })
    assert response.status_code == 200, response.text
    return response.json()["id"]


def test_group_permissions_control_sending_and_member_invites(messenger_app):
    cid = create_group(messenger_app)
    update = call(messenger_app, "patch", f"/conversations/{cid}", json={
        "permissions": {"send_messages": "admins", "add_members": True, "edit_info": True},
    })
    assert update.status_code == 200, update.text
    assert update.json()["permissions"]["send_messages"] == "admins"

    blocked_send = call(messenger_app, "post", f"/conversations/{cid}/messages", "bob", json={
        "text": "Je ne peux plus envoyer", "client_id": "blocked",
    })
    assert blocked_send.status_code == 403
    allowed_send = call(messenger_app, "post", f"/conversations/{cid}/messages", json={
        "text": "Message administrateur", "client_id": "admin",
    })
    assert allowed_send.status_code == 200

    added = call(messenger_app, "post", f"/conversations/{cid}/members", "bob", json={
        "user_id": "eve", "action": "add",
    })
    assert added.status_code == 200, added.text
    renamed = call(messenger_app, "patch", f"/conversations/{cid}", "bob", json={"title": "Équipe modifiée"})
    assert renamed.status_code == 200, renamed.text
    assert renamed.json()["title"] == "Équipe modifiée"


def test_group_invite_link_joins_members_and_can_be_revoked(messenger_app):
    cid = create_group(messenger_app)
    created = call(messenger_app, "post", f"/conversations/{cid}/invite-link")
    assert created.status_code == 200, created.text
    token = created.json()["token"]
    assert token

    joined = call(messenger_app, "post", f"/invites/{token}/join", "eve")
    assert joined.status_code == 200, joined.text
    assert "eve" in joined.json()["members"]

    revoked = call(messenger_app, "delete", f"/conversations/{cid}/invite-link")
    assert revoked.status_code == 200
    refused = call(messenger_app, "post", f"/invites/{token}/join", "bob")
    assert refused.status_code == 404


def test_members_cannot_invite_without_the_group_permission(messenger_app):
    cid = create_group(messenger_app)
    added = call(messenger_app, "post", f"/conversations/{cid}/members", "bob", json={
        "user_id": "eve", "action": "add",
    })
    link = call(messenger_app, "post", f"/conversations/{cid}/invite-link", "bob")
    assert added.status_code == 403
    assert link.status_code == 403


def test_only_admin_publishes_official_news_and_read_badge_clears(messenger_app):
    refused = call(messenger_app, "post", "/feed", "bob", json={
        "text": "Actualité non autorisée", "visibility": "public", "attachments": [],
    })
    assert refused.status_code == 403

    empty = call(messenger_app, "post", "/feed", json={
        "title": "", "text": "", "visibility": "public", "attachments": [],
    })
    assert empty.status_code == 400

    published = call(messenger_app, "post", "/feed", json={
        "title": "Protégez votre compte",
        "content_type": "tip",
        "text": "Activez la vérification de votre adresse e-mail.",
        "visibility": "contacts", "attachments": [],
    })
    assert published.status_code == 200, published.text
    news = published.json()
    assert news["is_official"] is True
    assert news["visibility"] == "public"
    assert news["author_name"] == "SPILOVEURE"
    assert news["title"] == "Protégez votre compte"
    assert news["content_type"] == "tip"
    assert news["text"] == "Activez la vérification de votre adresse e-mail."

    visible = call(messenger_app, "get", "/feed", "eve")
    assert visible.status_code == 200
    assert [post["id"] for post in visible.json()] == [news["id"]]
    unread = call(messenger_app, "get", "/feed/unread-count", "eve").json()
    assert unread == {"count": 1, "can_publish": False}

    marked = call(messenger_app, "post", "/feed/read", "eve", json={"post_id": news["id"]})
    assert marked.status_code == 200
    assert marked.json()["count"] == 0
    assert call(messenger_app, "get", "/feed/unread-count", "alice").json()["can_publish"] is True


def test_chat_appearance_settings_persist_per_user_and_validate(messenger_app):
    defaults = call(messenger_app, "get", "/settings").json()
    assert defaults["wallpaper"] == "classic"
    assert defaults["display_name_color"] == "default"
    assert defaults["bubble_radius"] == 10

    saved = call(messenger_app, "patch", "/settings", json={
        "appearance": "dark",
        "message_color": "violet",
        "font_scale": 1.25,
        "wallpaper": "lavender",
        "display_name_color": "gold",
        "bubble_radius": 12,
    })
    assert saved.status_code == 200, saved.text
    assert saved.json()["appearance"] == "dark"
    assert saved.json()["message_color"] == "violet"
    assert saved.json()["font_scale"] == 1.25
    assert saved.json()["wallpaper"] == "lavender"
    assert saved.json()["display_name_color"] == "gold"
    assert saved.json()["bubble_radius"] == 12

    other_user = call(messenger_app, "get", "/settings", "bob").json()
    assert other_user["wallpaper"] == "classic"
    assert other_user["display_name_color"] == "default"
    assert other_user["bubble_radius"] == 10
    assert call(messenger_app, "patch", "/settings", json={"wallpaper": "unknown"}).status_code == 422
    assert call(messenger_app, "patch", "/settings", json={"message_color": "unknown"}).status_code == 422
    assert call(messenger_app, "patch", "/settings", json={"display_name_color": "unknown"}).status_code == 422
    assert call(messenger_app, "patch", "/settings", json={"bubble_radius": 9}).status_code == 422
    assert call(messenger_app, "patch", "/settings", json={"bubble_radius": 30}).status_code == 422


def test_privacy_rules_support_contact_exceptions_and_are_user_scoped(messenger_app):
    defaults = call(messenger_app, "get", "/privacy").json()
    assert defaults["phone_number"]["mode"] == "everyone"
    assert defaults["online_presence"]["mode"] == "everyone"
    assert "read_receipts" in defaults

    db = messenger_app[1]
    asyncio.run(db.spv_contacts.insert_one({
        "user_id": "alice", "peer_id": "bob", "status": "accepted",
    }))
    saved = call(messenger_app, "patch", "/privacy/profile_photo", json={
        "mode": "contacts", "excluded_users": ["bob"],
    })
    assert saved.status_code == 200, saved.text
    assert saved.json()["profile_photo"] == {
        "mode": "contacts", "excluded_users": ["bob"],
    }
    assert call(messenger_app, "patch", "/privacy/profile_photo", json={
        "mode": "contacts", "excluded_users": ["eve"],
    }).status_code == 400
    assert call(messenger_app, "get", "/privacy", "bob").json()["profile_photo"]["mode"] == "everyone"
    assert call(messenger_app, "patch", "/privacy/unknown", json={
        "mode": "nobody", "excluded_users": [],
    }).status_code == 404


def test_privacy_rules_hide_profile_data_and_restrict_messages(messenger_app):
    db = messenger_app[1]
    asyncio.run(db.users.update_one({"id": "bob"}, {"$set": {
        "profile_photo": "https://example.test/bob.png",
    }}))
    asyncio.run(db.spv_presence.insert_one({
        "user_id": "bob", "online_count": 1, "last_seen": now(),
    }))
    asyncio.run(db.spv_settings.update_one({"user_id": "bob"}, {"$set": {
        "privacy_rules.profile_photo": {"mode": "nobody", "excluded_users": []},
        "privacy_rules.online_presence": {"mode": "nobody", "excluded_users": []},
        "privacy_rules.messages": {"mode": "nobody", "excluded_users": []},
    }, "$setOnInsert": {"user_id": "bob"}}, upsert=True))

    people = call(messenger_app, "get", "/people?q=Bob").json()
    bob = next(person for person in people if person["id"] == "bob")
    assert bob["avatar"] == ""
    assert bob["online"] is False
    assert bob["last_seen"] is None

    created = call(messenger_app, "post", "/conversations", json={
        "kind": "private", "member_ids": ["bob"],
    })
    assert created.status_code == 200, created.text
    rejected = call(messenger_app, "post", f"/conversations/{created.json()['id']}/messages", json={
        "text": "Message qui doit être refusé", "client_id": "privacy-block",
    })
    assert rejected.status_code == 403


def test_privacy_rules_limit_invitations_and_saved_music(messenger_app):
    db = messenger_app[1]
    asyncio.run(db.spv_settings.update_one({"user_id": "bob"}, {"$set": {
        "privacy_rules.invitations": {"mode": "nobody", "excluded_users": []},
        "privacy_rules.saved_music": {"mode": "nobody", "excluded_users": []},
    }, "$setOnInsert": {"user_id": "bob"}}, upsert=True))
    invitation = call(messenger_app, "post", "/contacts/bob")
    assert invitation.status_code == 403

    asyncio.run(db.spv_contacts.insert_one({
        "user_id": "alice", "peer_id": "bob", "status": "accepted",
    }))
    asyncio.run(db.spv_statuses.insert_one({
        "id": "bob-music-status", "author_id": "bob", "sender_id": "bob",
        "author_name": "Bob", "text": "Écoutez ce titre", "attachments": [],
        "music_title": "Titre privé", "music_artist": "Artiste privé",
        "music_display": "title", "created_at": now(),
        "expires_at": datetime.now(timezone.utc) + timedelta(hours=1),
        "viewed_by": [], "liked_by": [],
    }))
    statuses = call(messenger_app, "get", "/statuses").json()
    status = next(item for item in statuses if item["id"] == "bob-music-status")
    assert "music_title" not in status
    assert "music_artist" not in status
