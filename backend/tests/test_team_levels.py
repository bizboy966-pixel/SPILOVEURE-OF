import asyncio

from mongomock_motor import AsyncMongoMockClient

from team_levels import mask_email, mask_phone, team_by_level


def member(uid, sponsor, status="pending"):
    return {"id": uid, "username": uid, "sponsor_id": sponsor, "status": status,
            "phone": "+22890123456", "email": "personne@example.com",
            "password_hash": "x", "balance_profit": 900, "created_at": uid}


def test_contacts_keep_only_start_and_end():
    assert mask_phone("+228 90 12 34 56") == "+228••••56"
    assert mask_email("personne@example.com") == "pe••••.com"
    assert mask_phone("") == mask_email(None) == ""


def test_three_referral_levels_and_nothing_private():
    async def run():
        db = AsyncMongoMockClient().test
        await db.users.insert_many([
            member("me", None), member("a", "me", "active"), member("b", "me"),
            member("c", "a", "active"), member("d", "c"), member("e", "d"),
        ])
        levels = await team_by_level(db, "me")
        assert [sorted(m["id"] for m in row["members"]) for row in levels] == [["a", "b"], ["c"], ["d"]]
        assert (levels[0]["total"], levels[0]["active"], levels[0]["inactive"]) == (2, 1, 1)
        shown = levels[0]["members"][0]
        assert shown["phone"] == "+228••••56"
        assert not {"password_hash", "balance_profit", "sponsor_id"} & set(shown)

    asyncio.run(run())
