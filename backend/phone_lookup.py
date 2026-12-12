"""Phone number normalization and SPILOVEURE Chat membership lookup."""
from __future__ import annotations

import re

from identity_policy import chat_access_allowed

COUNTRY_DIAL_CODES: dict[str, str] = {
    "togo": "228", "tg": "228",
    "benin": "229", "bénin": "229", "bj": "229",
    "cote d'ivoire": "225", "côte d'ivoire": "225", "cote divoire": "225", "ci": "225",
    "burkina faso": "226", "bf": "226",
    "senegal": "221", "sénégal": "221", "sn": "221",
    "mali": "223", "ml": "223",
    "niger": "227", "ne": "227",
    "guinee": "224", "guinée": "224", "gn": "224",
    "cameroun": "237", "cameroon": "237", "cm": "237",
    "gabon": "241", "ga": "241",
    "congo": "242", "cg": "242",
    "rdc": "243", "cd": "243",
    "ghana": "233", "gh": "233",
    "nigeria": "234", "ng": "234",
    "maroc": "212", "ma": "212",
    "tunisie": "216", "tn": "216",
    "algerie": "213", "algérie": "213", "dz": "213",
    "france": "33", "fr": "33",
    "belgique": "32", "be": "32",
    "suisse": "41", "ch": "41",
    "canada": "1", "ca": "1", "usa": "1", "us": "1",
}

KNOWN_DIAL_PREFIXES = tuple(sorted(set(COUNTRY_DIAL_CODES.values()), key=len, reverse=True))
EXCLUDED_STATUSES = {"banned", "blocked", "deleted"}


def phone_digits(raw: str | None) -> str:
    """Return canonical digits-only representation (converting leading 00 to international digits)."""
    text = (raw or "").strip()
    if not text:
        return ""
    digits = re.sub(r"\D+", "", text)
    if digits.startswith("00") and len(digits) > 9:
        digits = digits[2:]
    if len(digits) < 7 or len(digits) > 15:
        return ""
    return digits


def is_phone_query(raw: str | None) -> bool:
    text = (raw or "").strip()
    if not text or not re.fullmatch(r"[\d\s+().-]+", text):
        return False
    return bool(phone_digits(text))


def dial_code_for_user(user: dict | None) -> str | None:
    if not user:
        return None
    country = (user.get("country") or "").strip().lower()
    if country in COUNTRY_DIAL_CODES:
        return COUNTRY_DIAL_CODES[country]
    user_digits = phone_digits(user.get("phone"))
    if user_digits and len(user_digits) >= 10:
        for prefix in KNOWN_DIAL_PREFIXES:
            if user_digits.startswith(prefix) and len(user_digits) - len(prefix) >= 7:
                return prefix
    return None


def phone_match_keys(raw: str | None, default_dial: str | None = None) -> set[str]:
    """Build safe canonical keys for matching a phone number across formatting variants."""
    digits = phone_digits(raw)
    if not digits:
        return set()
    keys = {digits}
    if default_dial and not digits.startswith(default_dial):
        if 7 <= len(digits) <= 10:
            keys.add(default_dial + digits)
            if digits.startswith("0") and len(digits) >= 8:
                keys.add(default_dial + digits[1:])
    for prefix in KNOWN_DIAL_PREFIXES:
        if digits.startswith(prefix) and 7 <= len(digits) - len(prefix) <= 10:
            local = digits[len(prefix):]
            if default_dial == prefix:
                keys.add(local)
                if not local.startswith("0"):
                    keys.add("0" + local)
            break
    return keys


def user_phone_keys(user: dict) -> set[str]:
    """Return canonical phone keys for a stored user document."""
    digits = phone_digits(user.get("phone"))
    if not digits:
        return set()
    return phone_match_keys(digits, dial_code_for_user(user))


async def chat_opened_user_ids(db, candidate_users: list[dict]) -> set[str]:
    """Return the subset of candidate user IDs that actually opened SPILOVEURE Chat."""
    eligible = [
        u for u in candidate_users
        if u.get("status") not in EXCLUDED_STATUSES and chat_access_allowed(u)
    ]
    if not eligible:
        return set()

    opened: set[str] = set()
    needs_session_check: list[str] = []
    for u in eligible:
        uid = u["id"]
        if u.get("chat_opened_at") or u.get("chat_username"):
            opened.add(uid)
        else:
            needs_session_check.append(uid)

    if needs_session_check:
        sessions = db.identity_chat_sessions.find(
            {"user_id": {"$in": needs_session_check}},
            {"user_id": 1},
        )
        async for row in sessions:
            if row.get("user_id"):
                opened.add(row["user_id"])

        remaining = [uid for uid in needs_session_check if uid not in opened]
        if remaining:
            presence = db.spv_presence.find(
                {"user_id": {"$in": remaining}},
                {"user_id": 1},
            )
            async for row in presence:
                if row.get("user_id"):
                    opened.add(row["user_id"])

    return opened


async def load_chat_phone_index(
    db,
    blocked_ids: set[str],
) -> tuple[dict[str, dict], list[dict]]:
    """Load non-blocked users with phones who have opened SPILOVEURE Chat."""
    cursor = db.users.find(
        {
            "phone": {"$exists": True, "$nin": ["", None]},
            "status": {"$nin": list(EXCLUDED_STATUSES)},
            "id": {"$nin": list(blocked_ids)},
        },
        {
            "id": 1, "username": 1, "chat_username": 1, "avatar_url": 1, "profile_photo": 1,
            "phone": 1, "country": 1, "role": 1, "status": 1, "max_level": 1,
            "email": 1, "email_verified": 1, "email_verified_address": 1,
            "preview_test_account": 1, "chat_opened_at": 1,
            "last_login_at": 1, "updated_at": 1,
        },
    )
    candidates = await cursor.to_list(50000)
    opened_ids = await chat_opened_user_ids(db, candidates)
    opened_users = [u for u in candidates if u["id"] in opened_ids]

    index: dict[str, dict] = {}
    for u in opened_users:
        for key in user_phone_keys(u):
            # Prefer exact full international keys if there is any collision.
            if key not in index or len(phone_digits(u.get("phone"))) > len(phone_digits(index[key].get("phone"))):
                index[key] = u
    return index, opened_users
