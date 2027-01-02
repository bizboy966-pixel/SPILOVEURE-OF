"""Web push notifications for newly visible official announcements."""
from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timezone


log = logging.getLogger("official_news_notifications")
_BACKFILL_KEY = "official_announcement_push_backfill_v1"
_WATCH_INTERVAL_SECONDS = 20


def _due_query(now: datetime) -> dict:
    return {
        "active": True,
        "push_notified_at": {"$exists": False},
        "$and": [
            {"$or": [
                {"starts_at": {"$exists": False}},
                {"starts_at": None},
                {"starts_at": {"$lte": now}},
            ]},
            {"$or": [
                {"ends_at": {"$exists": False}},
                {"ends_at": None},
                {"ends_at": {"$gte": now}},
            ]},
        ],
    }


async def initialize_announcement_push_notifications(db) -> None:
    """Do not send pushes for announcements already visible before rollout."""
    if await db.app_settings.find_one({"key": _BACKFILL_KEY}, {"_id": 1}):
        return

    now = datetime.now(timezone.utc)
    await db.announcements.update_many(
        {
            "active": True,
            "push_notified_at": {"$exists": False},
            "$or": [
                {"starts_at": {"$exists": False}},
                {"starts_at": None},
                {"starts_at": {"$lte": now}},
            ],
        },
        {"$set": {
            "push_notified_at": now,
            "push_notification_skipped": "already_visible_at_rollout",
        }},
    )
    await db.app_settings.update_one(
        {"key": _BACKFILL_KEY},
        {"$setOnInsert": {"key": _BACKFILL_KEY, "done_at": now}},
        upsert=True,
    )


async def notify_visible_announcement(db, announcement_id: str) -> bool:
    """Claim one newly visible announcement and send its Web Push once."""
    now = datetime.now(timezone.utc)
    announcement = await db.announcements.find_one_and_update(
        {"id": announcement_id, **_due_query(now)},
        {"$set": {"push_notified_at": now}},
    )
    if not announcement:
        return False

    title = str(announcement.get("title") or "Nouvelle annonce officielle").strip()
    body = str(announcement.get("message") or "").strip()
    link = f"/community?announcement_id={announcement_id}"
    try:
        from push_helper import push_to_all_web_registered

        await push_to_all_web_registered(
            db,
            title=title[:120],
            body=body[:800] or "Consultez la nouvelle annonce officielle.",
            link=link,
            data={"kind": "official_announcement", "announcement_id": announcement_id},
            tag=f"official-announcement-{announcement_id}",
        )
    except Exception:
        log.exception("announcement push failed for %s", announcement_id)
    return True


async def announcement_push_watcher(db) -> None:
    """Deliver scheduled announcements when their start time makes them visible."""
    while True:
        try:
            now = datetime.now(timezone.utc)
            async for announcement in db.announcements.find(
                _due_query(now), {"_id": 0, "id": 1},
            ).limit(100):
                await notify_visible_announcement(db, announcement["id"])
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("announcement push watcher failed")
        await asyncio.sleep(_WATCH_INTERVAL_SECONDS)
