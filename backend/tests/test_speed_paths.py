import asyncio

import pytest
from mongomock_motor import AsyncMongoMockClient

import biztranspay
import push_helper
from db_indexes import ensure_speed_indexes


def test_notification_does_not_delay_the_action():
    release = asyncio.Event()
    sent = []

    @push_helper._without_waiting
    async def slow_send():
        await release.wait()
        sent.append(True)

    async def run():
        assert await slow_send() == {"queued": True}
        assert sent == []
        release.set()
        await asyncio.gather(*list(push_helper._background))
        assert sent == [True]

    asyncio.run(run())


def test_payout_status_is_answered_from_memory(monkeypatch):
    calls = []

    async def provider(db, **_):
        calls.append(db)
        return {"available": True}

    monkeypatch.setattr(biztranspay, "crypto_payout_status", provider)

    async def run():
        db = object()
        await biztranspay.crypto_payout_status_for_display(db)
        await biztranspay.crypto_payout_status_for_display(db)
        assert len(calls) == 1
        biztranspay.invalidate_crypto_payout_catalog_cache()
        await biztranspay.crypto_payout_status_for_display(db)
        assert len(calls) == 2

    asyncio.run(run())


def test_speed_indexes_are_additive():
    async def run():
        db = AsyncMongoMockClient().test
        await db.users.create_index("id", unique=True)
        await db.users.insert_one({"id": "u1"})
        await ensure_speed_indexes(db)
        await ensure_speed_indexes(db)
        assert await db.users.count_documents({}) == 1

    asyncio.run(run())
