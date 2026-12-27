"""Monthly promoter salary for direct, paid Level 1 activations."""
from __future__ import annotations

import asyncio
import hashlib
import logging
import math
import re
import uuid
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Request
from pymongo.errors import DuplicateKeyError

from auth import get_current_user
from finance_tracking import PROMOTER_SALARY_FIELD, ensure_user_tracking

log = logging.getLogger("promoter_salary")

DEFAULT_UNIT_AMOUNT_XOF = 150
DEFAULT_MIN_REFERRALS = 10
MAX_MONTHLY_REFERRALS = 100_000
MAX_UNIT_AMOUNT_XOF = 1_000_000
MONTH_TIMEZONE = ZoneInfo("Africa/Lome")
PAID_ACTIVATION_SOURCES = {
    "ashtecpay", "sendavapay", "izichange", "biztranspay", "moneyfusion",
    "gateway_return", "admin_validate", "manual_reprocess", "manual_review",
}
VALID_PAYMENT_STATUSES = {"paid", "validated"}
MONTH_NAMES_FR = (
    "janvier", "février", "mars", "avril", "mai", "juin",
    "juillet", "août", "septembre", "octobre", "novembre", "décembre",
)

router = APIRouter(
    prefix="/api/promoter-salary",
    tags=["promoter-salary"],
    dependencies=[Depends(get_current_user)],
)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def period_key_for(value: datetime) -> str:
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    local = value.astimezone(MONTH_TIMEZONE)
    return f"{local.year:04d}-{local.month:02d}"


def _parse_period_key(key: str) -> tuple[int, int]:
    if not re.fullmatch(r"\d{4}-(0[1-9]|1[0-2])", key):
        raise HTTPException(400, "Période mensuelle invalide.")
    year, month = key.split("-")
    return int(year), int(month)


def _period_label(key: str) -> str:
    year, month = _parse_period_key(key)
    return f"{MONTH_NAMES_FR[month - 1].capitalize()} {year}"


def _period_index(key: str) -> int:
    year, month = _parse_period_key(key)
    return year * 12 + month - 1


def _period_key_from_index(index: int) -> str:
    year, month_zero_based = divmod(index, 12)
    return f"{year:04d}-{month_zero_based + 1:02d}"


def _closed_period(key: str, now: datetime) -> bool:
    return key < period_key_for(now)


def _normalize_datetime(value: datetime) -> datetime:
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value


def _month_close_at(value: datetime) -> datetime:
    local = _normalize_datetime(value).astimezone(MONTH_TIMEZONE)
    next_year = local.year + (1 if local.month == 12 else 0)
    next_month = 1 if local.month == 12 else local.month + 1
    return datetime(next_year, next_month, 1, tzinfo=MONTH_TIMEZONE).astimezone(timezone.utc)


def _year_to_date_period_keys(value: datetime) -> list[str]:
    local = _normalize_datetime(value).astimezone(MONTH_TIMEZONE)
    return [f"{local.year:04d}-{month:02d}" for month in range(1, local.month + 1)]


async def get_program_settings(db) -> dict:
    doc = await db.app_settings.find_one(
        {"_id": "promoter_salary"},
        {"_id": 0, "unit_amount_xof": 1, "minimum_referrals": 1,
         "updated_at": 1, "updated_by": 1},
    ) or {}
    try:
        amount = int(doc.get("unit_amount_xof", DEFAULT_UNIT_AMOUNT_XOF))
        if not 1 <= amount <= MAX_UNIT_AMOUNT_XOF:
            raise ValueError
    except (TypeError, ValueError):
        amount = DEFAULT_UNIT_AMOUNT_XOF
    try:
        minimum = int(doc.get("minimum_referrals", DEFAULT_MIN_REFERRALS))
        if not 1 <= minimum <= MAX_MONTHLY_REFERRALS:
            raise ValueError
    except (TypeError, ValueError):
        minimum = DEFAULT_MIN_REFERRALS
    return {
        "unit_amount_xof": amount,
        "minimum_referrals": minimum,
        "updated_at": doc.get("updated_at"),
        "updated_by": doc.get("updated_by"),
    }


async def initialize_indexes(db) -> None:
    """Create unique constraints used for sale and monthly payout idempotency."""
    await db.promoter_salary_sales.create_index(
        "sale_reference", unique=True, name="promoter_salary_sale_reference_unique",
    )
    await db.promoter_salary_sales.create_index(
        [("promoter_user_id", 1), ("period_key", 1), ("created_at", -1)],
        name="promoter_salary_sales_by_period",
    )
    await db.promoter_salary_periods.create_index(
        [("user_id", 1), ("period_key", 1)], unique=True,
        name="promoter_salary_period_user_month_unique",
    )
    await db.promoter_salary_periods.create_index(
        "transaction_ref", unique=True, sparse=True,
        name="promoter_salary_transaction_reference_unique",
    )
    await db.promoter_salary_events.create_index(
        [("user_id", 1), ("changed_at", -1)],
        name="promoter_salary_admin_events",
    )


async def set_program_enabled(db, user_id: str, enabled: bool, admin: dict) -> dict:
    user = await db.users.find_one({"id": user_id}, {"_id": 0, "id": 1, "promoter_salary_enabled": 1})
    if not user:
        raise HTTPException(404, "Utilisateur introuvable.")
    previous = bool(user.get("promoter_salary_enabled", False))
    if previous == enabled:
        return {"ok": True, "enabled": enabled, "changed": False}
    changed_at = _now()
    filter_query = {"id": user_id}
    if previous:
        filter_query["promoter_salary_enabled"] = True
    else:
        filter_query["$or"] = [
            {"promoter_salary_enabled": False},
            {"promoter_salary_enabled": {"$exists": False}},
        ]
    actor_id = str(admin.get("id") or "")
    actor_name = admin.get("username") or "Administrateur"
    metadata = (
        {
            "promoter_salary_enabled_at": changed_at,
            "promoter_salary_enabled_by": actor_name,
            "promoter_salary_enabled_by_id": actor_id,
        }
        if enabled else {
            "promoter_salary_disabled_at": changed_at,
            "promoter_salary_disabled_by": actor_name,
            "promoter_salary_disabled_by_id": actor_id,
        }
    )
    event = {
        "id": str(uuid.uuid4()),
        "enabled": enabled,
        "changed_at": changed_at,
        "admin_id": actor_id,
        "admin_username": actor_name,
    }
    result = await db.users.update_one(
        filter_query,
        {
            "$set": {"promoter_salary_enabled": enabled, **metadata},
            "$push": {"promoter_salary_program_history": {"$each": [event], "$slice": -100}},
        },
    )
    if not result.modified_count:
        fresh = await db.users.find_one(
            {"id": user_id}, {"_id": 0, "promoter_salary_enabled": 1},
        )
        current = bool((fresh or {}).get("promoter_salary_enabled", False))
        return {"ok": True, "enabled": current, "changed": False}
    try:
        await db.promoter_salary_events.insert_one({"user_id": user_id, **event})
    except Exception:
        # The change and its latest actor/date are already persisted atomically
        # on the user document; this collection is only a query-friendly mirror.
        log.exception("Salary admin event mirror insert failed for %s", user_id)
    return {"ok": True, "enabled": enabled, "changed": True, "changed_at": changed_at}


async def _activation_proof(db, member_id: str) -> tuple[str | None, str | None]:
    """Return the confirmed payment or manual activation reference."""
    payment = await db.payments.find_one(
        {
            "user_id": member_id, "level": 1,
            "status": {"$in": list(VALID_PAYMENT_STATUSES)},
        },
        {"_id": 0, "reference": 1, "transaction_id": 1, "id": 1},
        sort=[("created_at", -1)],
    )
    payment_ref = None
    if payment:
        payment_ref = (
            payment.get("reference") or payment.get("transaction_id") or payment.get("id")
        )
    activation = await db.activations.find_one(
        {
            "user_id": member_id, "level": 1,
            "status": {"$in": list(VALID_PAYMENT_STATUSES)},
        },
        {"_id": 0, "id": 1, "transaction_ref": 1},
        sort=[("created_at", -1)],
    )
    activation_ref = None
    if activation:
        activation_ref = activation.get("id") or activation.get("transaction_ref")
    return (str(payment_ref) if payment_ref else None,
            str(activation_ref) if activation_ref else None)


async def record_paid_level1_sale(
    db,
    member_id: str,
    source: str,
    *,
    promoter_id: str | None = None,
    enabled_at_sale: bool | None = None,
    sale_at: datetime | None = None,
) -> bool:
    """Record one eligible paid activation when its direct seller is enabled."""
    if source not in PAID_ACTIVATION_SOURCES:
        return False
    member = await db.users.find_one(
        {"id": member_id, "max_level": {"$gte": 1}},
        {"_id": 0, "id": 1, "username": 1, "sponsor_id": 1},
    )
    promoter_id = promoter_id or (member or {}).get("sponsor_id")
    if not promoter_id or not enabled_at_sale:
        return False
    promoter = await db.users.find_one(
        {"id": promoter_id},
        {"_id": 0, "id": 1},
    )
    if not promoter:
        return False
    payment_ref, activation_ref = await _activation_proof(db, member_id)
    if not payment_ref and not activation_ref:
        # Only record activations backed by a settled payment or an approved
        # manual activation row. Free admin grants and pending payments do not qualify.
        return False
    now = sale_at or _now()
    key = period_key_for(now)
    sale_reference = f"activation-l1:{member_id}"
    try:
        await db.promoter_salary_sales.insert_one({
            "id": sale_reference,
            "sale_reference": sale_reference,
            "promoter_user_id": promoter_id,
            "sale_user_id": member_id,
            "sale_username": (member or {}).get("username"),
            "payment_reference": payment_ref,
            "activation_reference": activation_ref,
            "source": source,
            "enabled_at_sale": True,
            "period_key": key,
            "created_at": now,
        })
    except DuplicateKeyError:
        return False
    await db.promoter_salary_periods.update_one(
        {"user_id": promoter_id, "period_key": key},
        {"$setOnInsert": {
            "user_id": promoter_id,
            "period_key": key,
            "status": "pending",
            "created_at": now,
        }},
        upsert=True,
    )
    return True


async def _valid_sales_from(db, candidates: list[dict]) -> list[dict]:
    """Validate a sale batch with bounded database reads instead of per-row lookups."""
    candidates = [sale for sale in candidates if sale.get("enabled_at_sale")]
    if not candidates:
        return []
    member_ids = list({sale.get("sale_user_id") for sale in candidates if sale.get("sale_user_id")})
    payment_refs = list({sale.get("payment_reference") for sale in candidates if sale.get("payment_reference")})
    activation_refs = list({
        sale.get("activation_reference") for sale in candidates if sale.get("activation_reference")
    })

    member_query = db.users.find(
        {"id": {"$in": member_ids}, "max_level": {"$gte": 1}},
        {"_id": 0, "id": 1},
    ).to_list(None)
    payment_query = db.payments.find(
        {"$or": [
            {"reference": {"$in": payment_refs}},
            {"transaction_id": {"$in": payment_refs}},
            {"id": {"$in": payment_refs}},
        ]},
        {"_id": 0, "reference": 1, "transaction_id": 1, "id": 1, "status": 1},
    ).to_list(None) if payment_refs else asyncio.sleep(0, result=[])
    activation_query = db.activations.find(
        {"$or": [
            {"id": {"$in": activation_refs}},
            {"transaction_ref": {"$in": activation_refs}},
        ]},
        {"_id": 0, "id": 1, "transaction_ref": 1, "status": 1},
    ).to_list(None) if activation_refs else asyncio.sleep(0, result=[])
    member_rows, payment_rows, activation_rows = await asyncio.gather(
        member_query, payment_query, activation_query,
    )
    active_members = {member["id"] for member in member_rows}
    payment_statuses: dict[str, str] = {}
    for payment in payment_rows:
        status = str(payment.get("status") or "").lower()
        for key in ("reference", "transaction_id", "id"):
            ref = payment.get(key)
            if ref:
                payment_statuses[str(ref)] = status
    activation_statuses: dict[str, str] = {}
    for activation in activation_rows:
        status = str(activation.get("status") or "").lower()
        for key in ("id", "transaction_ref"):
            ref = activation.get(key)
            if ref:
                activation_statuses[str(ref)] = status

    valid = []
    for sale in candidates:
        if sale.get("sale_user_id") not in active_members:
            continue
        confirmed = False
        payment_ref = sale.get("payment_reference")
        if payment_ref:
            status = payment_statuses.get(str(payment_ref))
            if status is not None:
                if status not in VALID_PAYMENT_STATUSES:
                    continue
                confirmed = True
        activation_ref = sale.get("activation_reference")
        if activation_ref:
            status = activation_statuses.get(str(activation_ref))
            if status is not None:
                if status not in VALID_PAYMENT_STATUSES:
                    continue
                confirmed = True
        if confirmed:
            valid.append(sale)
    return valid


async def _valid_sales(db, user_id: str, period_key: str) -> list[dict]:
    candidates = await db.promoter_salary_sales.find(
        {"promoter_user_id": user_id, "period_key": period_key},
        {"_id": 0},
    ).sort("created_at", 1).to_list(None)
    return await _valid_sales_from(db, candidates)


async def _valid_sales_by_period(
    db, user_id: str, period_keys: list[str],
) -> dict[str, list[dict]]:
    if not period_keys:
        return {}
    candidates = await db.promoter_salary_sales.find(
        {"promoter_user_id": user_id, "period_key": {"$in": period_keys}},
        {"_id": 0},
    ).sort([("period_key", 1), ("created_at", 1)]).to_list(None)
    valid_sales = await _valid_sales_from(db, candidates)
    grouped: dict[str, list[dict]] = {}
    for sale in valid_sales:
        grouped.setdefault(sale["period_key"], []).append(sale)
    return grouped


async def _require_enabled(db, user_id: str) -> dict:
    user = await db.users.find_one({"id": user_id}, {"_id": 0, "id": 1, "promoter_salary_enabled": 1})
    if not user:
        raise HTTPException(404, "Utilisateur introuvable.")
    if not user.get("promoter_salary_enabled"):
        raise HTTPException(403, "Le programme Salaire n’est pas activé pour ce compte.")
    return user


async def overview(db, user_id: str, now: datetime | None = None) -> dict:
    await _require_enabled(db, user_id)
    now = _normalize_datetime(now or _now())
    current_key = period_key_for(now)
    current_year_start = f"{current_key[:4]}-01"
    settings, period_docs = await asyncio.gather(
        get_program_settings(db),
        db.promoter_salary_periods.find(
            {
                "user_id": user_id,
                "period_key": {"$gte": current_year_start, "$lte": current_key},
            },
            {"_id": 0, "period_key": 1, "status": 1, "amount": 1,
             "sales_count": 1, "unit_amount_xof": 1, "minimum_referrals": 1,
             "verified_at": 1, "credited_at": 1, "transaction_ref": 1},
        ).to_list(None),
    )
    period_by_key = {
        item["period_key"]: item for item in period_docs if item.get("period_key")
    }
    period_keys = set(_year_to_date_period_keys(now)) | set(period_by_key) | {current_key}
    keys_requiring_sales = [
        key for key in period_keys
        if key in period_by_key and (
            period_by_key[key].get("status") != "paid"
            or "sales_count" not in period_by_key[key]
            or "amount" not in period_by_key[key]
        )
    ]
    sales_by_period = await _valid_sales_by_period(db, user_id, keys_requiring_sales)
    valid_counts = {key: len(sales_by_period.get(key, [])) for key in keys_requiring_sales}
    minimum_referrals = settings["minimum_referrals"]
    unit_amount = settings["unit_amount_xof"]
    periods = []
    for key in sorted(period_keys, reverse=True):
        settled = period_by_key.get(key) or {}
        paid_snapshot = (
            settled.get("status") == "paid"
            and "sales_count" in settled
            and "amount" in settled
        )
        sales_count = (
            int(settled.get("sales_count") or 0) if paid_snapshot
            else valid_counts.get(key, 0)
        )
        eligible = paid_snapshot or sales_count >= minimum_referrals
        amount = (
            int(settled.get("amount") or 0) if paid_snapshot
            else sales_count * unit_amount if eligible else 0
        )
        closed = _closed_period(key, now)
        status = (
            "paid" if paid_snapshot
            else "current" if key == current_key
            else "not_eligible" if closed and not eligible
            else "available" if closed
            else "current"
        )
        periods.append({
            "period_key": key,
            "label": _period_label(key),
            "sales_count": sales_count,
            "amount": amount,
            "status": status,
            "eligible": eligible,
            "minimum_referrals": (
                int(settled.get("minimum_referrals") or minimum_referrals)
                if paid_snapshot else minimum_referrals
            ),
            "unit_amount_xof": (
                int(settled.get("unit_amount_xof") or unit_amount)
                if paid_snapshot else unit_amount
            ),
            "can_verify": closed and eligible and not paid_snapshot,
            "verified_at": settled.get("verified_at"),
            "credited_at": settled.get("credited_at"),
            "transaction_ref": settled.get("transaction_ref"),
        })
    current = next(item for item in periods if item["period_key"] == current_key)
    closes_at = _month_close_at(now)
    return {
        "enabled": True,
        "unit_amount": unit_amount,
        "minimum_referrals": minimum_referrals,
        "server_now": now,
        "month_closes_at": closes_at,
        "seconds_until_close": max(0, math.ceil((closes_at - now).total_seconds())),
        "current_period": current,
        "periods": periods,
    }


async def period_sales(db, user_id: str, period_key: str) -> dict:
    await _require_enabled(db, user_id)
    _parse_period_key(period_key)
    settings, settled, sales = await asyncio.gather(
        get_program_settings(db),
        db.promoter_salary_periods.find_one(
            {"user_id": user_id, "period_key": period_key},
            {"_id": 0, "status": 1, "sales_count": 1, "amount": 1,
             "unit_amount_xof": 1, "minimum_referrals": 1},
        ),
        _valid_sales(db, user_id, period_key),
    )
    paid_snapshot = bool(
        settled and settled.get("status") == "paid"
        and "sales_count" in settled and "amount" in settled
    )
    sales_count = int(settled.get("sales_count") or 0) if paid_snapshot else len(sales)
    minimum_referrals = (
        int(settled.get("minimum_referrals") or settings["minimum_referrals"])
        if paid_snapshot else settings["minimum_referrals"]
    )
    unit_amount = (
        int(settled.get("unit_amount_xof") or settings["unit_amount_xof"])
        if paid_snapshot else settings["unit_amount_xof"]
    )
    eligible = paid_snapshot or sales_count >= minimum_referrals
    amount = (
        int(settled.get("amount") or 0) if paid_snapshot
        else sales_count * unit_amount if eligible else 0
    )
    return {
        "period_key": period_key,
        "label": _period_label(period_key),
        "sales_count": sales_count,
        "amount": amount,
        "eligible": eligible,
        "minimum_referrals": minimum_referrals,
        "unit_amount_xof": unit_amount,
        "items": [{
            "date": sale.get("created_at"),
            "reference": sale.get("payment_reference")
                or sale.get("activation_reference")
                or sale.get("sale_reference"),
            "product": "Vente directe payée de Niveau 1",
            "amount": unit_amount if eligible else 0,
        } for sale in sales],
    }


async def salary_history(
    db,
    user_id: str,
    *,
    before: str | None = None,
    limit: int = 12,
) -> dict:
    await _require_enabled(db, user_id)
    if not 1 <= limit <= 24:
        raise HTTPException(400, "La taille de page doit être comprise entre 1 et 24.")

    current_year = int(period_key_for(_now())[:4])
    latest_archived_key = f"{current_year - 1:04d}-12"
    start_rows, settings = await asyncio.gather(
        db.promoter_salary_periods.find(
            {"user_id": user_id},
            {"_id": 0, "period_key": 1},
        ).sort("period_key", 1).limit(1).to_list(length=1),
        get_program_settings(db),
    )
    if not start_rows:
        return {"items": [], "has_more": False, "next_before": None}

    first_recorded_year = _parse_period_key(start_rows[0]["period_key"])[0]
    earliest_index = _period_index(f"{first_recorded_year:04d}-01")
    latest_index = _period_index(latest_archived_key)
    page_start_index = latest_index
    if before is not None:
        _parse_period_key(before)
        page_start_index = min(latest_index, _period_index(before) - 1)
    if page_start_index < earliest_index:
        return {"items": [], "has_more": False, "next_before": None}

    page_keys = [
        _period_key_from_index(page_start_index - offset)
        for offset in range(min(limit, page_start_index - earliest_index + 1))
    ]
    has_more = bool(page_keys) and _period_index(page_keys[-1]) > earliest_index
    period_docs = await db.promoter_salary_periods.find(
        {"user_id": user_id, "period_key": {"$in": page_keys}},
        {"_id": 0, "period_key": 1, "status": 1, "sales_count": 1,
         "amount": 1, "unit_amount_xof": 1, "minimum_referrals": 1,
         "verified_at": 1, "credited_at": 1, "transaction_ref": 1},
    ).to_list(length=len(page_keys))
    period_by_key = {item["period_key"]: item for item in period_docs}

    keys_requiring_sales = [
        key for key, item in period_by_key.items()
        if item.get("status") != "paid"
        or "sales_count" not in item
        or "amount" not in item
    ]
    sales_by_period = await _valid_sales_by_period(db, user_id, keys_requiring_sales)
    valid_counts = {key: len(sales_by_period.get(key, [])) for key in keys_requiring_sales}

    items = []
    for key in page_keys:
        settled = period_by_key.get(key) or {}
        is_paid = settled.get("status") == "paid"
        paid_snapshot = (
            is_paid and "sales_count" in settled and "amount" in settled
        )
        minimum = (
            int(settled.get("minimum_referrals") or settings["minimum_referrals"])
            if paid_snapshot else settings["minimum_referrals"]
        )
        unit_amount = (
            int(settled.get("unit_amount_xof") or settings["unit_amount_xof"])
            if paid_snapshot else settings["unit_amount_xof"]
        )
        sales_count = (
            int(settled.get("sales_count") or 0)
            if paid_snapshot else valid_counts.get(key, 0)
        )
        eligible = is_paid or sales_count >= minimum
        items.append({
            "period_key": key,
            "label": _period_label(key),
            "sales_count": sales_count,
            "minimum_referrals": minimum,
            "unit_amount_xof": unit_amount,
            "amount": (
                int(settled.get("amount") or 0)
                if is_paid and "amount" in settled
                else sales_count * unit_amount if eligible else 0
            ),
            "status": (
                "paid" if is_paid
                else "available" if eligible
                else "not_eligible"
            ),
            "can_verify": not is_paid and eligible,
            "verified_at": settled.get("verified_at"),
            "credited_at": settled.get("credited_at"),
            "transaction_ref": settled.get("transaction_ref"),
        })

    return {
        "items": items,
        "has_more": has_more,
        "next_before": page_keys[-1] if has_more and page_keys else None,
    }


async def verify_period(db, user_id: str, period_key: str) -> dict:
    await _require_enabled(db, user_id)
    _parse_period_key(period_key)
    now = _now()
    if not _closed_period(period_key, now):
        raise HTTPException(409, "La période mensuelle est encore en cours.")
    settings = await get_program_settings(db)
    sales = await _valid_sales(db, user_id, period_key)
    minimum_referrals = settings["minimum_referrals"]
    if len(sales) < minimum_referrals:
        raise HTTPException(
            400,
            f"Ventes directes payées insuffisantes : {len(sales)} enregistrées, "
            f"minimum requis {minimum_referrals}.",
        )
    unit_amount = settings["unit_amount_xof"]
    amount = len(sales) * unit_amount
    transaction_ref = "SAL-" + period_key.replace("-", "") + "-" + hashlib.sha256(
        f"{user_id}:{period_key}".encode("utf-8")
    ).hexdigest()[:12].upper()
    period_doc = {
        "user_id": user_id, "period_key": period_key,
    }
    await db.promoter_salary_periods.update_one(
        period_doc,
        {"$setOnInsert": {
            **period_doc,
            "status": "pending",
            "created_at": now,
        }},
        upsert=True,
    )
    claim_token = str(uuid.uuid4())
    lease_end = now.replace(microsecond=0)
    from datetime import timedelta
    lease_end += timedelta(seconds=45)
    claim = await db.promoter_salary_periods.update_one(
        {
            **period_doc,
            "status": {"$ne": "paid"},
            "$or": [
                {"claim_expires_at": {"$exists": False}},
                {"claim_expires_at": {"$lte": now}},
            ],
        },
        {"$set": {
            "status": "processing",
            "claim_token": claim_token,
            "claim_expires_at": lease_end,
            "transaction_ref": transaction_ref,
        }},
    )
    if not claim.modified_count:
        existing = await db.promoter_salary_periods.find_one(period_doc, {"_id": 0})
        if (existing or {}).get("status") == "paid":
            return {
                "paid": True, "already_paid": True,
                "amount": int(existing.get("amount") or 0),
                "transaction_ref": existing.get("transaction_ref"),
            }
        raise HTTPException(409, "La vérification de cette période est déjà en cours.")

    wallet = await db.users.find_one(
        {"id": user_id}, {"_id": 0, "promoter_salary_paid_periods": 1},
    )
    already_credited = period_key in (wallet or {}).get("promoter_salary_paid_periods", [])
    if not already_credited:
        await db.promoter_salary_periods.update_one(
            {**period_doc, "claim_token": claim_token},
            {"$set": {
                "sales_count": len(sales),
                "amount": amount,
                "unit_amount_xof": unit_amount,
                "minimum_referrals": minimum_referrals,
            }},
        )
        await ensure_user_tracking(db, user_id)
        credited = await db.users.update_one(
            {"id": user_id, "promoter_salary_paid_periods": {"$ne": period_key}},
            {
                "$inc": {
                    "balance_profit": amount,
                    PROMOTER_SALARY_FIELD: amount,
                },
                "$addToSet": {"promoter_salary_paid_periods": period_key},
            },
        )
        if not credited.modified_count:
            wallet = await db.users.find_one(
                {"id": user_id}, {"_id": 0, "promoter_salary_paid_periods": 1},
            )
            if period_key not in (wallet or {}).get("promoter_salary_paid_periods", []):
                await db.promoter_salary_periods.update_one(
                    {**period_doc, "claim_token": claim_token},
                    {"$set": {"claim_expires_at": now}},
                )
                raise HTTPException(404, "Utilisateur introuvable.")
    else:
        existing = await db.promoter_salary_periods.find_one(period_doc, {"_id": 0})
        amount = int((existing or {}).get("amount") or amount)
        sales_count = int((existing or {}).get("sales_count") or len(sales))
        unit_amount = int((existing or {}).get("unit_amount_xof") or unit_amount)
        minimum_referrals = int(
            (existing or {}).get("minimum_referrals") or minimum_referrals
        )

    verified_at = _now()
    try:
        await db.promoter_salary_periods.update_one(
            {**period_doc, "claim_token": claim_token},
            {"$set": {
                "status": "paid",
                "sales_count": sales_count if already_credited else len(sales),
                "amount": amount,
                "unit_amount_xof": unit_amount,
                "minimum_referrals": minimum_referrals,
                "verified_at": verified_at,
                "credited_at": verified_at,
                "transaction_ref": transaction_ref,
                "claim_expires_at": verified_at,
            }, "$unset": {"claim_token": ""}},
        )
    except Exception:
        # The wallet marker and balance were updated atomically. Release the
        # lease so a retry can finish the paid-history write without crediting twice.
        await db.promoter_salary_periods.update_one(
            {**period_doc, "claim_token": claim_token},
            {"$set": {"claim_expires_at": _now()}},
        )
        log.exception("Salary wallet credited but period history needs recovery: %s %s", user_id, period_key)
        raise HTTPException(503, "Le crédit est effectué; l’historique sera finalisé à la prochaine tentative.")
    return {
        "paid": True,
        "already_paid": already_credited,
        "period_key": period_key,
        "sales_count": sales_count if already_credited else len(sales),
        "amount": amount,
        "transaction_ref": transaction_ref,
        "credited_at": verified_at,
    }


@router.get("")
async def get_overview(request: Request, user=Depends(get_current_user)):
    return await overview(request.app.state.db, user["id"])


@router.get("/history")
async def get_salary_history(
    request: Request,
    before: str | None = None,
    limit: int = 12,
    user=Depends(get_current_user),
):
    return await salary_history(
        request.app.state.db, user["id"], before=before, limit=limit,
    )


@router.get("/periods/{period_key}/sales")
async def get_period_sales(period_key: str, request: Request, user=Depends(get_current_user)):
    return await period_sales(request.app.state.db, user["id"], period_key)


@router.post("/periods/{period_key}/verify")
async def verify_salary_period(period_key: str, request: Request, user=Depends(get_current_user)):
    return await verify_period(request.app.state.db, user["id"], period_key)
