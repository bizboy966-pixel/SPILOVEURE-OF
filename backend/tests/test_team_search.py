import asyncio

from mongomock_motor import AsyncMongoMockClient

from team_levels import search_team


def test_search_covers_three_levels_without_revealing_contacts():
    async def run():
        db = AsyncMongoMockClient().search
        for uid, sponsor, name, email, phone in (
            ("a", "me", "Afi", "afi@test.tg", "+228 90 11 22 33"),
            ("b", "a", "Bruno", "bruno@test.tg", "91445566"),
            ("c", "b", "Carine", "carine@test.tg", "+22892778899"),
            ("d", "c", "Deep", "deep@test.tg", "93000000"),
            ("z", "other", "Bruno2", "z@test.tg", "91445567"),
        ):
            await db.users.insert_one(
                {"id": uid, "sponsor_id": sponsor, "username": name, "email": email, "phone": phone})

        async def names(query):
            return [(m["username"], m["level"]) for m in await search_team(db, "me", query)]

        assert await names("bru") == [("Bruno", 2)]
        assert await names("@afi") == [("Afi", 1)]
        assert await names("CARINE@test.tg") == [("Carine", 3)]
        assert await names("90112233") == [("Afi", 1)]
        assert await names("+228 91 44 55 66") == [("Bruno", 2)]
        # Partial contacts, strangers and deeper levels find nothing.
        for query in ("test.tg", "carine@test", "9011", "1122", "deep", "bruno2", " "):
            assert await names(query) == [], query
        member = (await search_team(db, "me", "afi"))[0]
        assert "••••" in member["email"] and "••••" in member["phone"]

    asyncio.run(run())
