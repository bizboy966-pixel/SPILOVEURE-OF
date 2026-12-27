import asyncio
from datetime import datetime, timezone

from mongomock_motor import AsyncMongoMockClient

import btp_catalog
import server


class _Request:
    def __init__(self, db):
        self.app = type("App", (), {"state": type("State", (), {"db": db})()})()


def test_dashboard_totals_without_waiting_for_the_provider(monkeypatch):
    async def never_answers(db, direction, force=False, strict=False):
        await asyncio.sleep(3600)

    monkeypatch.setattr(btp_catalog, "fetch_crypto_assets", never_answers)
    btp_catalog._CATALOG.clear()
    btp_catalog._REFRESHING.clear()

    async def run():
        db = AsyncMongoMockClient().dashboard
        now = datetime.now(timezone.utc)
        user = {"id": "me", "commission_direct": 1200, "commission_spillover": 500,
                "admin_credit_total": 100, "balance_missions_total": 40, "max_level": 1}
        await db.users.insert_many([
            {"id": "a", "sponsor_id": "me", "status": "active"},
            {"id": "b", "sponsor_id": "me", "status": "pending"},
        ])
        await db.commissions.insert_many([
            {"user_id": "me", "kind": "direct", "amount": 1200, "profit_share": 1200, "created_at": now},
            {"user_id": "me", "kind": "lottery_win", "amount": 30, "profit_share": 30, "created_at": now},
        ])
        await db.ads_reactor_rewards.insert_one({"user_id": "me", "amount": 5, "created_at": now})
        await db.withdrawals.insert_one({"user_id": "me", "status": "completed", "amount": 700, "created_at": now})
        await db.notifications.insert_one({"user_id": "me", "read": False})
        await db.app_settings.insert_one(
            {"key": "btp_catalog:crypto_assets_deposit", "value": [{"code": "USDT.BEP20"}]})
        result = await asyncio.wait_for(server.dashboard(_Request(db), user=user), 2)
        for task in btp_catalog._REFRESHING.values():
            task.cancel()
        return result

    data = asyncio.run(run())
    assert (data["direct_count"], data["direct_active"]) == (2, 1)
    assert data["task_earnings"] == 75
    assert data["total_profit"] == 1875
    assert data["total_withdrawn_confirmed"] == 700
    assert data["unread_notifications"] == 1
    assert data["trend"]["profit_series"][-1] == 1230
    assert data["trend"]["balance_series"][-1] == 530
    assert "USDT.BEP20" in data["wallet_balances"]
