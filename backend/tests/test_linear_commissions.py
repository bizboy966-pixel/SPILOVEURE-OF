import asyncio

import pytest
from mongomock_motor import AsyncMongoMockClient

import matrix
import push_helper
from referral_commissions import SETTINGS_KEY, validate_amounts


@pytest.fixture(autouse=True)
def no_push(monkeypatch):
    async def push(*args, **kwargs):
        return {}
    monkeypatch.setattr(push_helper, "push_to_user", push)


def member(uid, sponsor, level=1):
    return {"id": uid, "username": uid, "sponsor_id": sponsor, "max_level": level,
            "status": "active", "balance_profit": 0, "balance_upgrade": 700}


async def chain(db, *members):
    await db.users.insert_many(list(members))


async def balance(db, uid):
    row = await db.users.find_one({"id": uid})
    return row["balance_profit"], row["balance_upgrade"]


def test_three_levels_are_paid_and_the_fourth_is_not():
    async def run():
        db = AsyncMongoMockClient().test
        await chain(db, member("d", None), member("c", "d"), member("b", "c"),
                    member("a", "b"), member("new", "a", 0))
        await matrix.activate_level(db, "new", 1, source="admin_manual")
        assert [await balance(db, u) for u in "abcd"] == [
            (1200, 700), (500, 700), (300, 700), (0, 700),
        ]
        second = await db.users.find_one({"id": "b"})
        assert second["commission_spillover"] == 500 and "commission_direct" not in second
        rows = await db.commissions.find({}).sort("level", 1).to_list(10)
        assert [(r["user_id"], r["level"], r["upgrade_share"]) for r in rows] == [
            ("a", 1, 0), ("b", 2, 0), ("c", 3, 0),
        ]
        # A second validation of the same activation pays nothing more.
        await matrix.activate_level(db, "new", 1, source="admin_manual")
        assert await db.commissions.count_documents({}) == 3

    asyncio.run(run())


def test_new_amounts_apply_to_the_next_sale_and_inactive_sponsor_earns_nothing():
    async def run():
        db = AsyncMongoMockClient().test
        await chain(db, member("c", None), member("b", "c", 0), member("a", "b"),
                    member("new", "a", 0))
        await db.app_settings.insert_one(
            {"key": SETTINGS_KEY, "value": {"level1": 1000, "level2": 700, "level3": 100}})
        await matrix.activate_level(db, "new", 1, source="admin_manual")
        assert [(await balance(db, u))[0] for u in "abc"] == [1000, 0, 100]

    asyncio.run(run())


def test_paid_levels_above_one_are_stopped():
    async def run():
        db = AsyncMongoMockClient().test
        await chain(db, {**member("a", None), "balance_upgrade": 100000})
        assert await matrix.try_auto_upgrade(db, "a") is None
        with pytest.raises(ValueError):
            await matrix.activate_level(db, "a", 2, source="manual")
        assert await balance(db, "a") == (0, 100000)

    asyncio.run(run())


@pytest.mark.parametrize("values", [
    {"level1": 1500, "level2": 500, "level3": 300},
    {"level1": -1, "level2": 0, "level3": 0},
    {"level1": 1200, "level2": 500},
    {"level1": 1200.5, "level2": 0, "level3": 0},
])
def test_invalid_amounts_are_refused(values):
    with pytest.raises(ValueError):
        validate_amounts(values)
