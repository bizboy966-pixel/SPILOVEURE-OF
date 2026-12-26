"""Linear referral commissions: three levels up the sponsor chain.

The amounts are read from the database at every sale, so a change made by the
administrator applies to the next one.
"""
from __future__ import annotations

SETTINGS_KEY = "referral_commissions"
PLAN = "linear3"
DEPTH = 3
POOL_FCFA = 2000  # commissionable part of the 2 500 FCFA activation
DEFAULT_AMOUNTS = {1: 1200, 2: 500, 3: 300}


async def get_commission_amounts(db) -> dict[int, int]:
    doc = await db.app_settings.find_one({"key": SETTINGS_KEY}) or {}
    value = doc.get("value") or {}
    return {
        level: int(value.get(f"level{level}", default))
        for level, default in DEFAULT_AMOUNTS.items()
    }


def validate_amounts(values: dict) -> dict[str, int]:
    out = {}
    for level in DEFAULT_AMOUNTS:
        amount = values.get(f"level{level}")
        if isinstance(amount, bool) or not isinstance(amount, int) or amount < 0:
            raise ValueError("Chaque commission doit être un nombre entier positif ou nul.")
        out[f"level{level}"] = amount
    if sum(out.values()) > POOL_FCFA:
        raise ValueError(f"Le total des trois commissions ne peut pas dépasser {POOL_FCFA} FCFA.")
    return out


async def sponsor_chain(db, user_id: str, sponsor_id) -> list[str]:
    """Sponsor, sponsor's sponsor and the next one, without loops."""
    chain: list[str] = []
    current = sponsor_id
    while current and len(chain) < DEPTH and current != user_id and current not in chain:
        chain.append(current)
        row = await db.users.find_one({"id": current}, {"_id": 0, "sponsor_id": 1})
        current = (row or {}).get("sponsor_id")
    return chain
