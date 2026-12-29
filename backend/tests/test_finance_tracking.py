from __future__ import annotations

from types import SimpleNamespace

import pytest
from mongomock_motor import AsyncMongoMockClient

from finance_tracking import (
    allocate_profit_debit,
    credit_profit_balance,
    debit_profit_balance,
    ensure_user_tracking,
    restore_profit_balance,
)


def test_debit_uses_unclassified_balance_then_proportional_split():
    allocation = allocate_profit_debit({
        "balance_profit": 150,
        "balance_tracking_unclassified": 50,
        "balance_tracking_referral": 60,
        "balance_tracking_tasks": 40,
    }, 70)

    assert allocation == pytest.approx({
        "unclassified": 50,
        "referral": 12,
        "tasks": 8,
        "promoter_salary": 0,
    })


@pytest.mark.asyncio
async def test_legacy_balance_stays_available_and_refund_restores_categories():
    db = AsyncMongoMockClient().finance_tracking_test
    await db.users.insert_one({
        "id": "member", "role": "user", "status": "active", "balance_profit": 100,
    })

    await ensure_user_tracking(db, "member")
    await credit_profit_balance(db, "member", 40, "referral")
    await credit_profit_balance(db, "member", 20, "tasks")

    old_balance_debit = await debit_profit_balance(db, "member", 100)
    assert old_balance_debit == pytest.approx({
        "unclassified": 100, "referral": 0, "tasks": 0, "promoter_salary": 0,
    })
    split_debit = await debit_profit_balance(db, "member", 15)
    assert split_debit == pytest.approx({
        "unclassified": 0, "referral": 10, "tasks": 5, "promoter_salary": 0,
    })

    user = await db.users.find_one({"id": "member"})
    assert user["balance_profit"] == 45
    assert user["balance_tracking_unclassified"] == 0
    assert user["balance_tracking_referral"] == 30
    assert user["balance_tracking_tasks"] == 15

    await restore_profit_balance(db, "member", 15, split_debit)
    user = await db.users.find_one({"id": "member"})
    assert user["balance_profit"] == 60
    assert user["balance_tracking_referral"] == 40
    assert user["balance_tracking_tasks"] == 20


@pytest.mark.asyncio
async def test_debit_retries_transient_wallet_conflicts_without_losing_allocation():
    db = AsyncMongoMockClient().finance_tracking_retry_test
    await db.users.insert_one({
        "id": "member", "balance_profit": 100,
        "balance_tracking_version": 1,
        "balance_tracking_unclassified": 100,
        "balance_tracking_referral": 0,
        "balance_tracking_tasks": 0,
        "balance_tracking_promoter_salary": 0,
    })
    users = db.users
    original_update_one = users.update_one
    conflicts_left = 12
    debit_attempts = 0

    async def update_one(query, update, *args, **kwargs):
        nonlocal conflicts_left, debit_attempts
        if update.get("$inc", {}).get("balance_profit", 0) < 0:
            debit_attempts += 1
            if conflicts_left:
                conflicts_left -= 1
                await original_update_one(
                    {"id": "member"},
                    {"$inc": {
                        "balance_profit": 1,
                        "balance_tracking_unclassified": 1,
                    }},
                )
                return SimpleNamespace(modified_count=0)
        return await original_update_one(query, update, *args, **kwargs)

    db_proxy = SimpleNamespace(users=SimpleNamespace(
        find_one=users.find_one,
        update_one=update_one,
    ))
    allocation = await debit_profit_balance(db_proxy, "member", 50)

    user = await db.users.find_one({"id": "member"})
    assert debit_attempts == 13
    assert allocation == pytest.approx({
        "unclassified": 50, "referral": 0, "tasks": 0, "promoter_salary": 0,
    })
    assert user["balance_profit"] == 62
    assert user["balance_tracking_unclassified"] == 62


def test_salary_funds_keep_a_distinct_proportional_wallet_category():
    allocation = allocate_profit_debit({
        "balance_profit": 100,
        "balance_tracking_unclassified": 0,
        "balance_tracking_referral": 30,
        "balance_tracking_tasks": 30,
        "balance_tracking_promoter_salary": 40,
    }, 50)
    assert allocation == pytest.approx({
        "unclassified": 0,
        "referral": 15,
        "tasks": 15,
        "promoter_salary": 20,
    })


@pytest.mark.asyncio
async def test_rejected_biztranspay_withdrawal_refunds_once_to_original_buckets():
    import biztranspay

    db = AsyncMongoMockClient().finance_tracking_biztranspay_test
    await db.users.insert_one({
        "id": "member", "balance_profit": 80,
        "balance_tracking_version": 1,
        "balance_tracking_unclassified": 0,
        "balance_tracking_referral": 48,
        "balance_tracking_tasks": 32,
    })
    withdrawal = {
        "id": "withdrawal-1", "user_id": "member",
        "amount": 20, "status": "pending",
        "tracking_allocation": {
            "unclassified": 0, "referral": 12, "tasks": 8,
        },
    }
    await db.withdrawals.insert_one(withdrawal)

    await biztranspay._settle_withdrawal_status(
        db, withdrawal, "rejected", "failed", source="test",
    )
    await biztranspay._settle_withdrawal_status(
        db, withdrawal, "rejected", "failed", source="test",
    )

    user = await db.users.find_one({"id": "member"})
    assert user["balance_profit"] == 100
    assert user["balance_tracking_referral"] == 60
    assert user["balance_tracking_tasks"] == 40
