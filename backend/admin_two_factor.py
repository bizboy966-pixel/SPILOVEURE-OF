"""TOTP enrollment and step-up authentication for administrator routes."""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import re
import secrets
import struct
import time
from datetime import datetime, timedelta, timezone
from urllib.parse import quote

import jwt
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from fastapi import APIRouter, Depends, Header, HTTPException, Request
from pydantic import BaseModel, Field

from auth import JWT_ALGORITHM, JWT_SECRET, get_current_user, require_admin
from identity_core import rate_limit, remote_key

router = APIRouter(prefix="/auth/admin-2fa", tags=["admin-two-factor"])
ISSUER = "SPILOVEURE"
STEP_UP_SECONDS = 8 * 60 * 60
PENDING_SECONDS = 10 * 60
AAD = b"SPILOVEURE-admin-totp-v1"
AUDIT_GENESIS = "0" * 64
_AUDIT_HEAD_ID = "admin-sensitive-operations"
_AUDIT_RECORDS = "admin_security_audit"
_AUDIT_HEADS = "admin_security_audit_heads"
_SECRET_FIELD = re.compile(
    r"(?:secret|private.?key|public.?key|api.?key|api.?url|credential|password|"
    r"authorization|otp|token|user.?id|merchant.?id|account.?id|client.?id)",
    re.I,
)
_AUDIT_FIELDS = {
    "action", "amount", "bucket", "level", "new_sponsor_username",
    "new_parent_username", "new_leg", "enabled", "rate_percent",
    "fixed_amount", "buy_enabled", "xof_per_unit_buy", "sell_enabled",
    "xof_per_unit_sell", "fee_percent", "fee_flat", "min_amount",
    "max_amount", "crypto_fee_percent", "crypto_fee_flat",
    "crypto_min_amount", "allowed_days", "open_time", "close_time",
    "timezone", "payin_enabled", "payout_enabled",
    "payin_local_currency_confirmed", "mobile_money_only_confirmed",
    "payout_ip_confirmed", "payin_country_codes", "ashtec_enabled",
    "ashtec_user_id", "biztranspay_enabled", "biztranspay_payin_enabled",
    "biztranspay_payout_enabled", "biztranspay_public_key",
    "biztranspay_secret_key", "biztranspay_api_key",
    "biztranspay_webhook_secret", "ashtec_api_key",
    "ashtec_webhook_secret", "priority", "mode", "country_code",
    "operator_code", "kind", "manual_confirmation",
}


class CodeIn(BaseModel):
    username: str = Field(min_length=1, max_length=30)
    code: str = Field(min_length=6, max_length=32)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _secret_key() -> bytes:
    # Reuse the existing private JWT secret with domain separation instead
    # of adding a second credential that could drift between the VPS and app.
    if JWT_SECRET == "dev-secret" or len(JWT_SECRET.encode("utf-8")) < 32:
        raise RuntimeError("A strong JWT_SECRET is required for administrator 2FA.")
    return hashlib.sha256(AAD + b"\0" + JWT_SECRET.encode("utf-8")).digest()


def encrypt_totp_secret(secret: str) -> str:
    nonce = secrets.token_bytes(12)
    encrypted = AESGCM(_secret_key()).encrypt(nonce, secret.encode("ascii"), AAD)
    return base64.urlsafe_b64encode(nonce + encrypted).decode("ascii").rstrip("=")


def decrypt_totp_secret(value: str) -> str:
    raw = base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))
    nonce, encrypted = raw[:12], raw[12:]
    return AESGCM(_secret_key()).decrypt(nonce, encrypted, AAD).decode("ascii")


def generate_totp_secret() -> str:
    return base64.b32encode(secrets.token_bytes(20)).decode("ascii").rstrip("=")


def _totp_at(secret: str, timestamp: int) -> str:
    key = base64.b32decode(secret + "=" * (-len(secret) % 8), casefold=True)
    counter = int(timestamp // 30)
    digest = hmac.new(key, struct.pack(">Q", counter), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    value = (struct.unpack(">I", digest[offset:offset + 4])[0] & 0x7FFFFFFF) % 1_000_000
    return f"{value:06d}"


def verify_totp(secret: str, code: str, timestamp: int | None = None) -> bool:
    candidate = (code or "").strip()
    if len(candidate) != 6 or not candidate.isdigit():
        return False
    current = int(time.time()) if timestamp is None else int(timestamp)
    try:
        return any(
            hmac.compare_digest(_totp_at(secret, current + offset * 30), candidate)
            for offset in (-1, 0, 1)
        )
    except (ValueError, TypeError):
        return False


def provisioning_uri(secret: str, username: str) -> str:
    label = quote(f"{ISSUER}:{username}", safe="")
    return f"otpauth://totp/{label}?secret={secret}&issuer={quote(ISSUER)}&algorithm=SHA1&digits=6&period=30"


def _backup_digest(code: str) -> str:
    normalized = (code or "").replace("-", "").replace(" ", "").upper()
    if not re.fullmatch(r"[0-9A-F]{16}", normalized):
        return ""
    return hmac.new(JWT_SECRET.encode("utf-8"), normalized.encode("ascii"), hashlib.sha256).hexdigest()


def generate_backup_codes() -> tuple[list[str], list[str]]:
    codes = [secrets.token_hex(8).upper() for _ in range(10)]
    hashes = [_backup_digest(code) for code in codes]
    display = ["-".join(code[index:index + 4] for index in range(0, len(code), 4)) for code in codes]
    return display, hashes


def create_step_up_token(user_id: str, auth_version: int) -> str:
    now = datetime.now(timezone.utc)
    return jwt.encode(
        {
            "sub": user_id,
            "type": "admin_step_up",
            "auth_version": auth_version,
            "iat": now,
            "exp": now + timedelta(seconds=STEP_UP_SECONDS),
        },
        JWT_SECRET,
        algorithm=JWT_ALGORITHM,
    )


def validate_step_up_token(token: str, user: dict) -> bool:
    try:
        payload = jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGORITHM])
        return (
            payload.get("type") == "admin_step_up"
            and payload.get("sub") == user.get("id")
            and payload.get("auth_version", 0) == user.get("auth_version", 0)
        )
    except Exception:
        return False


def _assert_admin(user: dict) -> None:
    if user.get("role") != "admin":
        raise HTTPException(403, "Accès réservé à l’administrateur.")


async def _limit(request: Request, user_id: str, action: str, limit: int) -> None:
    db = request.app.state.db
    await rate_limit(db, f"admin-2fa-{action}-user:{user_id}", limit, 300)
    await rate_limit(db, f"admin-2fa-{action}-ip:{remote_key(request)}", limit * 3, 300)


def _totp_counter(secret: str, code: str, timestamp: int | None = None) -> int | None:
    candidate = (code or "").strip()
    if len(candidate) != 6 or not candidate.isascii() or not candidate.isdigit():
        return None
    current = int(time.time()) if timestamp is None else int(timestamp)
    try:
        for offset in (0, -1, 1):
            counter = int((current + offset * 30) // 30)
            expected = _totp_at(secret, counter * 30)
            if hmac.compare_digest(expected, candidate):
                return counter
    except (ValueError, TypeError):
        return None
    return None


def _is_expired_totp(secret: str, code: str, timestamp: int | None = None) -> bool:
    candidate = (code or "").strip()
    if len(candidate) != 6 or not candidate.isascii() or not candidate.isdigit():
        return False
    current = int(time.time()) if timestamp is None else int(timestamp)
    current_counter = current // 30
    try:
        return any(
            hmac.compare_digest(_totp_at(secret, counter * 30), candidate)
            for counter in range(max(0, current_counter - 10), current_counter - 1)
        )
    except (ValueError, TypeError):
        return False


def _json_safe(value):
    if isinstance(value, datetime):
        normalized = value.astimezone(timezone.utc) if value.tzinfo else value.replace(
            tzinfo=timezone.utc
        )
        normalized = normalized.replace(microsecond=(normalized.microsecond // 1000) * 1000)
        return normalized.isoformat()
    if isinstance(value, dict):
        return {str(key): _json_safe(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_json_safe(item) for item in value]
    if isinstance(value, (str, int, float, bool)) or value is None:
        return value
    return str(value)[:200]


def _redact_sensitive_fields(value):
    if isinstance(value, dict):
        out = {}
        for key, item in value.items():
            if _SECRET_FIELD.search(str(key)):
                raw = str(item or "")
                out[str(key)] = {
                    "configured": bool(raw and raw != "DELETE"),
                    "fingerprint": hmac.new(
                        JWT_SECRET.encode("utf-8"), raw.encode("utf-8"), hashlib.sha256
                    ).hexdigest() if raw and raw != "DELETE" else None,
                }
            else:
                out[str(key)] = _redact_sensitive_fields(item)
        return out
    if isinstance(value, list):
        return [_redact_sensitive_fields(item) for item in value]
    return _json_safe(value)


async def _request_summary(request: Request) -> dict:
    try:
        payload = json.loads((await request.body()).decode("utf-8"))
    except Exception:
        return {}
    if not isinstance(payload, dict):
        return {}
    selected = {key: value for key, value in payload.items() if key in _AUDIT_FIELDS}
    return _redact_sensitive_fields(selected)


async def append_admin_security_event(
    db, *, admin: dict, action: str, target: str, outcome: str,
    request: Request, details: dict | None = None,
) -> dict:
    """Append a hash-chained event. Fail closed if the audit cannot be written."""
    now = _now()
    headers = getattr(request, "headers", {})
    session_token = headers.get("X-Admin-Step-Up", "")
    try:
        ip_address = remote_key(request)
    except Exception:
        ip_address = "unknown"
    event = {
        "admin_id": str(admin.get("id") or ""),
        "admin_username": str(admin.get("username") or "")[:80],
        "action": str(action)[:160],
        "target": str(target)[:300],
        "at": now,
        "totp_result": outcome,
        "ip": ip_address,
        "session": {
            "auth_version": admin.get("auth_version", 0),
            "step_up_fingerprint": hashlib.sha256(session_token.encode("utf-8")).hexdigest()
                if session_token else None,
            "device": str(headers.get("X-SPV-Device-Name") or "")[:80],
            "platform": str(headers.get("X-SPV-App-Platform") or "")[:24],
            "user_agent": str(headers.get("user-agent") or "")[:200],
        },
        "details": _redact_sensitive_fields(details or {}),
    }
    heads = db[_AUDIT_HEADS]
    records = db[_AUDIT_RECORDS]
    await heads.update_one(
        {"_id": _AUDIT_HEAD_ID},
        {"$setOnInsert": {"sequence": 0, "entry_hash": AUDIT_GENESIS}},
        upsert=True,
    )
    for _ in range(20):
        head = await heads.find_one({"_id": _AUDIT_HEAD_ID}) or {
            "sequence": 0, "entry_hash": AUDIT_GENESIS,
        }
        sequence = int(head.get("sequence") or 0) + 1
        payload = {**event, "sequence": sequence, "previous_hash": head.get("entry_hash") or AUDIT_GENESIS}
        canonical = json.dumps(_json_safe(payload), sort_keys=True, separators=(",", ":"), ensure_ascii=False)
        entry_hash = hmac.new(
            JWT_SECRET.encode("utf-8"),
            (payload["previous_hash"] + canonical).encode("utf-8"),
            hashlib.sha256,
        ).hexdigest()
        claimed = await heads.update_one(
            {"_id": _AUDIT_HEAD_ID, "sequence": sequence - 1,
             "entry_hash": payload["previous_hash"]},
            {"$set": {"sequence": sequence, "entry_hash": entry_hash, "updated_at": now}},
        )
        if claimed.modified_count != 1:
            continue
        record = {**payload, "entry_hash": entry_hash}
        await records.insert_one(record)
        return record
    raise RuntimeError("Unable to append administrator security audit event.")


async def record_admin_operation_change(
    request: Request, admin: dict, action: str, target: str,
    before: dict | None, after: dict | None,
) -> None:
    await append_admin_security_event(
        request.app.state.db, admin=admin, action=action, target=target,
        outcome="change_recorded", request=request,
        details={"before": before or {}, "after": after or {}},
    )


async def require_admin_operation(
    request: Request,
    user: dict = Depends(require_admin),
    code: str | None = Header(default=None, alias="X-Admin-Operation-TOTP"),
) -> dict:
    """Require a fresh, single-use TOTP for one sensitive admin operation."""
    _assert_admin(user)
    db = request.app.state.db
    action = request.scope.get("route").name if request.scope.get("route") else "admin_sensitive_operation"
    target = request.url.path
    summary = await _request_summary(request)
    try:
        await _limit(request, user["id"], "operation", 8)
    except HTTPException:
        await append_admin_security_event(
            db, admin=user, action=action, target=target, outcome="rate_limited",
            request=request, details={"requested": summary},
        )
        raise

    status = "missing" if not code else "invalid"
    matched_counter = None
    mfa = await db.admin_mfa.find_one({"user_id": user["id"]})
    if mfa and mfa.get("totp_enabled") and mfa.get("totp_secret_enc") and code:
        try:
            secret = decrypt_totp_secret(mfa["totp_secret_enc"])
            matched_counter = _totp_counter(secret, code)
            if matched_counter is not None:
                previous_counter = mfa.get("last_operation_totp_counter")
                if previous_counter is not None and matched_counter <= int(previous_counter):
                    status = "replayed"
                    matched_counter = None
                else:
                    claimed = await db.admin_mfa.update_one(
                        {"user_id": user["id"], "$or": [
                            {"last_operation_totp_counter": {"$exists": False}},
                            {"last_operation_totp_counter": {"$lt": matched_counter}},
                        ]},
                        {"$set": {
                            "last_operation_totp_counter": matched_counter,
                            "last_operation_totp_used_at": _now(),
                        }},
                    )
                    if claimed.modified_count == 1:
                        status = "valid"
                    else:
                        status = "replayed"
                        matched_counter = None
            elif _is_expired_totp(secret, code):
                status = "expired"
        except Exception:
            status = "unavailable"

    await append_admin_security_event(
        db, admin=user, action=action, target=target, outcome=status,
        request=request,
        details={"requested": summary, "totp_counter": matched_counter},
    )
    if status != "valid":
        messages = {
            "missing": "ADMIN_OPERATION_TOTP_REQUIRED",
            "replayed": "Ce code TOTP a déjà été utilisé. Attendez le code suivant.",
            "expired": "Code TOTP expiré. Utilisez le code actuel de votre application.",
            "unavailable": "La vérification TOTP est indisponible.",
        }
        raise HTTPException(403, messages.get(status, "Code TOTP invalide. Action refusée."))
    request.state.admin_operation_totp_counter = matched_counter
    return user


async def verify_admin_security_audit(db) -> dict:
    """Verify the persisted append-only sequence and hash chain."""
    rows = await db[_AUDIT_RECORDS].find({}).sort("sequence", 1).to_list(None)
    previous_hash = AUDIT_GENESIS
    for expected_sequence, row in enumerate(rows, start=1):
        if row.get("sequence") != expected_sequence or row.get("previous_hash") != previous_hash:
            return {"valid": False, "checked": expected_sequence - 1}
        entry = {key: value for key, value in row.items() if key not in {"_id", "entry_hash"}}
        canonical = json.dumps(_json_safe(entry), sort_keys=True, separators=(",", ":"), ensure_ascii=False)
        expected_hash = hmac.new(
            JWT_SECRET.encode("utf-8"),
            (previous_hash + canonical).encode("utf-8"),
            hashlib.sha256,
        ).hexdigest()
        if not hmac.compare_digest(expected_hash, str(row.get("entry_hash") or "")):
            return {"valid": False, "checked": expected_sequence - 1}
        previous_hash = expected_hash
    head = await db[_AUDIT_HEADS].find_one({"_id": _AUDIT_HEAD_ID}) or {}
    valid = int(head.get("sequence") or 0) == len(rows) and (
        head.get("entry_hash") or AUDIT_GENESIS
    ) == previous_hash
    return {"valid": valid, "checked": len(rows), "last_hash": previous_hash}


@router.get("/status")
async def status(request: Request, user: dict = Depends(get_current_user)):
    _assert_admin(user)
    record = await request.app.state.db.admin_mfa.find_one(
        {"user_id": user["id"]}, {"_id": 0, "totp_enabled": 1}
    )
    return {"enabled": bool(record and record.get("totp_enabled"))}


@router.post("/setup")
async def setup(request: Request, user: dict = Depends(get_current_user)):
    _assert_admin(user)
    await _limit(request, user["id"], "setup", 5)
    db = request.app.state.db
    record = await db.admin_mfa.find_one({"user_id": user["id"]}, {"_id": 0, "totp_enabled": 1})
    if record and record.get("totp_enabled"):
        raise HTTPException(409, "La double authentification est déjà activée.")
    try:
        secret = generate_totp_secret()
        encrypted = encrypt_totp_secret(secret)
    except RuntimeError:
        raise HTTPException(503, "La configuration de sécurité du serveur doit être renforcée.")
    expiry = _now() + timedelta(seconds=PENDING_SECONDS)
    await db.admin_mfa.update_one(
        {"user_id": user["id"]},
        {"$set": {"pending_secret_enc": encrypted, "pending_expires_at": expiry},
         "$setOnInsert": {"user_id": user["id"], "totp_enabled": False}},
        upsert=True,
    )
    return {
        "secret": secret,
        "issuer": ISSUER,
        "account": user["username"],
        "provisioning_uri": provisioning_uri(secret, user["username"]),
        "expires_in": PENDING_SECONDS,
    }


@router.post("/confirm")
async def confirm(payload: CodeIn, request: Request, user: dict = Depends(get_current_user)):
    _assert_admin(user)
    await _limit(request, user["id"], "confirm", 5)
    if payload.username.strip().casefold() != str(user.get("username", "")).casefold():
        raise HTTPException(401, "Nom d’utilisateur ou code incorrect.")
    db = request.app.state.db
    record = await db.admin_mfa.find_one({"user_id": user["id"]})
    if record and record.get("totp_enabled"):
        raise HTTPException(409, "La double authentification est déjà activée.")
    expiry = record.get("pending_expires_at") if record else None
    if expiry and expiry.tzinfo is None:
        expiry = expiry.replace(tzinfo=timezone.utc)
    if not record or not record.get("pending_secret_enc") or not expiry or expiry <= _now():
        raise HTTPException(410, "La configuration a expiré. Recommencez l’activation.")
    try:
        secret = decrypt_totp_secret(record["pending_secret_enc"])
    except Exception:
        raise HTTPException(503, "La configuration de sécurité du serveur est indisponible.")
    if not verify_totp(secret, payload.code):
        raise HTTPException(401, "Code incorrect. Vérifiez l’heure de votre appareil.")

    backup_codes, backup_hashes = generate_backup_codes()
    saved = await db.admin_mfa.update_one(
        {"user_id": user["id"], "pending_secret_enc": record["pending_secret_enc"]},
        {
            "$set": {
                "totp_enabled": True,
                "totp_secret_enc": record["pending_secret_enc"],
                "backup_code_hashes": backup_hashes,
                "updated_at": _now(),
            },
            "$unset": {"pending_secret_enc": "", "pending_expires_at": ""},
        },
    )
    if saved.modified_count != 1:
        raise HTTPException(409, "La configuration a changé. Recommencez l’activation.")
    return {
        "step_up_token": create_step_up_token(user["id"], user.get("auth_version", 0)),
        "expires_in": STEP_UP_SECONDS,
        "backup_codes": backup_codes,
    }


@router.post("/verify")
async def verify(payload: CodeIn, request: Request, user: dict = Depends(get_current_user)):
    _assert_admin(user)
    await _limit(request, user["id"], "verify", 5)
    if payload.username.strip().casefold() != str(user.get("username", "")).casefold():
        raise HTTPException(401, "Nom d’utilisateur ou code incorrect.")
    db = request.app.state.db
    record = await db.admin_mfa.find_one({"user_id": user["id"]})
    if not record or not record.get("totp_enabled") or not record.get("totp_secret_enc"):
        raise HTTPException(403, "ADMIN_2FA_SETUP_REQUIRED")
    try:
        secret = decrypt_totp_secret(record["totp_secret_enc"])
    except Exception:
        raise HTTPException(503, "La configuration de sécurité du serveur est indisponible.")

    valid = verify_totp(secret, payload.code)
    if not valid:
        backup_hash = _backup_digest(payload.code)
        if backup_hash in record.get("backup_code_hashes", []):
            consumed = await db.admin_mfa.update_one(
                {"user_id": user["id"], "backup_code_hashes": backup_hash},
                {"$pull": {"backup_code_hashes": backup_hash}},
            )
            valid = consumed.modified_count == 1
    if not valid:
        raise HTTPException(401, "Nom d’utilisateur ou code incorrect.")

    return {
        "step_up_token": create_step_up_token(user["id"], user.get("auth_version", 0)),
        "expires_in": STEP_UP_SECONDS,
    }


@router.get("/security-audit/verify")
async def security_audit_status(request: Request, user: dict = Depends(get_current_user)):
    _assert_admin(user)
    return await verify_admin_security_audit(request.app.state.db)
