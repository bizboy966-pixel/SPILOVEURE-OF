"""Lookup indexes for the queries every screen runs.

Without them MongoDB reads a whole collection for each lookup, so responses get
slower as data grows. All are non-unique and additive: no document is changed.
"""
from __future__ import annotations

import logging

log = logging.getLogger("db_indexes")

SPEED_INDEXES = (
    # Read on every authenticated request.
    ("users", "id"),
    ("users", [("max_level", 1)]),
    ("users", [("created_at", -1)]),
    ("users", [("role", 1), ("status", 1)]),
    ("app_settings", "key"),
    ("commissions", [("user_id", 1), ("created_at", -1)]),
    ("payments", [("user_id", 1), ("created_at", -1)]),
    ("payments", [("status", 1), ("created_at", -1)]),
    ("activations", [("user_id", 1), ("created_at", -1)]),
    ("activations", [("status", 1), ("created_at", -1)]),
    ("activations", "id"),
    ("activation_events", [("level", 1), ("requires_payment", 1), ("created_at", 1)]),
    ("withdrawals", "id"),
    ("withdrawals", [("user_id", 1), ("created_at", -1)]),
    ("withdrawals", [("status", 1), ("created_at", -1)]),
    ("mission_withdrawals", [("user_id", 1), ("created_at", -1)]),
    ("mission_withdrawals", [("status", 1), ("created_at", -1)]),
    ("mission_claims", [("user_id", 1), ("status", 1)]),
    ("missions", "id"),
    ("notifications", [("user_id", 1), ("created_at", -1)]),
    ("ads_reactor_rewards", [("user_id", 1), ("status", 1)]),
    ("wallets", "user_id"),
    ("ads", "id"),
    ("jobs", "id"),
    ("special_tasks", "id"),
    ("marketplace_listings", "id"),
    ("lottery_draws", "id"),
    ("lottery_participants", "draw_id"),
    ("challenges", "id"),
)


async def ensure_speed_indexes(db) -> None:
    for collection, keys in SPEED_INDEXES:
        try:
            await db[collection].create_index(keys)
        except Exception as exc:  # e.g. the same index already exists as unique
            log.info("index on %s kept as is (%s)", collection, type(exc).__name__)
