"""Track the available source of XOF profits without changing the wallet total.

Balances that existed before this tracking began are kept in the unclassified
bucket. New referral and task credits are separated, and debits consume the
unclassified balance first, then the tracked buckets proportionally.
"""
from __future__ import annotations

import asyncio
from typing import Any, Optional

TRACKING_VERSION = 1
UNCLASSIFIED_FIELD = "balance_tracking_unclassified"
REFERRAL_FIELD = "balance_tracking_referral"
TASKS_FIELD = "balance_tracking_tasks"
PROMOTER_SALARY_FIELD = "balance_tracking_promoter_salary"
TRACKING_FIELDS = (
    UNCLASSIFIED_FIELD, REFERRAL_FIELD, TASKS_FIELD, PROMOTER_SALARY_FIELD,
)
BUCKET_FIELDS = {
    "unclassified": UNCLASSIFIED_FIELD,
    "referral": REFERRAL_FIELD,
    "tasks": TASKS_FIELD,
    "promoter_salary": PROMOTER_SALARY_FIELD,
}


def _positive(value: Any) -> float:
    try:
        return max(0.0, float(value or 0))
    except (TypeError, ValueError):
        return 0.0


def allocate_profit_debit(user: dict, amount: float) -> dict[str, float]:
    """Return an old-balance-first, then proportional debit allocation."""
    amount = _positive(amount)
    unclassified = _positive(user.get(UNCLASSIFIED_FIELD))
    tracked = {
        bucket: _positive(user.get(field))
        for bucket, field in BUCKET_FIELDS.items()
        if bucket != "unclassified"
    }
    balance = _positive(user.get("balance_profit"))

    # Keep old or otherwise unclassified wallet funds ahead of new categories.
    accounted = unclassified + sum(tracked.values())
    unclassified += max(0.0, balance - accounted)

    old_debit = min(unclassified, amount)
    remaining = max(0.0, amount - old_debit)
    tracked_total = sum(tracked.values())
    if remaining <= 0 or tracked_total <= 0:
        return {"unclassified": old_debit + remaining, **{key: 0.0 for key in tracked}}

    debits = {
        bucket: min(value, remaining * value / tracked_total)
        for bucket, value in tracked.items()
    }
    # Assign floating point remainder to any tracked category with room.
    remainder = remaining - sum(debits.values())
    for bucket, value in tracked.items():
        extra = min(max(0.0, value - debits[bucket]), remainder)
        debits[bucket] += extra
        remainder -= extra
        if remainder <= 1e-9:
            break
    return {"unclassified": old_debit, **debits}


async def ensure_user_tracking(db, user_id: str) -> None:
    """Initialize balances once and backfill buckets added after the first rollout."""
    for _ in range(8):
        user = await db.users.find_one(
            {"id": user_id},
            {
                "_id": 0, "balance_profit": 1, "balance_tracking_version": 1,
                **{field: 1 for field in TRACKING_FIELDS},
            },
        )
        if not user:
            return
        if user.get("balance_tracking_version") == TRACKING_VERSION:
            missing_fields = [field for field in TRACKING_FIELDS if field not in user]
            if not missing_fields:
                return
            repaired = await db.users.update_one(
                {
                    "id": user_id,
                    "balance_tracking_version": TRACKING_VERSION,
                    **{field: {"$exists": False} for field in missing_fields},
                },
                {"$set": {field: 0 for field in missing_fields}},
            )
            if repaired.modified_count:
                return
            # Another wallet update may have created one of the missing
            # buckets. Reread and repair only fields that are still absent.
            continue
        expected = {
            "id": user_id,
            "balance_tracking_version": {"$ne": TRACKING_VERSION},
        }
        if "balance_profit" in user:
            expected["balance_profit"] = user["balance_profit"]
            current_balance = user.get("balance_profit") or 0
        else:
            expected["balance_profit"] = {"$exists": False}
            current_balance = 0
        result = await db.users.update_one(
            expected,
            {"$set": {
                UNCLASSIFIED_FIELD: current_balance,
                REFERRAL_FIELD: 0,
                TASKS_FIELD: 0,
                PROMOTER_SALARY_FIELD: 0,
                "balance_tracking_version": TRACKING_VERSION,
            }},
        )
        if result.modified_count:
            return
    raise RuntimeError("Could not initialize wallet tracking after concurrent updates.")


async def initialize_all_user_tracking(db) -> None:
    """One-time, idempotent cutover for existing user wallet balances."""
    users = await db.users.find(
        {"role": "user", "balance_tracking_version": {"$ne": TRACKING_VERSION}},
        {"_id": 0, "id": 1},
    ).to_list(None)
    for user in users:
        if user.get("id"):
            await ensure_user_tracking(db, user["id"])


async def credit_profit_balance(
    db,
    user_id: str,
    amount: float,
    bucket: str,
    *,
    extra_increments: Optional[dict[str, float]] = None,
    extra_filter: Optional[dict[str, Any]] = None,
):
    """Credit the normal XOF wallet and its corresponding tracked category."""
    if bucket not in BUCKET_FIELDS:
        raise ValueError(f"Unsupported profit tracking bucket: {bucket}")
    amount = float(amount)
    if amount < 0:
        raise ValueError("Profit credits must be non-negative.")
    await ensure_user_tracking(db, user_id)
    increments = {"balance_profit": amount, BUCKET_FIELDS[bucket]: amount}
    increments.update(extra_increments or {})
    return await db.users.update_one(
        {"id": user_id, **(extra_filter or {})},
        {"$inc": increments},
    )


async def debit_profit_balance(
    db,
    user_id: str,
    amount: float,
    *,
    extra_increments: Optional[dict[str, float]] = None,
    retries: int = 32,
) -> Optional[dict[str, float]]:
    """Atomically debit the XOF wallet and tracked buckets, retrying races."""
    amount = float(amount)
    if amount <= 0:
        raise ValueError("Profit debits must be positive.")
    await ensure_user_tracking(db, user_id)
    for attempt in range(retries):
        user = await db.users.find_one(
            {"id": user_id},
            {"_id": 0, "balance_profit": 1, **{field: 1 for field in TRACKING_FIELDS}},
        )
        if not user or _positive(user.get("balance_profit")) + 1e-9 < amount:
            return None
        allocation = allocate_profit_debit(user, amount)
        expected = {"id": user_id, "balance_profit": user.get("balance_profit", 0)}
        increments = {"balance_profit": -amount}
        for bucket, field in BUCKET_FIELDS.items():
            current = user.get(field, 0)
            expected[field] = current
            increments[field] = -allocation[bucket]
        increments.update(extra_increments or {})
        result = await db.users.update_one(expected, {"$inc": increments})
        if result.modified_count:
            return allocation
        if attempt + 1 < retries:
            await asyncio.sleep(0.005)
    # A busy wallet must fail rather than silently misclassify a debit.
    raise RuntimeError("Could not allocate the wallet debit after concurrent updates.")


async def restore_profit_balance(
    db,
    user_id: str,
    amount: float,
    allocation: Optional[dict[str, Any]] = None,
    *,
    extra_filter: Optional[dict[str, Any]] = None,
    extra_add_to_set: Optional[dict[str, Any]] = None,
):
    """Restore a debit to its original buckets, or to unclassified if legacy."""
    amount = float(amount)
    if amount < 0:
        raise ValueError("Profit refunds must be non-negative.")
    await ensure_user_tracking(db, user_id)
    normalized = {bucket: _positive((allocation or {}).get(bucket)) for bucket in BUCKET_FIELDS}
    if allocation is None:
        normalized["unclassified"] = amount
    else:
        allocated = sum(normalized.values())
        normalized["unclassified"] += max(0.0, amount - allocated)
    increments = {"balance_profit": amount}
    for bucket, field in BUCKET_FIELDS.items():
        increments[field] = normalized[bucket]
    update: dict[str, Any] = {"$inc": increments}
    if extra_add_to_set:
        update["$addToSet"] = extra_add_to_set
    return await db.users.update_one(
        {"id": user_id, **(extra_filter or {})},
        update,
    )
