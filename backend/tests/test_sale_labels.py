from __future__ import annotations

from datetime import datetime, timezone
from unittest.mock import AsyncMock

import pytest
from mongomock_motor import AsyncMongoMockClient

import activity_stats
import matrix
import push_helper
import server


class _Request:
    def __init__(self, db):
        self.app = type("App", (), {"state": type("State", (), {"db": db})()})()


@pytest.mark.asyncio
async def test_activity_stats_shows_direct_and_level_sales_labels():
    db = AsyncMongoMockClient(tz_aware=True).sale_labels_activity
    date = datetime(2026, 2, 4, 12, tzinfo=timezone.utc)
    await db.users.insert_many([
        {"id": "direct-user", "username": "direct_user"},
        {"id": "team-user", "username": "team_user"},
    ])
    await db.commissions.insert_many([
        {
            "user_id": "owner", "from_user_id": "direct-user", "kind": "direct",
            "level": 1, "amount": 2000, "profit_share": 2000, "created_at": date,
        },
        {
            "user_id": "owner", "from_user_id": "team-user",
            "kind": "spillover_beneficiary", "level": 2,
            "amount": 1000, "profit_share": 1000, "created_at": date,
        },
    ])

    result = await activity_stats.activity_day(
        _Request(db), date="2026-02-04", user={"id": "owner"},
    )

    assert result["transactions"]["parrainage"][0]["label"] == "Vente niveau 1"
    assert result["transactions"]["parrainage"][0]["from_username"] == "direct_user"
    assert result["transactions"]["equipe"][0]["label"] == "Vente niveau 2"
    assert result["transactions"]["equipe"][0]["from_username"] == "team_user"


@pytest.mark.asyncio
async def test_transaction_history_uses_sales_labels_and_keeps_source_username():
    db = AsyncMongoMockClient(tz_aware=True).sale_labels_history
    await db.users.insert_many([
        {"id": "owner", "username": "owner"},
        {"id": "direct-user", "username": "direct_user", "sponsor_id": "owner"},
        {"id": "team-user", "username": "team_user", "sponsor_id": "someone-else"},
    ])
    await db.commissions.insert_many([
        {
            "id": "direct-sale", "user_id": "owner", "from_user_id": "direct-user",
            "kind": "direct", "level": 1, "amount": 2000,
            "created_at": datetime(2026, 1, 1, tzinfo=timezone.utc),
        },
        {
            "id": "level-two-sale", "user_id": "owner", "from_user_id": "team-user",
            "kind": "direct", "level": 2, "amount": 1000,
            "created_at": datetime(2026, 1, 2, tzinfo=timezone.utc),
        },
    ])

    history = await server._build_transaction_history(db, "owner")
    sales = [item for item in history if item["type"].startswith("commission_")]

    labels_by_source = {item["from_username"]: item["label"] for item in sales}
    assert labels_by_source == {
        "direct_user": "Vente niveau 1",
        "team_user": "Vente niveau 2",
    }


@pytest.mark.asyncio
async def test_level_one_notification_uses_sales_copy_and_source_username(monkeypatch):
    db = AsyncMongoMockClient(tz_aware=True).sale_labels_notification
    await db.users.insert_many([
        {
            "id": "seller", "username": "seller", "max_level": 1,
            "balance_profit": 0, "balance_upgrade": 0,
        },
        {
            "id": "buyer", "username": "buyer", "sponsor_id": "seller",
            "max_level": 0, "balance_profit": 0, "balance_upgrade": 0,
        },
    ])
    push = AsyncMock()
    monkeypatch.setattr(push_helper, "push_to_user", push)

    await matrix.distribute_commission(
        db, "buyer", "seller", None, level=1, is_spillover=False,
    )

    notification = await db.notifications.find_one({"user_id": "seller"})
    assert notification["title"] == "💰 Vente niveau 1"
    assert "@buyer" in notification["body"]
    sale_pushes = [
        call.kwargs for call in push.await_args_list
        if "Vente niveau 1" in call.kwargs.get("title", "")
    ]
    assert len(sale_pushes) == 1
    assert "@buyer" in sale_pushes[0]["body"]
