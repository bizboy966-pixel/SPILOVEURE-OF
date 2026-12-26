"""Scoped identity and revocable HttpOnly Chat sessions, independent of main JWTs."""
from __future__ import annotations

import hashlib
import hmac
import re
import secrets
from datetime import datetime, timedelta, timezone
from urllib.parse import urlsplit

from fastapi import HTTPException, Request, Response
from cors_policy import is_user_app_origin
from pymongo import ReturnDocument

from auth import JWT_SECRET, decode_token
from identity_policy import activated, chat_access_allowed, main_ready, password_created, email_verified

COOKIE = "spv_chat_session"
DEVICE_COOKIE = "spv_chat_device"
MAX_CHAT_ACCOUNTS = 4
DAY = timedelta(days=1)
CHAT_SESSION_ACTIVE_WINDOW = timedelta(minutes=2)
CHAT_SESSION_HEARTBEAT_SECONDS = 30


SHARED_COOKIE_HOSTS = {
    "spiloveure.org", "www.spiloveure.org", "chat.spiloveure.org", "retrait.spiloveure.org",
}


def cookie_domain(request):
    """Share Chat cookies across user addresses; never from the admin console."""
    host = request.headers.get("host", "").split(":")[0].lower().rstrip(".")
    return "spiloveure.org" if host in SHARED_COOKIE_HOSTS else None


def set_chat_cookie(request, response, name, value, max_age):
    options = {"path": "/api/", "secure": cookie_secure(request), "httponly": True, "samesite": "lax"}
    domain = cookie_domain(request)
    if domain:
        # Drop the older host-only cookie so it cannot shadow the shared one.
        response.delete_cookie(name, **options)
    response.set_cookie(name, value, max_age=max_age, domain=domain, **options)


def drop_chat_cookie(request, response, name):
    options = {"path": "/api/", "secure": cookie_secure(request), "httponly": True, "samesite": "lax"}
    response.delete_cookie(name, **options)
    domain = cookie_domain(request)
    if domain:
        response.delete_cookie(name, domain=domain, **options)


def now():
    return datetime.now(timezone.utc)


async def touch_chat_session(db, session_id):
    return await db.identity_chat_sessions.update_one(
        {"id": session_id, "revoked": False},
        {"$set": {"last_seen": now()}},
    )


def digest(value):
    return hmac.new(JWT_SECRET.encode(), value.encode(), hashlib.sha256).hexdigest()


def safe_user(user):
    fields = ("id", "username", "chat_username", "full_name", "profile_name", "profile_first_name", "bio", "email", "country", "phone", "role", "status",
              "max_level", "profile_photo", "preferred_language", "auth_flow_version")
    return {**{k: user[k] for k in fields if k in user},
            "email_verified": email_verified(user),
            "main_password_created": password_created(user)}


def device_label(user_agent, app_platform=None):
    """Return a short, recognizable label for a stored browser User-Agent."""
    native_platform = (app_platform or "").strip().lower()
    if native_platform == "android":
        return "Application SPILOVEURE · Android"
    if native_platform == "ios":
        return "Application SPILOVEURE · iPhone"

    value = (user_agent or "").strip()
    if not value:
        return "Appareil inconnu · Navigateur inconnu"

    # Keep older records that already contain a human-readable device name.
    user_agent_markers = (
        "mozilla/", "applewebkit/", "gecko/", "windows nt", "android",
        "linux", "mac os", "iphone", "ipad", "ipod", "cros", "x11",
    )
    lowered = value.lower()
    if not any(marker in lowered for marker in user_agent_markers):
        if "/" in value or not re.search(r"\s", value):
            return "Appareil inconnu · Navigateur inconnu"
        return value[:120]

    if re.search(r"\b(iPhone|iPad|iPod)\b", value, re.IGNORECASE):
        platform = "iPhone" if re.search(r"\biPhone\b", value, re.IGNORECASE) else "iPad"
    elif "android" in lowered:
        platform = "Android"
    elif "windows nt" in lowered:
        platform = "Windows"
    elif "mac os" in lowered or "macintosh" in lowered:
        platform = "Mac"
    elif "linux" in lowered or "x11" in lowered:
        platform = "Linux"
    else:
        platform = "Appareil inconnu"

    if re.search(r"\bSamsungBrowser/", value, re.IGNORECASE):
        browser = "Samsung Internet"
    elif re.search(r"\bEdg(?:e|A|iOS)?/", value, re.IGNORECASE):
        browser = "Edge"
    elif re.search(r"\bOPR/|\bOPiOS/", value, re.IGNORECASE):
        browser = "Opera"
    elif re.search(r"\b(?:CriOS|Chrome)/", value, re.IGNORECASE):
        browser = "Chrome"
    elif re.search(r"\bFxiOS/|\bFirefox/", value, re.IGNORECASE):
        browser = "Firefox"
    elif re.search(r"\bSafari/", value, re.IGNORECASE):
        browser = "Safari"
    else:
        browser = "Navigateur inconnu"

    return f"{platform} · {browser}"


def device_model_name(user_agent=None, provided_name=None):
    """Return a sanitized hardware model name supplied by the client or UA."""
    value = provided_name if isinstance(provided_name, str) else ""
    value = re.sub(r"[\x00-\x1f\x7f]", "", value)
    value = " ".join(value.split()).strip()[:80]
    if value and value.lower() not in {"k", "wv", "android", "mobile", "unknown", "unknown device"}:
        return value

    ua = user_agent if isinstance(user_agent, str) else ""
    match = re.search(r"\bAndroid\s+[^;()]+;\s*([^;()]+)", ua, re.IGNORECASE)
    if not match:
        return None
    model = re.split(r"\s+Build/", match.group(1), maxsplit=1, flags=re.IGNORECASE)[0]
    model = " ".join(model.split()).strip()[:80]
    if not model or model.lower() in {"k", "wv", "android", "mobile", "unknown", "unknown device"}:
        return None
    return model


def available(user):
    return user and user.get("status") not in ("banned", "blocked", "deleted")


def check_origin(request: Request):
    """Cookie mutations must originate from this site, not arbitrary CORS callers."""
    if request.headers.get("sec-fetch-site") == "cross-site":
        raise HTTPException(403, "Origine de la demande refusée.")
    origin = request.headers.get("origin")
    if origin:
        expected = request.headers.get("host", "")
        if (
            urlsplit(origin).netloc.lower() != expected.lower()
            and not is_user_app_origin(origin)
        ):
            raise HTTPException(403, "Origine de la demande refusée.")


def cookie_secure(request):
    # Local test browsers may use loopback HTTP. Every non-loopback host
    # requires HTTPS cookies, regardless of untrusted forwarded headers.
    return request.url.hostname not in ("localhost", "127.0.0.1", "::1", "testserver")


async def initialize(db):
    for collection in ("identity_chat_sessions", "identity_email_codes", "identity_rate_limits",
                       "identity_password_resets", "identity_profile_codes", "identity_profile_changes"):
        await db[collection].create_index("expires_at", expireAfterSeconds=0)
    await db.identity_chat_devices.create_index("digest", unique=True)
    await db.identity_chat_devices.create_index("expires_at", expireAfterSeconds=0)
    await db.identity_chat_sessions.create_index("digest", unique=True)
    await db.identity_chat_sessions.create_index([("user_id", 1), ("revoked", 1)])
    await db.identity_email_codes.create_index("id", unique=True)
    await db.identity_password_resets.create_index("id", unique=True)
    await db.identity_profile_codes.create_index("id", unique=True)
    await db.identity_profile_codes.create_index([("user_id", 1), ("purpose", 1), ("used", 1)])
    await db.identity_profile_changes.create_index("id", unique=True)
    await db.identity_registration_keys.create_index("expires_at", expireAfterSeconds=0)
    # A normalized identifier reservation prevents concurrent registration
    # without rewriting or indexing potentially inconsistent legacy users.
    await db.identity_registration_keys.create_index("key", unique=True)


async def rate_limit(db, key, limit, seconds):
    timestamp = int(now().timestamp())
    slot = timestamp // seconds
    row = await db.identity_rate_limits.find_one_and_update(
        {"_id": digest(f"{key}:{slot}")},
        {"$inc": {"count": 1},
         "$setOnInsert": {"expires_at": datetime.fromtimestamp((slot + 1) * seconds, timezone.utc)}},
        upsert=True, return_document=ReturnDocument.AFTER,
    )
    if row["count"] > limit:
        raise HTTPException(429, "Trop de tentatives. Veuillez patienter avant de réessayer.")


def remote_key(request):
    # Do not trust arbitrary X-Forwarded-For as a rate-limit bypass.
    return request.client.host if request.client else "unknown"


async def bearer_identity(request):
    token = request.headers.get("authorization", "")
    if not token.startswith("Bearer "):
        return None
    try:
        claims = decode_token(token[7:])
        if claims.get("type") != "access":
            return None
        user = await request.app.state.db.users.find_one({"id": claims.get("sub")})
        if not available(user):
            return None
        if claims.get("auth_version", 0) != user.get("auth_version", 0):
            return None
        return user, claims
    except Exception:
        return None


async def session_row(db, session_id):
    row = await db.identity_chat_sessions.find_one({
        "id": session_id, "revoked": False, "expires_at": {"$gt": now()},
        "absolute_expires_at": {"$gt": now()},
    })
    if not row:
        return None
    user = await db.users.find_one({"id": row["user_id"]})
    if not available(user) or not chat_access_allowed(user) or digest(user["email"].lower()) != row["email_digest"]:
        return None
    return row, user


async def cookie_identity(request):
    device_secret = request.cookies.get(DEVICE_COOKIE, "")
    if device_secret:
        if len(device_secret) > 128:
            return None
        device = await request.app.state.db.identity_chat_devices.find_one({
            "digest": digest(device_secret), "revoked": False, "expires_at": {"$gt": now()},
        })
        if not device:
            return None
        db = request.app.state.db
        session_ids = device.get("session_ids", [])
        rows = await db.identity_chat_sessions.find({
            "id": {"$in": session_ids}, "device_id": device["id"],
        }).to_list(MAX_CHAT_ACCOUNTS)
        rows_by_id = {row["id"]: row for row in rows}
        active_id = device.get("active_session_id")
        candidates = ([rows_by_id[active_id]] if active_id in rows_by_id else [])
        candidates.extend(row for row in rows if row["id"] != active_id)
        invalid_ids = []
        invalid_user_ids = []
        for row in candidates:
            resolved = await session_row(db, row["id"])
            if resolved:
                if row["id"] != active_id:
                    await db.identity_chat_devices.update_one(
                        {"id": device["id"], "active_session_id": active_id, "revoked": False},
                        {"$set": {"active_session_id": row["id"]}},
                    )
                    device = await db.identity_chat_devices.find_one({"id": device["id"]}) or device
                missing_ids = [value for value in session_ids if value not in rows_by_id]
                invalid_ids.extend(value for value in missing_ids if value not in invalid_ids)
                if invalid_ids or invalid_user_ids:
                    await db.identity_chat_devices.update_one(
                        {"id": device["id"]},
                        {"$pullAll": {"session_ids": invalid_ids, "user_ids": invalid_user_ids}},
                    )
                    await db.push_tokens.delete_many({"chat_session_id": {"$in": invalid_ids}})
                return resolved
            invalid_ids.append(row["id"])
            invalid_user_ids.append(row["user_id"])
        missing_ids = [value for value in session_ids if value not in rows_by_id]
        invalid_ids.extend(missing_ids)
        if invalid_ids:
            await db.identity_chat_devices.update_one(
                {"id": device["id"]},
                {"$pullAll": {"session_ids": invalid_ids, "user_ids": invalid_user_ids}},
            )
            await db.push_tokens.delete_many({"chat_session_id": {"$in": invalid_ids}})
        return None

    secret = request.cookies.get(COOKIE, "")
    if not secret or len(secret) > 128:
        return None
    db = request.app.state.db
    row = await db.identity_chat_sessions.find_one({"digest": digest(secret)})
    return await session_row(db, row["id"]) if row else None


async def identity(request):
    if request.query_params.get("source") == "chat":
        cookie = await cookie_identity(request)
        if cookie:
            return cookie[1], None
    else:
        bearer = await bearer_identity(request)
        if bearer:
            return bearer
        cookie = await cookie_identity(request)
        if cookie:
            return cookie[1], None
    raise HTTPException(401, "Identité non disponible. Veuillez vous identifier.")


async def require_chat(request: Request):
    check_origin(request)
    cookie = await cookie_identity(request)
    if not cookie:
        raise HTTPException(401, "Session Chat expirée. Veuillez vous reconnecter au Chat.")
    row, user = cookie
    request.state.chat_session_id = row["id"]
    request.state.chat_device_id = row.get("device_id")
    await touch_chat_session(request.app.state.db, row["id"])
    return safe_user(user)


async def ensure_chat_device(request: Request, response: Response, row, user):
    """Attach a legacy one-account cookie to a revocable device account group."""
    device_secret = request.cookies.get(DEVICE_COOKIE, "")
    if device_secret:
        device = await request.app.state.db.identity_chat_devices.find_one({
            "digest": digest(device_secret), "revoked": False, "expires_at": {"$gt": now()},
        })
        if device and row.get("device_id") == device["id"]:
            return device
        raise HTTPException(401, "La session de cet appareil a expiré. Reconnectez-vous au Chat.")

    db = request.app.state.db
    current_time = now()
    device_secret = secrets.token_urlsafe(32)
    device = {
        "id": secrets.token_urlsafe(18), "digest": digest(device_secret),
        "active_session_id": row["id"], "session_ids": [row["id"]],
        "user_ids": [user["id"]], "created_at": current_time,
        "expires_at": current_time + 30 * DAY,
        "absolute_expires_at": current_time + 90 * DAY, "revoked": False,
    }
    await db.identity_chat_devices.insert_one(device)
    await db.identity_chat_sessions.update_one(
        {"id": row["id"], "user_id": user["id"], "revoked": False},
        {"$set": {"device_id": device["id"]}},
    )
    set_chat_cookie(request, response, DEVICE_COOKIE, device_secret, 30 * 86400)
    return device


async def chat_device_for_request(request: Request):
    secret = request.cookies.get(DEVICE_COOKIE, "")
    if not secret or len(secret) > 128:
        return None
    device = await request.app.state.db.identity_chat_devices.find_one({
        "digest": digest(secret), "revoked": False, "expires_at": {"$gt": now()},
    })
    current_session_id = getattr(
        request.state, "chat_session_id",
        device.get("active_session_id") if device else None,
    )
    if not device or current_session_id not in device.get("session_ids", []):
        return None
    return device


async def state(request, user, claims=None):
    cookie = await cookie_identity(request)
    return {
        "user": safe_user(user), "email_verified": email_verified(user),
        "chat_access_allowed": chat_access_allowed(user),
        "activated": activated(user), "password_created": password_created(user),
        "chat_authenticated": bool(cookie and cookie[1]["id"] == user["id"]),
        "main_authenticated": bool(
            claims and claims.get("scope") != "onboarding" and
            (user.get("auth_flow_version") != 2 or main_ready(user))
        ),
    }


async def _mark_chat_opened(db, user_id, timestamp):
    await db.users.update_one(
        {"id": user_id, "chat_opened_at": {"$in": [None, ""]}},
        {"$set": {"chat_opened_at": timestamp.isoformat()}},
    )


async def establish_chat(request, response: Response, user):
    check_origin(request)
    db = request.app.state.db
    current = await cookie_identity(request)
    if current and current[1]["id"] == user["id"]:
        await ensure_chat_device(request, response, current[0], current[1])
        await _mark_chat_opened(db, user["id"], now())
        return
    device = None
    if current:
        device = await ensure_chat_device(request, response, current[0], current[1])
    if device:
        existing_account = await request.app.state.db.identity_chat_sessions.find_one({
            "id": {"$in": device.get("session_ids", [])},
            "device_id": device["id"],
            "user_id": user["id"],
            "revoked": False,
        })
        if existing_account:
            resolved = await session_row(request.app.state.db, existing_account["id"])
            if resolved:
                previous_active = device.get("active_session_id")
                activated = await request.app.state.db.identity_chat_devices.update_one(
                    {
                        "id": device["id"], "session_ids": existing_account["id"],
                        "revoked": False, "expires_at": {"$gt": now()},
                    },
                    {"$set": {"active_session_id": existing_account["id"]}},
                )
                if activated.modified_count != 1 and previous_active != existing_account["id"]:
                    raise HTTPException(409, "Le compte Chat sélectionné n’est plus disponible sur cet appareil.")
                if previous_active != existing_account["id"]:
                    await request.app.state.db.push_tokens.delete_many({
                        "chat_session_id": previous_active,
                    })
                await touch_chat_session(request.app.state.db, existing_account["id"])
                await _mark_chat_opened(request.app.state.db, user["id"], now())
                return

            await request.app.state.db.identity_chat_sessions.update_one(
                {"id": existing_account["id"], "device_id": device["id"]},
                {"$set": {"revoked": True}},
            )
            await request.app.state.db.identity_chat_devices.update_one(
                {"id": device["id"]},
                {"$pull": {"session_ids": existing_account["id"], "user_ids": user["id"]}},
            )
            await request.app.state.db.push_tokens.delete_many({
                "chat_session_id": existing_account["id"],
            })
            device = await request.app.state.db.identity_chat_devices.find_one(
                {"id": device["id"], "revoked": False},
            ) or device
    device_secret = request.cookies.get(DEVICE_COOKIE, "")
    if device is None and device_secret:
        raise HTTPException(401, "La session de cet appareil a expiré. Reconnectez-vous au Chat.")

    timestamp = now()
    secret = secrets.token_urlsafe(32)
    device_id = device["id"] if device else secrets.token_urlsafe(18)
    session = {
        "id": secrets.token_urlsafe(18), "digest": digest(secret),
        "user_id": user["id"], "email_digest": digest(user["email"].lower()),
        "device_id": device_id,
        "device": request.headers.get("user-agent", "Appareil inconnu")[:240],
        "created_at": timestamp, "last_seen": timestamp,
        "expires_at": timestamp + 30 * DAY, "absolute_expires_at": timestamp + 90 * DAY,
        "revoked": False,
    }
    model_name = device_model_name(
        session["device"], request.headers.get("x-spv-device-name"),
    )
    if model_name:
        session["device_name"] = model_name
    app_platform = request.headers.get("x-spv-app-platform", "").strip().lower()
    if app_platform in ("android", "ios"):
        session["app_platform"] = app_platform
    await db.identity_chat_sessions.insert_one(session)
    if device:
        result = await db.identity_chat_devices.update_one({
            "id": device["id"], "revoked": False, "expires_at": {"$gt": now()},
            "$expr": {"$and": [
                {"$lt": [{"$size": {"$ifNull": ["$session_ids", []]}}, MAX_CHAT_ACCOUNTS]},
                {"$eq": [{"$in": [user["id"], {"$ifNull": ["$user_ids", []]}]}, False]},
            ]},
        }, {
            "$addToSet": {"session_ids": session["id"], "user_ids": user["id"]},
            "$set": {"active_session_id": session["id"]},
        })
        if result.modified_count != 1:
            await db.identity_chat_sessions.update_one(
                {"id": session["id"]}, {"$set": {"revoked": True}},
            )
            raise HTTPException(409, "Les quatre comptes Chat de cet appareil sont déjà utilisés.")
    else:
        device_secret = secrets.token_urlsafe(32)
        await db.identity_chat_devices.insert_one({
            "id": device_id, "digest": digest(device_secret),
            "active_session_id": session["id"],
            "session_ids": [session["id"]], "user_ids": [user["id"]],
            "created_at": timestamp, "expires_at": timestamp + 30 * DAY,
            "absolute_expires_at": timestamp + 90 * DAY, "revoked": False,
        })
        set_chat_cookie(request, response, DEVICE_COOKIE, device_secret, 30 * 86400)
    await _mark_chat_opened(db, user["id"], timestamp)
    set_chat_cookie(request, response, COOKIE, secret, 30 * 86400)


async def renew_chat(request, response, row):
    absolute = row["absolute_expires_at"]
    if absolute.tzinfo is None:
        absolute = absolute.replace(tzinfo=timezone.utc)
    expiry = min(now() + 30 * DAY, absolute)
    await request.app.state.db.identity_chat_sessions.update_one(
        {"id": row["id"], "revoked": False}, {"$set": {"expires_at": expiry, "last_seen": now()}},
    )
    if request.cookies.get(COOKIE):
        set_chat_cookie(request, response, COOKIE, request.cookies[COOKIE], max(0, int((expiry - now()).total_seconds())))
    device_secret = request.cookies.get(DEVICE_COOKIE, "")
    if device_secret:
        device = await request.app.state.db.identity_chat_devices.find_one({
            "digest": digest(device_secret), "revoked": False,
        })
        if device:
            absolute = device.get("absolute_expires_at", absolute)
            if absolute.tzinfo is None:
                absolute = absolute.replace(tzinfo=timezone.utc)
            device_expiry = min(now() + 30 * DAY, absolute)
            await request.app.state.db.identity_chat_devices.update_one(
                {"id": device["id"], "revoked": False},
                {"$set": {"expires_at": device_expiry}},
            )
            set_chat_cookie(request, response, DEVICE_COOKIE, device_secret, max(0, int((device_expiry - now()).total_seconds())))
