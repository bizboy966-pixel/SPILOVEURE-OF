"""Monthly promoter salary for direct, paid Level 1 activations."""
from __future__ import annotations

import hashlib
import logging
import re
import uuid
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Request
from pymongo.errors import DuplicateKeyError

from auth import get_current_user
from finance_tracking import PROMOTER_SALARY_FIELD, ensure_user_tracking

log = logging.getLogger("promoter_salary")

UNIT_AMOUNT_XOF = 150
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


def _closed_period(key: str, now: datetime) -> bool:
    return key < period_key_for(now)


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
            "unit_amount": UNIT_AMOUNT_XOF,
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

    active_members = {
        member["id"] async for member in db.users.find(
            {"id": {"$in": member_ids}, "max_level": {"$gte": 1}},
            {"_id": 0, "id": 1},
        )
    }
    payment_statuses: dict[str, str] = {}
    if payment_refs:
        async for payment in db.payments.find(
            {"$or": [
                {"reference": {"$in": payment_refs}},
                {"transaction_id": {"$in": payment_refs}},
                {"id": {"$in": payment_refs}},
            ]},
            {"_id": 0, "reference": 1, "transaction_id": 1, "id": 1, "status": 1},
        ):
            status = str(payment.get("status") or "").lower()
            for key in ("reference", "transaction_id", "id"):
                ref = payment.get(key)
                if ref:
                    payment_statuses[str(ref)] = status
    activation_statuses: dict[str, str] = {}
    if activation_refs:
        async for activation in db.activations.find(
            {"$or": [
                {"id": {"$in": activation_refs}},
                {"transaction_ref": {"$in": activation_refs}},
            ]},
            {"_id": 0, "id": 1, "transaction_ref": 1, "status": 1},
        ):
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


async def _require_enabled(db, user_id: str) -> dict:
    user = await db.users.find_one({"id": user_id}, {"_id": 0, "id": 1, "promoter_salary_enabled": 1})
    if not user:
        raise HTTPException(404, "Utilisateur introuvable.")
    if not user.get("promoter_salary_enabled"):
        raise HTTPException(403, "Le programme Salaire n’est pas activé pour ce compte.")
    return user


async def overview(db, user_id: str, now: datetime | None = None) -> dict:
    await _require_enabled(db, user_id)
    now = now or _now()
    current_key = period_key_for(now)
    raw_sales = await db.promoter_salary_sales.find(
        {"promoter_user_id": user_id}, {"_id": 0},
    ).sort("created_at", 1).to_list(None)
    valid_by_period: dict[str, list[dict]] = {}
    for sale in await _valid_sales_from(db, raw_sales):
        valid_by_period.setdefault(sale["period_key"], []).append(sale)
    period_keys = {row["period_key"] for row in raw_sales if row.get("period_key")}
    period_keys.add(current_key)
    settlements = await db.promoter_salary_periods.find(
        {"user_id": user_id}, {"_id": 0, "period_key": 1, "status": 1,
                               "amount": 1, "sales_count": 1, "verified_at": 1,
                               "credited_at": 1, "transaction_ref": 1},
    ).to_list(None)
    settlement_by_key = {item["period_key"]: item for item in settlements}
    periods = []
    for key in sorted(period_keys, reverse=True):
        sales = valid_by_period.get(key, [])
        settled = settlement_by_key.get(key) or {}
        closed = _closed_period(key, now)
        status = (
            "paid" if settled.get("status") == "paid"
            else "current" if key == current_key
            else "available" if closed
            else "current"
        )
        periods.append({
            "period_key": key,
            "label": _period_label(key),
            "sales_count": len(sales),
            "amount": len(sales) * UNIT_AMOUNT_XOF,
            "status": status,
            "can_verify": closed and len(sales) > 0 and status != "paid",
            "verified_at": settled.get("verified_at"),
            "credited_at": settled.get("credited_at"),
            "transaction_ref": settled.get("transaction_ref"),
        })
    current = next(item for item in periods if item["period_key"] == current_key)
    return {
        "enabled": True,
        "unit_amount": UNIT_AMOUNT_XOF,
        "current_period": current,
        "periods": periods,
    }


async def period_sales(db, user_id: str, period_key: str) -> dict:
    await _require_enabled(db, user_id)
    _parse_period_key(period_key)
    sales = await _valid_sales(db, user_id, period_key)
    return {
        "period_key": period_key,
        "label": _period_label(period_key),
        "sales_count": len(sales),
        "amount": len(sales) * UNIT_AMOUNT_XOF,
        "items": [{
            "date": sale.get("created_at"),
            "reference": sale.get("payment_reference")
                or sale.get("activation_reference")
                or sale.get("sale_reference"),
            "product": "Activation payée Niveau 1",
            "amount": UNIT_AMOUNT_XOF,
        } for sale in sales],
    }


async def salary_history(db, user_id: str) -> list[dict]:
    await _require_enabled(db, user_id)
    payments = await db.promoter_salary_periods.find(
        {"user_id": user_id, "status": "paid"}, {"_id": 0},
    ).sort("period_key", -1).to_list(None)
    return [{
        "period_key": item["period_key"],
        "label": _period_label(item["period_key"]),
        "sales_count": int(item.get("sales_count") or 0),
        "amount": int(item.get("amount") or 0),
        "verified_at": item.get("verified_at"),
        "credited_at": item.get("credited_at"),
        "transaction_ref": item.get("transaction_ref"),
        "status": "paid",
    } for item in payments]


async def verify_period(db, user_id: str, period_key: str) -> dict:
    await _require_enabled(db, user_id)
    _parse_period_key(period_key)
    now = _now()
    if not _closed_period(period_key, now):
        raise HTTPException(409, "La période mensuelle est encore en cours.")
    sales = await _valid_sales(db, user_id, period_key)
    if not sales:
        raise HTTPException(400, "Aucune vente admissible à vérifier pour cette période.")
    amount = len(sales) * UNIT_AMOUNT_XOF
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
            {"$set": {"sales_count": len(sales), "amount": amount}},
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

    verified_at = _now()
    try:
        await db.promoter_salary_periods.update_one(
            {**period_doc, "claim_token": claim_token},
            {"$set": {
                "status": "paid",
                "sales_count": sales_count if already_credited else len(sales),
                "amount": amount,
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
async def get_salary_history(request: Request, user=Depends(get_current_user)):
    return await salary_history(request.app.state.db, user["id"])


@router.get("/periods/{period_key}/sales")
async def get_period_sales(period_key: str, request: Request, user=Depends(get_current_user)):
    return await period_sales(request.app.state.db, user["id"], period_key)


@router.post("/periods/{period_key}/verify")
async def verify_salary_period(period_key: str, request: Request, user=Depends(get_current_user)):
    return await verify_period(request.app.state.db, user["id"], period_key)
