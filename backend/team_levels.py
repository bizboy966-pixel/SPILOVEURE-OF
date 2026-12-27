"""Linear three-level team, built from who referred whom (`users.sponsor_id`).

Contact details are masked here, on the server: the full phone number and
e-mail of another member never leave it.
"""
from __future__ import annotations

TEAM_DEPTH = 3
_HIDDEN = "••••"

_FIELDS = {
    "_id": 0, "id": 1, "username": 1, "full_name": 1, "phone": 1, "email": 1,
    "country": 1, "status": 1, "max_level": 1, "created_at": 1,
    "level_activated_at": 1, "activated_at": 1, "sponsor_id": 1,
}


def mask_phone(value) -> str:
    """Keep the start and the end of a phone number."""
    text = "".join(str(value or "").split())
    if not text:
        return ""
    if len(text) <= 6:
        return text[:1] + _HIDDEN + text[-1:]
    return text[:4] + _HIDDEN + text[-2:]


def mask_email(value) -> str:
    """Keep the start and the end of an e-mail address."""
    text = str(value or "").strip()
    if not text:
        return ""
    if len(text) <= 6:
        return text[:1] + _HIDDEN + text[-1:]
    return text[:2] + _HIDDEN + text[-4:]


def is_active(member: dict) -> bool:
    return member.get("status") == "active" or int(member.get("max_level") or 0) >= 1


def public_member(member: dict) -> dict:
    """What one member may see about another."""
    out = {key: member[key] for key in _FIELDS if key != "_id" and key in member}
    out.pop("sponsor_id", None)
    if "phone" in out:
        out["phone"] = mask_phone(out["phone"])
    if "email" in out:
        out["email"] = mask_email(out["email"])
    out["active"] = is_active(member)
    return out


async def _walk_team(db, user_id: str):
    """Yield (level, members) for each of the three levels, newest first."""
    seen = {user_id}  # guards against a sponsor loop
    frontier = [user_id]
    for depth in range(1, TEAM_DEPTH + 1):
        rows = []
        if frontier:
            async for member in db.users.find(
                {"sponsor_id": {"$in": frontier}}, _FIELDS,
            ).sort("created_at", -1):
                if member["id"] not in seen:
                    seen.add(member["id"])
                    rows.append(member)
        frontier = [member["id"] for member in rows]
        yield depth, rows


async def team_by_level(db, user_id: str) -> list[dict]:
    levels = []
    async for depth, rows in _walk_team(db, user_id):
        members = [public_member(member) for member in rows]
        active = sum(1 for member in members if member["active"])
        levels.append({
            "level": depth, "members": members, "total": len(members),
            "active": active, "inactive": len(members) - active,
        })
    return levels


def _digits(value) -> str:
    return "".join(char for char in str(value or "") if char.isdigit())


def _matches(member: dict, text: str) -> bool:
    """Part of the username, or the whole e-mail address or phone number.

    Contacts are masked, so a partial e-mail or number must not match: it would
    let someone rebuild them by trying one character at a time.
    """
    if text.lstrip("@") and text.lstrip("@") in str(member.get("username") or "").casefold():
        return True
    if "@" in text:
        return text == str(member.get("email") or "").strip().casefold()
    typed, phone = _digits(text), _digits(member.get("phone"))
    if len(typed) < 8 or len(phone) < 8 or any(c not in "0123456789+-(). " for c in text):
        return False
    # With or without the country code.
    return phone.endswith(typed) or typed.endswith(phone)


async def search_team(db, user_id: str, query: str) -> list[dict]:
    text = query.strip().casefold()
    if not text:
        return []
    found = []
    async for depth, rows in _walk_team(db, user_id):
        found += [{**public_member(m), "level": depth} for m in rows if _matches(m, text)]
    return found
