from __future__ import annotations

import sys
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import pytest
from mongomock_motor import AsyncMongoMockClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import server


def _request(db):
    return SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(db=db)))


def test_financial_statistics_route_keeps_admin_step_up_dependency():
    route = next(
        route for route in server.admin_router.routes
        if route.path == "/admin/financial-statistics"
    )
    assert any(
        dependency.call.__name__ == "require_admin"
        for dependency in route.dependant.dependencies
    )


@pytest.mark.asyncio
async def test_admin_statistics_separates_active_balances_and_paid_level_one_profit():
    db = AsyncMongoMockClient(tz_aware=True).admin_financial_statistics_test
    await db.users.insert_many([
        {"id": "legacy", "role": "user", "status": "active", "balance_profit": 100},
        {
            "id": "tracked", "role": "user", "status": "active",
            "balance_profit": 120, "balance_tracking_version": 1,
            "balance_tracking_unclassified": 0, "balance_tracking_referral": 80,
            "balance_tracking_tasks": 40, "balance_youtube": 40,
        },
        {
            "id": "inactive", "role": "user", "status": "blocked", "balance_profit": 900,
        },
    ])
    now = datetime.now(ZoneInfo("Africa/Lome"))
    current = datetime(now.year, now.month, 8, 12, tzinfo=timezone.utc)
    previous_month = 12 if now.month == 1 else now.month - 1
    previous_year = now.year - 1 if now.month == 1 else now.year
    previous = datetime(previous_year, previous_month, 8, 12, tzinfo=timezone.utc)
    await db.activation_events.insert_many([
        {"level": 1, "requires_payment": True, "created_at": current},
        {"level": 1, "requires_payment": True, "created_at": previous},
        {"level": 1, "requires_payment": False, "created_at": current},
        {"level": 2, "requires_payment": True, "created_at": current},
    ])

    result = await server.admin_financial_statistics(_request(db))

    assert result["active_users_count"] == 2
    assert result["referral_available_xof"] == 80
    assert result["task_available_xof"] == 80
    assert result["unclassified_available_xof"] == 100
    assert result["current_month_profit_xof"] == 500
    assert result["lifetime_profit_xof"] == 1000
    assert [row["activations"] for row in result["monthly_history"]] == [1, 1]
    # Opening the statistics page must not trigger the one-time wallet cutover.
    legacy_after_read = await db.users.find_one({"id": "legacy"})
    assert "balance_tracking_version" not in legacy_after_read


@pytest.mark.asyncio
async def test_admin_statistics_groups_large_activation_history_without_losing_totals():
    db = AsyncMongoMockClient(tz_aware=True).admin_financial_statistics_large_history_test
    await db.users.insert_many([
        {"id": f"legacy-{index}", "role": "user", "status": "active", "balance_profit": 25}
        for index in range(120)
    ])
    now = datetime.now(ZoneInfo("Africa/Lome"))
    current = datetime(now.year, now.month, 8, 12, tzinfo=timezone.utc)
    await db.activation_events.insert_many([
        {"level": 1, "requires_payment": True, "created_at": current}
        for _ in range(1200)
    ] + [
        {"level": 1, "requires_payment": True, "created_at": datetime(2018, 2, 8, 12, tzinfo=timezone.utc)},
    ])

    result = await server.admin_financial_statistics(_request(db))

    assert result["active_users_count"] == 120
    assert result["unclassified_available_xof"] == 3000
    assert result["current_month_activations"] == 1200
    assert result["current_month_profit_xof"] == 600000
    assert result["lifetime_paid_level1_activations"] == 1201
    assert result["lifetime_profit_xof"] == 600500
    assert len(result["monthly_history"]) == 2
    assert all("balance_tracking_version" not in user for user in await db.users.find({}).to_list(None))
