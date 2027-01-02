from __future__ import annotations

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock
import uuid

import pytest
from fastapi import HTTPException
from mongomock_motor import AsyncMongoMockClient


@pytest.mark.asyncio
async def test_announcement_push_claims_once_and_targets_the_announcement(monkeypatch):
    import official_news_notifications
    import push_helper

    db = AsyncMongoMockClient().spiloveure
    announcement_id = str(uuid.uuid4())
    await db.announcements.insert_one({
        "id": announcement_id,
        "title": "Nouvelle annonce",
        "message": "Un message publié.",
        "active": True,
        "created_at": datetime.now(timezone.utc),
    })
    send = AsyncMock(return_value={"queued": True})
    monkeypatch.setattr(push_helper, "push_to_all_web_registered", send)

    assert await official_news_notifications.notify_visible_announcement(db, announcement_id)
    assert not await official_news_notifications.notify_visible_announcement(db, announcement_id)

    send.assert_awaited_once()
    kwargs = send.await_args.kwargs
    assert kwargs["link"] == f"/community?announcement_id={announcement_id}"
    assert kwargs["data"] == {
        "kind": "official_announcement",
        "announcement_id": announcement_id,
    }
    assert kwargs["tag"] == f"official-announcement-{announcement_id}"
    assert (await db.announcements.find_one({"id": announcement_id}))["push_notified_at"]


@pytest.mark.asyncio
async def test_scheduled_announcement_waits_until_visible(monkeypatch):
    import official_news_notifications
    import push_helper

    db = AsyncMongoMockClient().spiloveure
    announcement_id = "scheduled-news"
    await db.announcements.insert_one({
        "id": announcement_id,
        "title": "Annonce planifiée",
        "message": "Visible plus tard.",
        "active": True,
        "starts_at": datetime.now(timezone.utc) + timedelta(days=1),
    })
    send = AsyncMock(return_value={"queued": True})
    monkeypatch.setattr(push_helper, "push_to_all_web_registered", send)

    assert not await official_news_notifications.notify_visible_announcement(db, announcement_id)
    assert send.await_count == 0

    await db.announcements.update_one(
        {"id": announcement_id},
        {"$set": {"starts_at": datetime.now(timezone.utc) - timedelta(seconds=1)}},
    )
    assert await official_news_notifications.notify_visible_announcement(db, announcement_id)
    assert send.await_count == 1


@pytest.mark.asyncio
async def test_rollout_backfill_does_not_notify_already_visible_announcements(monkeypatch):
    import official_news_notifications
    import push_helper

    db = AsyncMongoMockClient().spiloveure
    announcement_id = "existing-news"
    await db.announcements.insert_one({
        "id": announcement_id,
        "title": "Déjà visible",
        "message": "Pas un nouvel événement.",
        "active": True,
        "created_at": datetime.now(timezone.utc) - timedelta(days=2),
    })
    send = AsyncMock(return_value={"queued": True})
    monkeypatch.setattr(push_helper, "push_to_all_web_registered", send)

    await official_news_notifications.initialize_announcement_push_notifications(db)
    assert not await official_news_notifications.notify_visible_announcement(db, announcement_id)
    assert send.await_count == 0


@pytest.mark.asyncio
async def test_broadcast_uses_all_registered_web_tokens_without_activation_filter(monkeypatch):
    import push_helper

    class TokenCollection:
        def find(self, query, _projection):
            assert query == {"platform": {"$in": ["web", "pwa"]}}
            return self

        def __aiter__(self):
            async def rows():
                yield {"token": "activated-web-token"}
                yield {"token": "pending-pwa-token"}
            return rows()

    db = SimpleNamespace(push_tokens=TokenCollection())
    send = AsyncMock(return_value={"requested": 2, "success": 2, "failure": 0})
    monkeypatch.setattr(push_helper, "_send", send)

    result = await push_helper.push_to_all_web_registered(
        db, title="Nouvelle", body="À découvrir", link="/community", wait=True,
    )

    assert result["requested"] == 2
    assert send.await_args.args[1] == ["activated-web-token", "pending-pwa-token"]


@pytest.mark.asyncio
async def test_ad_approval_pushes_once_with_the_published_ad_link(monkeypatch):
    import ads
    import push_helper

    ad_id = "new-ad-1"
    ad = {
        "id": ad_id, "user_id": "creator", "status": "pending_admin_review",
        "title": "Campagne visible", "description": "Description",
        "duration_days": 2, "price": 10, "target_countries": ["TG"],
    }

    class AdsCollection:
        async def find_one(self, query, _projection=None):
            return dict(ad) if query.get("id") == ad_id else None

        async def update_one(self, query, update):
            if ad.get("id") != query.get("id") or ad.get("status") != query.get("status"):
                return SimpleNamespace(modified_count=0)
            ad.update(update["$set"])
            return SimpleNamespace(modified_count=1)

    db = SimpleNamespace(ads=AdsCollection())
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(db=db)))
    monkeypatch.setattr(ads, "_initialise_reactor_pool", AsyncMock())
    monkeypatch.setattr(ads, "record_admin_operation_change", AsyncMock())
    send = AsyncMock(return_value={"queued": True})
    monkeypatch.setattr(push_helper, "push_to_all_web_registered", send)

    published = await ads.admin_approve(ad_id, request, {"id": "admin"})
    assert published["status"] == "published"
    with pytest.raises(HTTPException):
        await ads.admin_approve(ad_id, request, {"id": "admin"})

    send.assert_awaited_once()
    kwargs = send.await_args.kwargs
    assert kwargs["link"] == f"/ads?ad_id={ad_id}"
    assert kwargs["data"] == {"kind": "ad_published", "ad_id": ad_id}
    assert kwargs["exclude_user_id"] == "creator"
    assert kwargs["target_countries"] == ["TG"]


@pytest.mark.asyncio
async def test_enabling_task_option_notifies_once_with_direct_option_link(monkeypatch):
    import push_helper
    import special_tasks

    db = AsyncMongoMockClient().spiloveure
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(db=db)))
    monkeypatch.setattr(special_tasks, "record_admin_operation_change", AsyncMock())
    send = AsyncMock(return_value={"queued": True})
    monkeypatch.setattr(push_helper, "push_to_all_web_registered", send)
    payload = special_tasks.ConfigUpdate(
        action_types={
            "video": {
                "enabled": True, "price_per_action": 10,
                "min_qty": 1, "max_qty": 10,
            },
        },
        distribution_percentage=70,
    )

    await special_tasks.admin_set_config(payload, request, {"id": "admin"})
    await special_tasks.admin_set_config(payload, request, {"id": "admin"})

    send.assert_awaited_once()
    kwargs = send.await_args.kwargs
    assert kwargs["link"] == "/special-task-create?option=video"
    assert kwargs["data"] == {"kind": "special_task_option", "action_type": "video"}
    assert "Regarder une vidéo" in kwargs["body"]


@pytest.mark.asyncio
async def test_special_task_notification_claims_once_for_all_registered_devices(monkeypatch):
    import push_helper
    import special_tasks

    db = AsyncMongoMockClient().spiloveure
    task_id = "published-task"
    await db.special_tasks.insert_one({
        "id": task_id, "user_id": "creator", "status": "active",
        "action_type": "video", "network": "youtube", "reward_per_action": 25,
    })
    await db.users.insert_many([
        {"id": "creator", "status": "active", "max_level": 1},
        {"id": "active-member", "status": "active", "max_level": 1},
        {"id": "pending-member", "status": "pending", "max_level": 0},
    ])
    monkeypatch.setattr(special_tasks, "feature_enabled", AsyncMock(return_value=True))
    send = AsyncMock(return_value={"queued": True})
    monkeypatch.setattr(push_helper, "push_to_all_web_registered", send)

    first = await special_tasks.notify_new_special_task(db, task_id)
    second = await special_tasks.notify_new_special_task(db, task_id)

    assert first == 2
    assert second == 0
    send.assert_awaited_once()
    kwargs = send.await_args.kwargs
    assert kwargs["link"] == f"/tasks-more?task={task_id}"
    assert kwargs["data"] == {"kind": "special_task_new", "task_id": task_id}
    assert kwargs["exclude_user_id"] == "creator"
    assert await db.notifications.count_documents({"meta.task_id": task_id}) == 2


@pytest.mark.asyncio
async def test_web_push_country_filter_keeps_pending_members_in_ad_audience(monkeypatch):
    import push_helper

    db = AsyncMongoMockClient().spiloveure
    await db.users.insert_many([
        {"id": "tg-active", "country": "TG", "status": "active", "max_level": 1},
        {"id": "tg-pending", "country": "TG", "status": "pending", "max_level": 0},
        {"id": "bj-active", "country": "BJ", "status": "active", "max_level": 1},
    ])
    await db.push_tokens.insert_many([
        {"user_id": "tg-active", "platform": "web", "token": "tg-web-token"},
        {"user_id": "tg-pending", "platform": "pwa", "token": "tg-pwa-token"},
        {"user_id": "bj-active", "platform": "web", "token": "bj-web-token"},
        {"user_id": "tg-active", "platform": "android", "token": "native-token"},
    ])
    send = AsyncMock(return_value={"requested": 2, "success": 2, "failure": 0})
    monkeypatch.setattr(push_helper, "_send", send)

    result = await push_helper.push_to_all_web_registered(
        db, title="Campagne", body="Visible", target_countries=["tg"], wait=True,
    )

    assert result["requested"] == 2
    assert send.await_args.args[1] == ["tg-web-token", "tg-pwa-token"]
