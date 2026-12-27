import asyncio
from datetime import datetime, timezone

from mongomock_motor import AsyncMongoMockClient

import server


def test_history_lists_every_paid_task_and_names_commissions():
    async def run():
        db = AsyncMongoMockClient().history
        now = datetime.now(timezone.utc)
        await db.users.insert_one({"id": "f", "username": "ami", "sponsor_id": "me"})
        await db.commissions.insert_many([
            {"user_id": "me", "from_user_id": "f", "level": 1, "kind": "direct", "amount": 1200, "created_at": now},
            {"user_id": "me", "from_user_id": "x", "level": 3, "kind": "direct", "amount": 300, "created_at": now},
            {"user_id": "me", "from_user_id": "owner", "kind": "special_task_reward", "amount": 50,
             "meta": {"task_id": "t", "action_type": "follow", "network": "tiktok"}, "created_at": now},
        ])
        await db.missions.insert_one({"id": "m", "title": "Vidéo du jour"})
        await db.mission_completions.insert_one(
            {"id": "c", "user_id": "me", "mission_id": "m", "mission_type": "youtube", "reward": 100, "completed_at": now})
        await db.ads_reactor_rewards.insert_many([
            {"id": "a", "user_id": "me", "action": "like", "amount": 5, "created_at": now},
            {"id": "p", "user_id": "me", "action": "share", "amount": 5, "status": "pending", "created_at": now},
        ])
        return await server._build_transaction_history(db, "me")

    rows = asyncio.run(run())
    assert sorted((r["label"], r["amount"]) for r in rows) == [
        ("Commission — Vente niveau 1", 1200), ("Commission — Vente niveau 3", 300),
        ("Tâche YouTube — Vidéo du jour", 100), ("Tâche publicité — J’aime", 5),
        ("Tâche spéciale — Abonnement Tiktok", 50),
    ]
    assert sum(r["type"] == "mission" for r in rows) == 3
