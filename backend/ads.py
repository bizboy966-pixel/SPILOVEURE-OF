"""Ads module — user-published video advertisements campaign.

Flow (2026-07-24):
    1. User creates draft ad (upload cover + video via /api/uploads/upload).
    2. User sets targeting (countries, age, gender) & picks a duration.
    3. Backend computes price from admin-configured pricing, sets ad status=`pending_payment`.
    4. Payment — reuses a supported gateway; on success,
       ad status flips to `pending_admin_review`.
    5. Admin approves → status=`published`, `expires_at = published_at + duration_days`.
    6. Public feed lists only ads with status=`published` and non-expired.
    7. Users can view / like / comment / share each ad.

Pricing is fully managed via `db.ads_pricing` (single doc). No hardcoded values.
"""
from __future__ import annotations

import asyncio
import errno
import os
import logging
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal, ROUND_DOWN
from pathlib import Path
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, File, HTTPException, Request, UploadFile
from pydantic import BaseModel, Field
from pymongo.errors import DuplicateKeyError

from auth import get_current_user, require_active_user, require_admin
from admin_two_factor import require_admin_operation, record_admin_operation_change
from object_storage import is_enabled as _obj_enabled, put_upload_stream as _obj_put_stream
from feature_flags import is_enabled as feature_enabled
from finance_tracking import credit_profit_balance
from levels import COUNTRIES
from upload_paths import STORAGE_FULL_MESSAGE, UPLOADS_DIR, write_upload_stream
from upload_sessions import (
    CHUNK_SIZE_BYTES,
    UploadCapacityError,
    begin_upload,
    complete_upload,
    verify_upload_owner,
    write_upload_chunk,
)


ALLOWED_IMAGE = {".jpg", ".jpeg", ".png", ".webp", ".gif"}
log = logging.getLogger("ads")
ALLOWED_VIDEO = {".mp4", ".mov", ".webm", ".m4v"}
ALLOWED_AUDIO = {".mp3", ".m4a", ".aac", ".ogg", ".wav"}
ALLOWED_UPLOAD = ALLOWED_IMAGE | ALLOWED_VIDEO | ALLOWED_AUDIO
UPLOADS_DIR.mkdir(parents=True, exist_ok=True)


public = APIRouter(prefix="/api", tags=["ads"])
admin = APIRouter(prefix="/api/admin", tags=["ads_admin"], dependencies=[Depends(require_admin)])


# ---------- Models ----------
class AdCreate(BaseModel):
    title: str = Field(default="", max_length=120)
    cover_image_url: str = Field(..., min_length=1)
    video_url: Optional[str] = None
    description: str = Field(..., min_length=1, max_length=2000)
    media_type: str = Field(default="video", pattern="^(video|poster)$")


class AdMediaUploadSessionIn(BaseModel):
    filename: str
    size: int = Field(gt=0)
    last_modified: int = Field(default=0, ge=0)
    fingerprint: str = Field(default="", max_length=64, pattern="^[a-f0-9]*$")
    kind: Literal["image", "video"]


class AdAudience(BaseModel):
    target_countries: List[str] = Field(..., min_length=1)
    target_age_min: int = Field(..., ge=13, le=99)
    target_age_max: int = Field(..., ge=13, le=99)
    target_gender: str = Field(..., pattern="^(male|female|both)$")


class AdDuration(BaseModel):
    duration_days: int = Field(..., ge=2, le=365)


class AdPricingUpdate(BaseModel):
    price_per_day: float = Field(..., ge=0)
    currency: str = Field(default="FCFA", max_length=8)
    available_durations: List[int] = Field(..., min_length=1)


class AdComment(BaseModel):
    text: str = Field(..., min_length=1, max_length=500)


class AdCommentReply(BaseModel):
    text: str = Field(..., min_length=1, max_length=500)
    reply_to_comment_id: str = Field(..., min_length=1, max_length=64)


class AdRejectReason(BaseModel):
    reason: str = Field(default="", max_length=500)


# ---------- Helpers ----------
def _serialize(doc: dict) -> dict:
    out = {k: v for k, v in doc.items() if k != "_id"}
    for k in ("created_at", "updated_at", "published_at", "expires_at",
              "admin_reviewed_at", "payment_confirmed_at"):
        v = out.get(k)
        if isinstance(v, datetime):
            out[k] = v.astimezone(timezone.utc).isoformat()
    for c in out.get("comments") or []:
        if isinstance(c.get("at"), datetime):
            c["at"] = c["at"].astimezone(timezone.utc).isoformat()
    return out


async def _get_pricing(db) -> dict:
    doc = await db.ads_pricing.find_one({"key": "singleton"}) or {}
    return {
        "price_per_day": float(doc.get("price_per_day") or 0),
        "currency": doc.get("currency") or "FCFA",
        "available_durations": doc.get("available_durations") or [],
        "configured": bool(doc.get("price_per_day")) and bool(doc.get("available_durations")),
    }


async def _get_ad(db, ad_id: str, user_id: Optional[str] = None) -> dict:
    q: dict = {"id": ad_id}
    if user_id:
        q["user_id"] = user_id
    ad = await db.ads.find_one(q)
    if not ad:
        raise HTTPException(404, "Publicité introuvable.")
    return ad


def _can_user_view_ad(ad: dict, user: dict) -> bool:
    if user.get("role") == "admin" or ad.get("user_id") == user.get("id"):
        return True
    target_countries = {str(code).strip().upper() for code in (ad.get("target_countries") or [])}
    if not target_countries:
        return True
    user_country = str(user.get("country") or "").strip().upper()
    return bool(user_country and user_country in target_countries)


def _require_ad_audience(ad: dict, user: dict) -> None:
    if not _can_user_view_ad(ad, user):
        raise HTTPException(404, "Publicité introuvable.")


# ---------- USER endpoints ----------
@public.post("/user/uploads")
async def user_upload_file(
    request: Request,
    file: UploadFile = File(...),
    user=Depends(get_current_user),
):
    """User-facing upload endpoint restricted to images and videos.
    Persists into Emergent Object Storage (with local fallback for preview).
    Returns `{"url": "/api/uploads/<name>", "filename", "size", "content_type"}`.
    """
    raw_name = file.filename or "upload"
    ext = os.path.splitext(raw_name.lower())[1]
    if ext not in ALLOWED_UPLOAD:
        raise HTTPException(415, f"Format non autorisé. Autorisés : {sorted(ALLOWED_UPLOAD)}")

    out_name = f"{uuid.uuid4().hex}{ext}"
    content_type = file.content_type or "application/octet-stream"
    # Stream to durable storage; file size is limited only by real free space.
    local_storage_ok = False
    local_storage_error = None
    object_storage_error = None
    total = int(file.size or 0)
    try:
        await file.seek(0)
        if total <= 0:
            file.file.seek(0, os.SEEK_END)
            total = file.file.tell()
        await file.seek(0)
        _, total = await asyncio.to_thread(
            write_upload_stream, out_name, file.file, UPLOADS_DIR, expected_size=total,
        )
        local_storage_ok = True
    except Exception as error:
        local_storage_error = error
        log.warning("configured upload storage write failed for %s: %s", out_name, error)
    object_storage_ok = False
    if _obj_enabled():
        try:
            await file.seek(0)
            await asyncio.to_thread(_obj_put_stream, out_name, file.file, content_type)
            object_storage_ok = True
        except Exception as error:
            object_storage_error = error
            log.warning("ad media object-storage mirror failed for %s: %s", out_name, error)
    if not local_storage_ok and not object_storage_ok:
        response = getattr(object_storage_error, "response", None)
        remote_full = response is not None and response.status_code in {413, 507}
        local_full = isinstance(local_storage_error, OSError) and local_storage_error.errno in {
            errno.ENOSPC, getattr(errno, "EDQUOT", -1),
        }
        if local_full or remote_full:
            raise HTTPException(507, STORAGE_FULL_MESSAGE) from None
        raise HTTPException(
            503,
            "Le fichier n’a pas pu être enregistré dans un stockage durable. Réessayez plus tard.",
        )
    return {
        "url": f"/api/uploads/{out_name}",
        "filename": out_name,
        "size": total,
        "content_type": content_type,
    }


def _ad_upload_owner_id(user: dict) -> str:
    owner_id = str(user.get("id") or user.get("_id") or "")
    if not owner_id:
        raise HTTPException(401, "Session utilisateur invalide.")
    return owner_id


@public.post("/user/uploads/sessions")
async def begin_ad_media_upload(
    data: AdMediaUploadSessionIn,
    user=Depends(get_current_user),
):
    extension = Path(data.filename).suffix.lower()
    allowed = ALLOWED_IMAGE if data.kind == "image" else ALLOWED_VIDEO
    if extension not in allowed:
        raise HTTPException(415, f"Format non autorisé pour {data.kind}.")

    try:
        return await asyncio.to_thread(
            begin_upload,
            root=UPLOADS_DIR,
            owner_id=_ad_upload_owner_id(user),
            filename=data.filename,
            size=data.size,
            last_modified=data.last_modified,
            fingerprint=data.fingerprint,
            kind=data.kind,
            protected_video=False,
        )
    except UploadCapacityError as error:
        raise HTTPException(507, str(error)) from None
    except ValueError as error:
        raise HTTPException(400, str(error)) from None
    except OSError as error:
        log.exception("could not create ad media upload session")
        if error.errno in {errno.ENOSPC, getattr(errno, "EDQUOT", -1)}:
            raise HTTPException(507, STORAGE_FULL_MESSAGE) from None
        raise HTTPException(503, "Impossible de préparer le stockage du fichier.") from None


@public.put("/user/uploads/sessions/{session_id}/chunks/{index}")
async def upload_ad_media_chunk(
    session_id: str,
    index: int,
    request: Request,
    user=Depends(get_current_user),
):
    declared_size = request.headers.get("content-length")
    if declared_size:
        try:
            if int(declared_size) > CHUNK_SIZE_BYTES:
                raise HTTPException(413, "Bloc d’envoi trop volumineux.")
        except ValueError:
            raise HTTPException(400, "Taille de bloc invalide.") from None

    owner_id = _ad_upload_owner_id(user)
    try:
        await asyncio.to_thread(
            verify_upload_owner,
            root=UPLOADS_DIR,
            session_id=session_id,
            owner_id=owner_id,
        )
    except FileNotFoundError:
        raise HTTPException(404, "Session d’envoi introuvable ou expirée.") from None
    except PermissionError:
        raise HTTPException(403, "Cette session d’envoi ne vous appartient pas.") from None

    chunk_data = bytearray()
    async for body_part in request.stream():
        if len(chunk_data) + len(body_part) > CHUNK_SIZE_BYTES:
            raise HTTPException(413, "Bloc d’envoi trop volumineux.")
        chunk_data.extend(body_part)
    try:
        return await asyncio.to_thread(
            write_upload_chunk,
            root=UPLOADS_DIR,
            session_id=session_id,
            owner_id=owner_id,
            index=index,
            data=bytes(chunk_data),
        )
    except FileNotFoundError:
        raise HTTPException(404, "Session d’envoi introuvable ou expirée.") from None
    except PermissionError:
        raise HTTPException(403, "Cette session d’envoi ne vous appartient pas.") from None
    except ValueError as error:
        raise HTTPException(400, str(error)) from None
    except OSError as error:
        log.exception("could not write ad media upload chunk")
        if error.errno in {errno.ENOSPC, getattr(errno, "EDQUOT", -1)}:
            raise HTTPException(507, STORAGE_FULL_MESSAGE) from None
        raise HTTPException(503, "Échec de l’écriture du bloc sur le serveur.") from None


@public.post("/user/uploads/sessions/{session_id}/complete")
async def complete_ad_media_upload(
    session_id: str,
    user=Depends(get_current_user),
):
    try:
        result = await asyncio.to_thread(
            complete_upload,
            root=UPLOADS_DIR,
            session_id=session_id,
            owner_id=_ad_upload_owner_id(user),
            require_video_signature=True,
        )
    except FileNotFoundError:
        raise HTTPException(404, "Session d’envoi introuvable ou expirée.") from None
    except PermissionError:
        raise HTTPException(403, "Cette session d’envoi ne vous appartient pas.") from None
    except ValueError as error:
        status = 415 if "vidéo" in str(error).lower() else 400
        raise HTTPException(status, str(error)) from None
    except OSError as error:
        log.exception("could not finalize ad media upload")
        if error.errno in {errno.ENOSPC, getattr(errno, "EDQUOT", -1)}:
            raise HTTPException(507, STORAGE_FULL_MESSAGE) from None
        raise HTTPException(503, "Le fichier n’a pas pu être finalisé sur le serveur.") from None
    return {
        "url": result["url"],
        "filename": result["stored_as"],
        "size": result["size"],
        "content_type": result["content_type"],
    }


@public.get("/ads/pricing")
async def ads_pricing_public(request: Request, user=Depends(get_current_user)):
    """Return the current pricing so the wizard can show costs."""
    return await _get_pricing(request.app.state.db)


@public.post("/ads")
async def create_draft(data: AdCreate, request: Request, user=Depends(get_current_user)):
    """Step 1 → save the draft with cover + video + description. Status=draft."""
    db = request.app.state.db
    if not await feature_enabled(db, "ads"):
        raise HTTPException(503, "Fonctionnalité 'Publicité' momentanément désactivée par l'administrateur.")
    sub_key = "ads_create_video" if data.media_type == "video" else "ads_create_poster"
    if not await feature_enabled(db, sub_key):
        label = "vidéo publicitaire" if data.media_type == "video" else "affiche publicitaire"
        raise HTTPException(503, f"Ajout d'une {label} momentanément désactivé par l'administrateur.")
    now = datetime.now(timezone.utc)
    doc = {
        "id": str(uuid.uuid4()),
        "user_id": user["id"],
        "username": user.get("username"),
        "title": data.title.strip()[:120] or data.description.strip()[:120],
        "cover_image_url": data.cover_image_url,
        "video_url": data.video_url,
        "description": data.description,
        "media_type": data.media_type,
        # Targeting fields — filled at step 2.
        "target_countries": [],
        "target_age_min": None,
        "target_age_max": None,
        "target_gender": None,
        # Duration & pricing — filled at step 3.
        "duration_days": None,
        "price_amount": 0.0,
        "currency": "FCFA",
        "status": "draft",
        # Interactions (published state).
        "views_count": 0,
        "shares_count": 0,
        "likes": [],
        "comments": [],
        "created_at": now,
        "updated_at": now,
    }
    await db.ads.insert_one(doc)
    return _serialize(doc)


@public.put("/ads/{ad_id}/audience")
async def set_audience(ad_id: str, data: AdAudience, request: Request, user=Depends(get_current_user)):
    """Step 2 → attach targeting."""
    if data.target_age_max < data.target_age_min:
        raise HTTPException(400, "L'âge maximum doit être supérieur au minimum.")
    allowed_countries = {str(country.get("code") or "").upper() for country in COUNTRIES}
    target_countries = list(dict.fromkeys(str(code).strip().upper() for code in data.target_countries))
    if any(code not in allowed_countries for code in target_countries):
        raise HTTPException(400, "Un ou plusieurs pays sélectionnés ne sont pas disponibles.")
    db = request.app.state.db
    ad = await _get_ad(db, ad_id, user["id"])
    if ad["status"] not in ("draft",):
        raise HTTPException(400, "Cette publicité n'est plus modifiable.")
    await db.ads.update_one(
        {"id": ad_id},
        {"$set": {
            "target_countries": target_countries,
            "target_age_min": data.target_age_min,
            "target_age_max": data.target_age_max,
            "target_gender": data.target_gender,
            "updated_at": datetime.now(timezone.utc),
        }},
    )
    return _serialize(await db.ads.find_one({"id": ad_id}))


@public.put("/ads/{ad_id}/duration")
async def set_duration(ad_id: str, data: AdDuration, request: Request, user=Depends(get_current_user)):
    """Step 3 → accept any whole-day duration in range and compute price per day."""
    db = request.app.state.db
    ad = await _get_ad(db, ad_id, user["id"])
    if ad["status"] not in ("draft",):
        raise HTTPException(400, "Cette publicité n'est plus modifiable.")

    pricing = await _get_pricing(db)
    if not pricing["configured"]:
        raise HTTPException(503, "La tarification des publicités n'est pas encore configurée par l'administrateur.")
    price = float(pricing["price_per_day"]) * int(data.duration_days)
    await db.ads.update_one(
        {"id": ad_id},
        {"$set": {
            "duration_days": data.duration_days,
            "price_amount": price,
            "currency": pricing["currency"],
            "updated_at": datetime.now(timezone.utc),
        }},
    )
    return _serialize(await db.ads.find_one({"id": ad_id}))


@public.post("/ads/{ad_id}/publish")
async def publish_ad(ad_id: str, request: Request, user=Depends(get_current_user)):
    """Step 4 → move ad to `pending_payment` and return the amount to be paid.
    The actual payment happens through a supported automatic payment flow —
    the frontend redirects to the payment page carrying `ad_id` in metadata.
    """
    db = request.app.state.db
    ad = await _get_ad(db, ad_id, user["id"])
    if ad["status"] != "draft":
        raise HTTPException(400, "Publicité déjà soumise.")
    missing = []
    if not ad.get("cover_image_url"): missing.append("cover_image_url")
    if ad.get("media_type", "video") == "video" and not ad.get("video_url"):
        missing.append("video_url")
    if not ad.get("target_countries"): missing.append("target_countries")
    if not ad.get("duration_days"): missing.append("duration_days")
    if missing:
        raise HTTPException(400, f"Champs manquants : {', '.join(missing)}.")

    await db.ads.update_one(
        {"id": ad_id},
        {"$set": {"status": "pending_payment", "updated_at": datetime.now(timezone.utc)}},
    )
    return _serialize(await db.ads.find_one({"id": ad_id}))



class AdPayIn(BaseModel):
    method: Optional[str] = None      # "mobile_money" | "crypto" | None (auto)
    country_code: Optional[str] = None
    operator: Optional[str] = None
    phone: Optional[str] = None


@public.post("/ads/{ad_id}/pay")
async def pay_ad(ad_id: str, data: AdPayIn, request: Request, user=Depends(get_current_user)):
    """Initiate payment for an ad — supports Crypto (USDT.BEP20) via
    IziChangePay OR Mobile Money via Ashtech Pay.
    """
    from payment_purchases import PurchasePaymentIn, start_purchase
    return await start_purchase(
        request, user,
        PurchasePaymentIn(
            kind="ads", target_id=ad_id, method=data.method or "crypto",
            country_code=data.country_code, operator=data.operator, phone=data.phone,
            provider=getattr(data, "provider", None),
            otp=getattr(data, "otp", None),
            ussd_authorized=bool(getattr(data, "ussd_authorized", False)),
        ),
    )
    db = request.app.state.db
    ad = await _get_ad(db, ad_id, user["id"])
    if ad["status"] not in ("pending_payment", "draft"):
        raise HTTPException(400, "Cette publicité n'est pas en attente de paiement.")
    amount_xof = float(ad.get("price_amount") or 0)
    if amount_xof <= 0:
        raise HTTPException(400, "Montant à payer invalide (recalculez la durée).")

    method = (data.method or "crypto").lower()

    # ── Mobile Money via Ashtech Pay ──────────────────────────────────
    if method == "mobile_money":
        if not data.country_code or not data.operator or not data.phone:
            raise HTTPException(400, "country_code, operator et phone sont requis.")
        from ashtec_activation import create_ashtec_payment
        result = await create_ashtec_payment(
            db=db, user=user, kind="ads", amount=amount_xof,
            country_code=data.country_code, operator=data.operator, phone=data.phone,
            extra_row={"ad_id": ad_id},
        )
        await db.ads.update_one(
            {"id": ad_id},
            {"$set": {"status": "pending_payment",
                      "payment_reference": result["reference"],
                      "payment_method": "mobile_money",
                      # v27g — persist the phone number that initiated the
                      # Mobile Money payment so admins can cross-check with
                      # the operator dashboard before approving.
                      "payer_phone": (data.phone or "").strip(),
                      "payer_country": (data.country_code or "").strip().upper() or None,
                      "payer_operator": (data.operator or "").strip() or None,
                      "updated_at": datetime.now(timezone.utc)}},
        )
        return {"method": "mobile_money", **result}

    # ── Crypto via IziChangePay ───────────────────────────────────────
    from feature_flags import is_enabled as _flag_on
    izi_ok = await _flag_on(db, "crypto_auto")
    if method != "crypto":
        raise HTTPException(400, "Méthode non supportée.")
    if not izi_ok:
        raise HTTPException(503, "Le paiement Crypto est momentanément désactivé.")

    reference = f"ADS-{ad_id[:8]}-{uuid.uuid4().hex[:8]}"
    await db.ads.update_one(
        {"id": ad_id},
        {"$set": {"status": "pending_payment", "payment_reference": reference,
                  "payment_method": method, "updated_at": datetime.now(timezone.utc)}},
    )

    # Crypto path — mirror the activation-crypto-auto flow but for ads.
    import izichange
    amount_usdt = round(amount_xof / izichange.USDT_XOF_RATE, 6)
    resp = await izichange._api_post("/v1/payment-intents", {
        "requestedCurrencyType": "crypto",
        "currencyRequested": izichange.ASSET_CODE,
        "amountRequested": f"{amount_usdt:g}",
        "acceptedCoins": [izichange.ASSET_CODE],
        "merchantReference": reference,
        "customerEmail": user.get("email"),
        "metadata": {"kind": "ads", "ad_id": ad_id, "user_id": user["id"]},
    }, idempotency_key=reference)
    if resp.status_code >= 400:
        raise HTTPException(400, "La passerelle Crypto a refusé la demande.")
    intent = resp.json()
    intent_id = intent.get("id")
    if not intent_id:
        raise HTTPException(400, "Réponse invalide de la passerelle Crypto.")
    sr = await izichange._public_post(
        f"/v1/public/payment-intents/{intent_id}/select-crypto",
        {"assetCode": izichange.ASSET_CODE,
         "customer": {"firstName": (user.get("first_name") or user.get("username") or "SPILOVEURE")[:32],
                      "lastName": (user.get("last_name") or "USER")[:32],
                      "email": user.get("email") or "user@spiloveure.com"}})
    if sr.status_code >= 400:
        raise HTTPException(400, "La passerelle Crypto n'a pas généré l'adresse.")
    sel = sr.json()
    deposit_address = sel.get("depositAddress")
    if not deposit_address:
        raise HTTPException(400, "Adresse Crypto indisponible.")
    await db.payments.insert_one({
        "reference": reference, "provider": "izichange",
        "provider_intent_id": intent_id,
        "user_id": user["id"], "kind": "ads",
        "ad_id": ad_id, "amount": amount_xof,
        "currency": ad.get("currency") or "XOF",
        "usdt_amount": amount_usdt,
        "usdt_rate": izichange.USDT_XOF_RATE,
        "deposit_address": deposit_address,
        "amount_to_send": sel.get("amountToSend") or amount_usdt,
        "network": "BEP20",
        "status": "pending", "activation_done": False,
        "created_at": datetime.now(timezone.utc),
        "updated_at": datetime.now(timezone.utc),
    })
    return {"method": "crypto", "reference": reference,
            "deposit_address": deposit_address,
            "amount_to_send": sel.get("amountToSend") or amount_usdt,
            "coin": "USDT", "network": "BEP20",
            "xof_amount": amount_xof, "usdt_amount": amount_usdt,
            "usdt_rate": izichange.USDT_XOF_RATE}




@public.post("/ads/{ad_id}/confirm-payment")
async def confirm_payment_manual(ad_id: str, request: Request, user=Depends(require_active_user)):
    """Simulated payment confirmation — flips ad to `pending_admin_review`.

    In production, this should be called by the payment gateway webhook after
    the amount has been credited. For now, it accepts a manual mark from the
    frontend after the checkout redirect returns "success". Idempotent.
    """
    db = request.app.state.db
    ad = await _get_ad(db, ad_id, user["id"])
    if ad["status"] not in ("pending_payment", "pending_admin_review"):
        raise HTTPException(400, "Statut inattendu pour confirmation de paiement.")
    if ad["status"] == "pending_payment":
        await db.ads.update_one(
            {"id": ad_id, "status": "pending_payment"},
            {"$set": {
                "status": "pending_admin_review",
                "payment_confirmed_at": datetime.now(timezone.utc),
                "updated_at": datetime.now(timezone.utc),
            }},
        )
        try:
            from telegram_moderation import schedule_submission
            schedule_submission(db, "ads", ad_id)
        except Exception as exc:
            log.warning("Telegram ad moderation notification failed (%s)", type(exc).__name__)
    return _serialize(await db.ads.find_one({"id": ad_id}))


@public.get("/ads/mine")
async def my_ads(request: Request, user=Depends(get_current_user)):
    db = request.app.state.db
    items = []
    async for a in db.ads.find({"user_id": user["id"]}).sort("created_at", -1):
        items.append(_serialize(a))
    return {"items": items}


# ---------- "Nouveauté" badge for the bottom-nav Publicité icon ----------
# NOTE: these static routes MUST be registered before `@public.get("/ads/{ad_id}")`
# otherwise FastAPI matches "unread-count" and "mark-seen" as ad_id path params.
@public.get("/ads/unread-count")
async def ads_unread_count(request: Request, user=Depends(get_current_user)):
    """Return the number of published ads the user hasn't seen yet.

    An ad is "new" for a user when its `published_at` is strictly greater
    than `users.last_ads_seen_at`. Ads owned by the caller are excluded so
    the creator doesn't see a badge for their own publication.
    """
    db = request.app.state.db
    if not await feature_enabled(db, "ads"):
        return {"unread": 0}
    u = await db.users.find_one({"id": user["id"]}, {"last_ads_seen_at": 1}) or {}
    seen = u.get("last_ads_seen_at")
    now = datetime.now(timezone.utc)
    q: dict = {
        "status": "published",
        "user_id": {"$ne": user["id"]},
        "$or": [{"expires_at": None}, {"expires_at": {"$gt": now}}],
    }
    if seen:
        q["published_at"] = {"$gt": seen}
    if user.get("role") != "admin":
        country_code = str(user.get("country") or "").strip().upper()
        q["target_countries"] = country_code if country_code else {"$in": []}
    unread = await db.ads.count_documents(q)
    return {"unread": int(unread)}


@public.post("/ads/mark-seen")
async def ads_mark_seen(request: Request, user=Depends(get_current_user)):
    """Reset the unread-ads badge for this user (called when they open /ads)."""
    db = request.app.state.db
    now = datetime.now(timezone.utc)
    await db.users.update_one(
        {"id": user["id"]},
        {"$set": {"last_ads_seen_at": now}},
    )
    return {"ok": True, "at": now.isoformat()}


@public.get("/ads/{ad_id}")
async def get_ad_by_id(ad_id: str, request: Request, user=Depends(get_current_user)):
    """Fetch a single ad. Owners can see any of their ads; others only
    published & non-expired ones. Used by the payment page to poll status."""
    db = request.app.state.db
    a = await db.ads.find_one({"id": ad_id})
    if not a:
        raise HTTPException(404, "Publicité introuvable.")
    if a.get("user_id") != user["id"]:
        # Non-owner: only expose the ad if it's live.
        now = datetime.now(timezone.utc)
        if a.get("status") != "published" or (a.get("expires_at") and a["expires_at"] < now):
            raise HTTPException(404, "Publicité introuvable.")
        _require_ad_audience(a, user)
    return _serialize(a)




@public.get("/ads")
async def public_feed(request: Request, user=Depends(get_current_user)):
    """Public ad feed — only approved + not expired. Returns empty if the ads
    module has been globally disabled by the admin (feature flag)."""
    db = request.app.state.db
    if not await feature_enabled(db, "ads"):
        return {"items": []}
    now = datetime.now(timezone.utc)
    items = []
    async for a in db.ads.find({
        "status": "published",
        "$or": [{"expires_at": None}, {"expires_at": {"$gt": now}}],
    }).sort("published_at", -1):
        if _can_user_view_ad(a, user):
            items.append(_serialize(a))
    return {"items": items}


@public.post("/ads/{ad_id}/view")
async def register_view(ad_id: str, request: Request, user=Depends(get_current_user)):
    """Increment view counter — idempotent per user via unique `viewers`
    array. Views are NO LONGER rewarded (2026-08 refonte: only Like +
    Comment are rewarded)."""
    db = request.app.state.db
    ad = await db.ads.find_one({"id": ad_id, "status": "published"})
    if not ad:
        raise HTTPException(404, "Publicité introuvable ou non publiée.")
    _require_ad_audience(ad, user)
    r = await db.ads.update_one(
        {"id": ad_id, "status": "published", "viewers": {"$ne": user["id"]}},
        {"$addToSet": {"viewers": user["id"]}, "$inc": {"views_count": 1}},
    )
    return {"ok": True, "counted": r.modified_count > 0, "reward": None}


@public.post("/ads/{ad_id}/like")
async def toggle_like(ad_id: str, request: Request, user=Depends(get_current_user)):
    db = request.app.state.db
    ad = await db.ads.find_one({"id": ad_id, "status": "published"})
    if not ad:
        raise HTTPException(404, "Publicité introuvable ou non publiée.")
    _require_ad_audience(ad, user)
    if user["id"] in (ad.get("likes") or []):
        # Unlike — do NOT reverse the reward (idempotency table already
        # blocks a second credit, so removing the like doesn't re-open it).
        await db.ads.update_one({"id": ad_id}, {"$pull": {"likes": user["id"]}})
        return {"liked": False, "likes_count": len((ad.get("likes") or [])) - 1, "reward": None}
    await db.ads.update_one({"id": ad_id}, {"$addToSet": {"likes": user["id"]}})
    reward = None if _is_unactivated_user(user) else await _credit_reactor(
        db, ad, user["id"], user.get("username"), "like",
    )
    return {"liked": True, "likes_count": len((ad.get("likes") or [])) + 1, "reward": reward}


def _is_spam_comment(text: str, existing_comments: list) -> tuple[bool, str]:
    """Cheap anti-spam heuristic for ad comments.

    Returns (is_spam, reason). Kept intentionally rule-based (no LLM call)
    so it's fast, deterministic, and doesn't burn Emergent LLM Key quota
    for every single comment. Rules:
      1. Length ≥ 8 non-whitespace chars.
      2. At least one letter (block "1234", "!!!!!", pure emoji spam).
      3. Not just the same word repeated (block "ok ok ok ok ok").
      4. Not a near-duplicate of a comment already on this ad (case-
         insensitive substring or Jaccard-similar tokens ≥ 80 %).
    """
    t = (text or "").strip()
    stripped = "".join(t.split())
    if len(stripped) < 8:
        return True, "Commentaire trop court (minimum 8 caractères)."
    if not any(c.isalpha() for c in stripped):
        return True, "Commentaire non pertinent (aucune lettre détectée)."

    words = [w for w in t.lower().split() if w]
    if words and len(set(words)) == 1:
        return True, "Commentaire répétitif détecté."

    norm = " ".join(words)
    tokens = set(words)
    for c in existing_comments or []:
        prev = (c.get("text") or "").lower().strip()
        if not prev:
            continue
        if norm and norm == prev:
            return True, "Commentaire déjà posté sur cette publicité."
        prev_tokens = set(prev.split())
        if tokens and prev_tokens:
            union = tokens | prev_tokens
            if union and len(tokens & prev_tokens) / len(union) >= 0.8:
                return True, "Commentaire trop similaire à un commentaire existant."
    return False, ""


def _is_unactivated_user(user: dict) -> bool:
    if user.get("role") == "admin":
        return False
    try:
        level = int(user.get("max_level") or 0)
    except (TypeError, ValueError):
        level = 0
    return user.get("status") == "pending" and level == 0


@public.post("/ads/{ad_id}/comment")
async def add_comment(ad_id: str, data: AdComment, request: Request, user=Depends(get_current_user)):
    db = request.app.state.db
    ad = await db.ads.find_one({"id": ad_id, "status": "published"})
    if not ad:
        raise HTTPException(404, "Publicité introuvable ou non publiée.")
    _require_ad_audience(ad, user)
    is_spam, reason = _is_spam_comment(
        data.text,
        [c for c in (ad.get("comments") or []) if not c.get("is_reply")],
    )
    if is_spam:
        raise HTTPException(400, f"Commentaire refusé : {reason}")
    comment = {
        "id": str(uuid.uuid4()),
        "user_id": user["id"],
        "username": user.get("username"),
        "text": data.text,
        "at": datetime.now(timezone.utc),
    }
    await db.ads.update_one({"id": ad_id}, {"$push": {"comments": comment}})
    reward = None if _is_unactivated_user(user) else await _credit_reactor(
        db, ad, user["id"], user.get("username"), "comment",
    )

    # 🔔 Push notification to the ad creator (skip self-comments).
    if ad.get("user_id") and ad["user_id"] != user["id"]:
        try:
            from push_helper import push_to_user
            snippet = (data.text[:80] + "…") if len(data.text) > 80 else data.text
            author = user.get("username") or "quelqu'un"
            await push_to_user(
                db, ad["user_id"],
                title="💬 Nouveau commentaire sur votre publicité",
                body=f"@{author} : {snippet}",
                link=f"/(app)/ads?ad_id={ad_id}",
                data={"kind": "ad_comment", "ad_id": ad_id, "comment_id": comment["id"]},
                tag=f"ad-{ad_id}",
            )
        except Exception:
            pass

    comment["at"] = comment["at"].isoformat()
    return {"comment": comment, "reward": reward}


@public.post("/ads/{ad_id}/comment/reply")
async def add_comment_reply(ad_id: str, data: AdCommentReply, request: Request,
                            user=Depends(get_current_user)):
    """Only the ad creator can reply. FREE (no anti-spam heuristic, no reward)
    per spec 2026-08. The reply quotes the parent comment WhatsApp-style so
    the UI can render it inline without extra fetches."""
    db = request.app.state.db
    ad = await db.ads.find_one({"id": ad_id, "status": "published"})
    if not ad:
        raise HTTPException(404, "Publicité introuvable ou non publiée.")
    _require_ad_audience(ad, user)
    if ad.get("user_id") != user["id"]:
        raise HTTPException(403, "Seul le créateur de la publicité peut répondre.")

    # Locate the parent comment inside the embedded array.
    parent = None
    for c in ad.get("comments") or []:
        if c.get("id") == data.reply_to_comment_id:
            parent = c
            break
    if not parent:
        raise HTTPException(404, "Commentaire parent introuvable.")

    reply_id = str(uuid.uuid4())
    now = datetime.now(timezone.utc)
    reply = {
        "id": reply_id,
        "user_id": user["id"],
        "username": user.get("username"),
        "text": data.text,
        "is_reply": True,
        "reply_to_comment_id": data.reply_to_comment_id,
        "reply_to_username": parent.get("username"),
        "reply_to_text": (parent.get("text") or "")[:200],
        "at": now,
    }
    await db.ads.update_one({"id": ad_id}, {"$push": {"comments": reply}})

    # 🔔 Push notification to the original commenter (skip self-replies).
    if parent.get("user_id") and parent["user_id"] != user["id"]:
        try:
            from push_helper import push_to_user
            snippet = (data.text[:80] + "…") if len(data.text) > 80 else data.text
            await push_to_user(
                db, parent["user_id"],
                title="💬 Le créateur a répondu à votre commentaire",
                body=f"@{user.get('username') or 'admin'} : {snippet}",
                link=f"/(app)/ads?ad_id={ad_id}#comment-{data.reply_to_comment_id}",
                data={"kind": "ad_comment_reply", "ad_id": ad_id,
                      "comment_id": data.reply_to_comment_id, "reply_id": reply_id},
                tag=f"ad-{ad_id}-reply",
            )
        except Exception:
            pass

    reply["at"] = now.isoformat()
    return {"reply": reply}


@admin.delete("/ads/{ad_id}/comments/{comment_id}")
async def admin_delete_comment(ad_id: str, comment_id: str, request: Request,
                               user=Depends(get_current_user)):
    """Admin moderation — hard-delete a single comment OR reply.
    Works for both root comments and creator replies (both live in the same
    embedded `comments` array). Returns {deleted: true|false}."""
    db = request.app.state.db
    r = await db.ads.update_one(
        {"id": ad_id},
        {"$pull": {"comments": {"id": comment_id}}},
    )
    if r.modified_count == 0:
        raise HTTPException(404, "Commentaire introuvable.")
    return {"ok": True, "deleted": True, "comment_id": comment_id}


@public.post("/ads/{ad_id}/share")
async def share_ad(ad_id: str, request: Request, user=Depends(get_current_user)):
    """Increment share counter. Shares are NO LONGER rewarded (2026-08
    refonte: only Like + Comment are rewarded)."""
    db = request.app.state.db
    ad = await db.ads.find_one({"id": ad_id, "status": "published"})
    if not ad:
        raise HTTPException(404, "Publicité introuvable ou non publiée.")
    _require_ad_audience(ad, user)
    r = await db.ads.update_one(
        {"id": ad_id, "status": "published"},
        {"$inc": {"shares_count": 1}},
    )
    if r.matched_count == 0:
        raise HTTPException(404, "Publicité introuvable ou non publiée.")
    return {"ok": True, "reward": None}


# ---------- ADMIN endpoints ----------
@admin.get("/ads/pricing")
async def admin_get_pricing(request: Request):
    return await _get_pricing(request.app.state.db)


@admin.put("/ads/pricing", dependencies=[Depends(require_admin_operation)])
async def admin_set_pricing(
    data: AdPricingUpdate, request: Request, actor=Depends(require_admin),
):
    db = request.app.state.db
    previous = await _get_pricing(db)
    await db.ads_pricing.update_one(
        {"key": "singleton"},
        {"$set": {
            "key": "singleton",
            "price_per_day": data.price_per_day,
            "currency": data.currency,
            "available_durations": sorted(set(int(d) for d in data.available_durations)),
            "updated_at": datetime.now(timezone.utc),
        }},
        upsert=True,
    )
    updated = await _get_pricing(db)
    await record_admin_operation_change(
        request, actor, "ad_pricing_updated", "ads_pricing",
        before=previous,
        after={key: updated.get(key) for key in ("price_per_day", "currency", "available_durations")},
    )
    return updated


# ─── Reactor pool config (refonte 2026-08) ─────────────────────────────
#
# Current model — only LIKE and COMMENT qualify. At approval, the configured
# share of the campaign price is split evenly across the snapshot of active
# users, excluding the creator. Each eligible member can claim once per ad.
# Fixed rewards/caps remain for campaigns approved before this model.
class AdReactorConfig(BaseModel):
    # New campaigns use the global budget percentage.
    distribution_percentage: Optional[float] = Field(default=None, ge=0, le=100)
    platform_percentage: Optional[float] = Field(default=None, ge=0, le=100)
    # Retained for legacy campaigns and older admin clients.
    like_reward: Optional[float] = Field(default=None, ge=0)
    comment_reward: Optional[float] = Field(default=None, ge=0)
    max_likes: Optional[int] = Field(default=None, ge=1)
    max_comments: Optional[int] = Field(default=None, ge=1)
    # Legacy fields (kept so older admin panels & tests keep working)
    share_percentage: Optional[float] = Field(default=None, ge=0, le=100)
    min_reward: Optional[float] = Field(default=None, ge=0)
    max_reward: Optional[float] = Field(default=None, ge=0)


async def _get_reactor_config(db) -> dict:
    doc = await db.ads_reactor_config.find_one({"key": "singleton"}) or {}
    # Prefer new field names, fall back to legacy ones for continuity.
    dist = float(doc.get("distribution_percentage",
                          doc.get("share_percentage", 70.0)))
    return {
        # New canonical fields
        "distribution_percentage": dist,
        "platform_percentage": round(100.0 - dist, 2),
        "like_reward": float(doc.get("like_reward", 25.0)),
        "comment_reward": float(doc.get("comment_reward", 50.0)),
        "max_likes": int(doc.get("max_likes", 100)),
        "max_comments": int(doc.get("max_comments", 50)),
        # Legacy fields (kept for any old client still reading them)
        "share_percentage": dist,
        "min_reward": float(doc.get("min_reward", 25.0)),
        "max_reward": float(doc.get("max_reward", 500.0)),
        "currency": "FCFA",
    }


# Rewarded action set is now strictly {like, comment}.
REWARDED_ACTIONS: set[str] = {"like", "comment"}
EQUAL_ACTIVE_SHARE_MODEL = "equal_active_share"


async def initialize_reactor_reward_indexes(db) -> None:
    """Prevent a like/comment race from paying the same member twice per ad."""
    await db.ads_reactor_rewards.create_index(
        [("ad_id", 1), ("user_id", 1)],
        unique=True,
        partialFilterExpression={"reward_model": EQUAL_ACTIVE_SHARE_MODEL},
        name="ads_reactor_equal_share_user_unique",
    )
    await db.ads_reactor_eligible_users.create_index(
        [("ad_id", 1), ("user_id", 1)],
        unique=True,
        name="ads_reactor_eligible_user_unique",
    )


def _equal_active_share(pool: float, eligible_users: int) -> float:
    if eligible_users <= 0 or pool <= 0:
        return 0.0
    return float(
        (Decimal(str(pool)) / Decimal(eligible_users)).quantize(
            Decimal("0.01"), rounding=ROUND_DOWN,
        )
    )


async def _active_reactor_users(db, excluded_user_id: str | None = None) -> int:
    query: dict = {"role": "user", "status": "active"}
    if excluded_user_id:
        query["id"] = {"$ne": excluded_user_id}
    return int(await db.users.count_documents(query))


async def _active_reactor_user_ids(db, excluded_user_id: str | None = None) -> list[str]:
    query: dict = {"role": "user", "status": "active"}
    if excluded_user_id:
        query["id"] = {"$ne": excluded_user_id}
    return [
        user["id"]
        async for user in db.users.find(query, {"_id": 0, "id": 1})
        if user.get("id")
    ]


async def _initialise_reactor_pool(
    db, ad: dict, reward_model: str = "legacy_fixed",
) -> float:
    """Compute and persist the reactor pool for an ad. Idempotent —
    the pool is set exactly once per ad (on approval for new campaigns).
    Returns the pool amount in FCFA (= distribution_percentage × price).
    """
    if ad.get("reactor_pool") is not None:
        return float(ad["reactor_pool"])
    cfg = await _get_reactor_config(db)
    pool = round(float(ad.get("price_amount") or 0) * (cfg["distribution_percentage"] / 100.0), 2)
    eligible_user_ids = (
        await _active_reactor_user_ids(db, ad.get("user_id"))
        if reward_model == EQUAL_ACTIVE_SHARE_MODEL else []
    )
    eligible_users = len(eligible_user_ids)
    if reward_model == EQUAL_ACTIVE_SHARE_MODEL:
        # The set, not just the count, is frozen at approval. Users activated
        # later cannot take a reserved share from the original cohort.
        await db.ads_reactor_eligible_users.delete_many({"ad_id": ad["id"]})
        if eligible_user_ids:
            await db.ads_reactor_eligible_users.insert_many([
                {
                    "ad_id": ad["id"],
                    "user_id": eligible_user_id,
                    "created_at": datetime.now(timezone.utc),
                }
                for eligible_user_id in eligible_user_ids
            ], ordered=False)
    snapshot = {
        "reactor_pool": pool,
        "reactor_pool_remaining": pool,
        "reactor_reward_model": reward_model,
        "reactor_distribution_percentage": cfg["distribution_percentage"],
        # Keep the old cap snapshot for legacy campaigns.
        "reactor_max_likes": cfg["max_likes"],
        "reactor_max_comments": cfg["max_comments"],
        "reactor_likes_awarded": 0,
        "reactor_comments_awarded": 0,
        "reactor_pool_initialised_at": datetime.now(timezone.utc),
    }
    if reward_model == EQUAL_ACTIVE_SHARE_MODEL:
        snapshot.update({
            "reactor_eligible_users": eligible_users,
            "reactor_reward_per_user": _equal_active_share(pool, eligible_users),
            "reactor_users_awarded": 0,
        })
    await db.ads.update_one(
        {"id": ad["id"], "reactor_pool": {"$exists": False}},
        {"$set": snapshot},
    )
    fresh = await db.ads.find_one({"id": ad["id"]}, {"reactor_pool": 1, "_id": 0}) or {}
    return float(fresh.get("reactor_pool") or pool)


async def _credit_equal_active_share(
    db, ad: dict, user_id: str, username: str, action: str,
) -> Optional[float]:
    """Pay one campaign share on the member's first valid like or comment."""
    account = await db.users.find_one(
        {"id": user_id}, {"_id": 0, "role": 1, "status": 1},
    )
    if not account or account.get("role") != "user" or account.get("status") != "active":
        return None
    if not await db.ads_reactor_eligible_users.find_one({
        "ad_id": ad["id"], "user_id": user_id,
    }):
        return None

    eligible_users = int(ad.get("reactor_eligible_users") or 0)
    reward = _equal_active_share(float(ad.get("reactor_pool") or 0), eligible_users)
    if eligible_users <= 0 or reward <= 0:
        return None

    one_hour_ago = datetime.now(timezone.utc) - timedelta(hours=1)
    recent = await db.ads_reactor_rewards.count_documents({
        "user_id": user_id, "created_at": {"$gte": one_hour_ago},
    })
    if recent >= 50:
        return None

    now = datetime.now(timezone.utc)
    reward_id = str(uuid.uuid4())
    reward_record = {
        "id": reward_id,
        "ad_id": ad["id"],
        "user_id": user_id,
        "username": username,
        "action": action,
        "amount": reward,
        "currency": "FCFA",
        "reward_model": EQUAL_ACTIVE_SHARE_MODEL,
        "status": "pending",
        "created_at": now,
    }
    try:
        # Insert before updating the pool: the partial unique index prevents
        # simultaneous likes/comments from paying twice for this campaign.
        await db.ads_reactor_rewards.insert_one(reward_record)
    except DuplicateKeyError:
        return None

    reserved = False
    credited = False
    try:
        reservation = await db.ads.update_one(
            {
                "id": ad["id"],
                "reactor_reward_model": EQUAL_ACTIVE_SHARE_MODEL,
                "reactor_pool_remaining": {"$gte": reward},
                "reactor_users_awarded": {"$lt": eligible_users},
            },
            {"$inc": {
                "reactor_pool_remaining": -reward,
                "reactor_users_awarded": 1,
            }},
        )
        if reservation.modified_count == 0:
            await db.ads_reactor_rewards.delete_one({"id": reward_id})
            return None
        reserved = True

        balance_update = await credit_profit_balance(
            db, user_id, reward, "tasks",
            extra_filter={"role": "user", "status": "active"},
        )
        if balance_update.modified_count == 0:
            await db.ads.update_one(
                {"id": ad["id"]},
                {"$inc": {
                    "reactor_pool_remaining": reward,
                    "reactor_users_awarded": -1,
                }},
            )
            await db.ads_reactor_rewards.delete_one({"id": reward_id})
            return None
        credited = True
        try:
            await db.ads_reactor_rewards.update_one(
                {"id": reward_id}, {"$set": {"status": "paid"}},
            )
        except Exception:
            log.exception("Could not finalize ad reward record %s", reward_id)
    except Exception:
        if reserved and not credited:
            await db.ads.update_one(
                {"id": ad["id"]},
                {"$inc": {
                    "reactor_pool_remaining": reward,
                    "reactor_users_awarded": -1,
                }},
            )
        if not credited:
            await db.ads_reactor_rewards.delete_one({"id": reward_id})
        raise

    try:
        await db.notifications.insert_one({
            "id": str(uuid.uuid4()),
            "user_id": user_id,
            "kind": "reactor_reward",
            "title": f"+{reward:g} FCFA gagnés 🎯",
            "body": f"Votre première interaction ({action}) sur cette publicité vous a rapporté une part égale.",
            "meta": {"ad_id": ad["id"], "action": action, "amount": reward},
            "read": False,
            "created_at": now,
        })
    except Exception:
        pass
    return reward


async def _credit_reactor(db, ad: dict, user_id: str, username: str,
                          action: str) -> Optional[float]:
    """Credit a reactor under the model saved on that campaign.

    New campaigns pay once per (ad, user), while older campaigns retain their
    original per-action rules. Returns the amount credited, or None if:
    • action is not in the rewarded set {like, comment}
    • same user already rewarded for this action on this ad
    • per-campaign cap reached for that action
    • pool is exhausted
    • user is the ad's creator (no self-reward)
    • anti-fraud rate-limit tripped (>= 50 rewards / user / rolling hour)
    """
    if not ad or ad.get("status") != "published":
        return None
    if user_id == ad.get("user_id"):
        return None
    action = action.lower()
    if action not in REWARDED_ACTIONS:
        return None

    if ad.get("reactor_reward_model") == EQUAL_ACTIVE_SHARE_MODEL:
        return await _credit_equal_active_share(db, ad, user_id, username, action)

    # 1) Idempotency guard: refuse if this (ad, user, action) is already paid.
    existing = await db.ads_reactor_rewards.find_one(
        {"ad_id": ad["id"], "user_id": user_id, "action": action},
        {"_id": 1},
    )
    if existing:
        return None

    # 2) Anti-fraud: cap credited rewards to 50 per rolling hour per user.
    one_hour_ago = datetime.now(timezone.utc) - timedelta(hours=1)
    recent = await db.ads_reactor_rewards.count_documents(
        {"user_id": user_id, "created_at": {"$gte": one_hour_ago}}
    )
    if recent >= 50:
        return None

    cfg = await _get_reactor_config(db)
    pool = await _initialise_reactor_pool(
        db, ad, reward_model=ad.get("reactor_reward_model") or "legacy_fixed",
    )
    if pool <= 0:
        return None

    reward = float(cfg["like_reward"] if action == "like" else cfg["comment_reward"])
    if reward <= 0:
        return None

    cap_field = "reactor_likes_awarded" if action == "like" else "reactor_comments_awarded"
    max_field = "reactor_max_likes" if action == "like" else "reactor_max_comments"

    # 3) Read current cap snapshot (defaults on legacy ads without snapshot).
    ad_state = await db.ads.find_one(
        {"id": ad["id"]},
        {"reactor_pool_remaining": 1, cap_field: 1, max_field: 1, "_id": 0},
    ) or {}
    awarded = int(ad_state.get(cap_field) or 0)
    max_allowed = int(ad_state.get(max_field) or (cfg["max_likes"] if action == "like" else cfg["max_comments"]))
    if awarded >= max_allowed:
        return None  # per-campaign cap reached

    remaining = float(ad_state.get("reactor_pool_remaining") or 0)
    if remaining <= 0:
        return None
    reward = min(reward, remaining)

    # 4) Atomically decrement pool + increment cap counter (guards against
    #    both pool exhaustion and cap overshoot under concurrency).
    r = await db.ads.update_one(
        {
            "id": ad["id"],
            "reactor_pool_remaining": {"$gte": reward},
            f"{cap_field}": {"$lt": max_allowed},
        },
        {
            "$inc": {"reactor_pool_remaining": -reward, cap_field: 1},
        },
    )
    if r.modified_count == 0:
        return None  # someone else won the slot

    now = datetime.now(timezone.utc)
    await credit_profit_balance(db, user_id, reward, "tasks")
    await db.ads_reactor_rewards.insert_one({
        "id": str(uuid.uuid4()),
        "ad_id": ad["id"],
        "user_id": user_id, "username": username,
        "action": action,
        "amount": reward,
        "currency": "FCFA",
        "created_at": now,
    })
    try:
        await db.notifications.insert_one({
            "id": str(uuid.uuid4()),
            "user_id": user_id,
            "kind": "reactor_reward",
            "title": f"+{reward:g} FCFA gagnés 🎯",
            "body": f"Vous avez été récompensé pour votre {action} sur une publicité.",
            "meta": {"ad_id": ad["id"], "action": action, "amount": reward},
            "read": False,
            "created_at": now,
        })
    except Exception:
        pass
    return reward


@public.get("/ads/{ad_id}/reactor-status")
async def reactor_status(ad_id: str, request: Request, user=Depends(get_current_user)):
    """Read-only helper for the reactor UI — returns the current pool state
    and, if provided, how much the calling user has already earned on this ad.
    """
    db = request.app.state.db
    ad = await db.ads.find_one({"id": ad_id}, {"_id": 0, "reactor_pool": 1,
                                                "reactor_pool_remaining": 1,
                                                "reactor_reward_model": 1,
                                                "reactor_eligible_users": 1,
                                                "reactor_reward_per_user": 1,
                                                "user_id": 1, "status": 1,
                                                "price_amount": 1})
    if not ad:
        raise HTTPException(404, "Publicité introuvable.")
    earned_agg = await db.ads_reactor_rewards.aggregate([
        {"$match": {
            "ad_id": ad_id, "user_id": user["id"], "status": {"$ne": "pending"},
        }},
        {"$group": {"_id": None, "total": {"$sum": "$amount"}}},
    ]).to_list(1)
    earned = float(earned_agg[0]["total"]) if earned_agg else 0.0
    return {
        "pool": float(ad.get("reactor_pool") or 0),
        "remaining": float(ad.get("reactor_pool_remaining") or 0),
        "reward_model": ad.get("reactor_reward_model", "legacy_fixed"),
        "eligible_users": int(ad.get("reactor_eligible_users") or 0),
        "reward_per_user": float(ad.get("reactor_reward_per_user") or 0),
        "you_earned": earned,
        "is_creator": ad.get("user_id") == user["id"],
    }


@public.get("/me/reactor-rewards")
async def my_reactor_rewards(request: Request, user=Depends(get_current_user),
                             limit: int = 100,
                             action: Optional[str] = None,
                             from_date: Optional[str] = None,
                             to_date: Optional[str] = None):
    """Return the calling user's reactor reward history (used by the
    "Mes récompenses réacteur" tab).

    Query params (all optional):
        action    : filter to a single action ("like" or "comment")
        from_date : ISO date lower bound (inclusive)
        to_date   : ISO date upper bound (inclusive)

    Response includes a `by_day` aggregate: for each day with rewards,
    a `{date, total, count, likes, comments}` row for the histogram.
    """
    db = request.app.state.db
    q: dict = {"user_id": user["id"], "status": {"$ne": "pending"}}
    if action in ("like", "comment"):
        q["action"] = action
    dt_range: dict = {}
    for k, v in (("$gte", from_date), ("$lte", to_date)):
        if not v:
            continue
        try:
            dt_range[k] = datetime.fromisoformat(v.replace("Z", "+00:00"))
        except Exception:
            pass
    if dt_range:
        q["created_at"] = dt_range

    items = []
    async for r in db.ads_reactor_rewards.find(q, {"_id": 0}) \
            .sort("created_at", -1).limit(min(limit, 500)):
        r["created_at"] = r["created_at"].astimezone(timezone.utc).isoformat() \
            if isinstance(r.get("created_at"), datetime) else r.get("created_at")
        items.append(r)

    total_agg = await db.ads_reactor_rewards.aggregate([
        {"$match": q},
        {"$group": {"_id": None, "total": {"$sum": "$amount"}}},
    ]).to_list(1)

    # Per-day aggregate — powers the "Total par jour" histogram / group headers.
    day_agg = await db.ads_reactor_rewards.aggregate([
        {"$match": q},
        {"$group": {
            "_id": {"$dateToString": {"format": "%Y-%m-%d", "date": "$created_at"}},
            "total": {"$sum": "$amount"},
            "count": {"$sum": 1},
            "likes": {"$sum": {"$cond": [{"$eq": ["$action", "like"]}, 1, 0]}},
            "comments": {"$sum": {"$cond": [{"$eq": ["$action", "comment"]}, 1, 0]}},
        }},
        {"$sort": {"_id": -1}},
    ]).to_list(365)
    by_day = [
        {"date": d["_id"], "total": float(d["total"]),
         "count": int(d["count"]), "likes": int(d["likes"]),
         "comments": int(d["comments"])}
        for d in day_agg
    ]

    return {
        "items": items,
        "total_earned": float(total_agg[0]["total"]) if total_agg else 0.0,
        "by_day": by_day,
        "filters": {
            # Echo back only *validated* filter values so the client can
            # trust `filters.action` to render the active chip.
            "action": action if action in ("like", "comment") else None,
            "from_date": dt_range.get("$gte").isoformat() if dt_range.get("$gte") else None,
            "to_date": dt_range.get("$lte").isoformat() if dt_range.get("$lte") else None,
        },
    }


@public.get("/ads/{ad_id}/reactor-feed")
async def reactor_feed(ad_id: str, request: Request, user=Depends(get_current_user),
                       limit: int = 20):
    """Public live feed for a specific ad — anonymised (only shows the
    first 3 letters of the username) so we can display social proof
    without leaking exact identities. Used as a bottom mini-feed on the
    ad view screen: "sof••• vient de gagner 42 FCFA · like · il y a 2 min".
    """
    db = request.app.state.db
    items = []
    async for r in db.ads_reactor_rewards.find(
        {"ad_id": ad_id, "status": {"$ne": "pending"}}, {"_id": 0, "user_id": 0}
    ).sort("created_at", -1).limit(min(limit, 100)):
        uname = r.get("username") or "anon"
        r["username"] = uname[:3] + "•••" if len(uname) > 3 else uname + "•••"
        r["created_at"] = r["created_at"].astimezone(timezone.utc).isoformat() \
            if isinstance(r.get("created_at"), datetime) else r.get("created_at")
        items.append(r)
    return {"items": items}


@public.get("/ads-reactor-config")
async def public_get_reactor_config(request: Request):
    """Public read — creators / reactors can see the split rules."""
    return await _get_reactor_config(request.app.state.db)


@admin.get("/ads-reactor-config")
async def admin_get_reactor_config(request: Request):
    db = request.app.state.db
    return {
        **await _get_reactor_config(db),
        "active_users_count": await _active_reactor_users(db),
    }


@admin.put("/ads-reactor-config", dependencies=[Depends(require_admin_operation)])
async def admin_set_reactor_config(
    data: AdReactorConfig, request: Request, actor=Depends(require_admin),
):
    db = request.app.state.db
    # Preserve existing values for any field the admin didn't send.
    current = await _get_reactor_config(db)
    # Legacy compat: `share_percentage` → `distribution_percentage`;
    # `min_reward`/`max_reward` → `like_reward`/`comment_reward` (fallback).
    dist = data.distribution_percentage
    if dist is None and data.share_percentage is not None:
        dist = data.share_percentage
    if dist is None:
        dist = current["distribution_percentage"]

    like_r = data.like_reward
    if like_r is None and data.min_reward is not None:
        like_r = data.min_reward
    if like_r is None:
        like_r = current["like_reward"]

    comment_r = data.comment_reward
    if comment_r is None and data.max_reward is not None:
        comment_r = data.max_reward
    if comment_r is None:
        comment_r = current["comment_reward"]

    max_likes = data.max_likes if data.max_likes is not None else current["max_likes"]
    max_comments = data.max_comments if data.max_comments is not None else current["max_comments"]

    # Legacy validation kept: min_reward > max_reward should still be rejected.
    if data.min_reward is not None and data.max_reward is not None \
            and data.max_reward < data.min_reward:
        raise HTTPException(400, "max_reward doit être ≥ min_reward.")

    await db.ads_reactor_config.update_one(
        {"key": "singleton"},
        {"$set": {
            "key": "singleton",
            "distribution_percentage": float(dist),
            "like_reward": float(like_r),
            "comment_reward": float(comment_r),
            "max_likes": int(max_likes),
            "max_comments": int(max_comments),
            # Preserve legacy fields so old readers keep working.
            "share_percentage": float(dist),
            "min_reward": float(like_r),
            "max_reward": float(comment_r),
            "updated_at": datetime.now(timezone.utc),
        }},
        upsert=True,
    )
    updated = await _get_reactor_config(db)
    await record_admin_operation_change(
        request, actor, "ad_reward_config_updated", "ads_reactor_config",
        before=current, after=updated,
    )
    return {
        **updated,
        "active_users_count": await _active_reactor_users(db),
    }


@admin.get("/ads")
async def admin_list_ads(request: Request, status: Optional[str] = None):
    db = request.app.state.db
    q: dict = {}
    if status:
        q["status"] = status
    items = []
    async for a in db.ads.find(q).sort("created_at", -1).limit(500):
        items.append(_serialize(a))

    # v27g bis — Enrichissement rétroactif : pour toute pub qui n'a pas
    # encore les champs `payer_phone` / `payer_operator` / `payer_country`
    # (publicités payées AVANT le patch), on va récupérer les infos dans
    # `db.payments` via le `payment_reference` puis on backfill sur le
    # document `ads` pour éviter de refaire la lookup au prochain appel.
    for a in items:
        if a.get("payer_phone") or not a.get("payment_reference"):
            continue
        try:
            p = await db.payments.find_one(
                {"reference": a["payment_reference"]},
                {"_id": 0, "phone": 1, "phone_original": 1,
                 "operator": 1, "country_code": 1, "provider": 1},
            ) or {}
        except Exception:
            p = {}
        phone = p.get("phone") or p.get("phone_original")
        if phone:
            a["payer_phone"] = phone
            a["payer_operator"] = p.get("operator")
            a["payer_country"] = p.get("country_code")
            if not a.get("payment_method"):
                a["payment_method"] = "crypto" if p.get("provider") == "izichange" else "mobile_money"
            # Backfill DB (best-effort, ne bloque pas la réponse)
            try:
                await db.ads.update_one(
                    {"id": a["id"]},
                    {"$set": {"payer_phone": phone,
                              "payer_operator": p.get("operator"),
                              "payer_country": p.get("country_code"),
                              "payment_method": a["payment_method"]}},
                )
            except Exception:
                pass
        elif p.get("provider") == "izichange" and not a.get("payment_method"):
            a["payment_method"] = "crypto"
    return {"items": items}


@admin.post("/ads/{ad_id}/approve", dependencies=[Depends(require_admin_operation)])
async def admin_approve(ad_id: str, request: Request, user=Depends(get_current_user)):
    db = request.app.state.db
    ad = await db.ads.find_one({"id": ad_id})
    if not ad:
        raise HTTPException(404, "Publicité introuvable.")
    if ad["status"] != "pending_admin_review":
        raise HTTPException(400, "Cette publicité n'est pas en attente de validation.")
    now = datetime.now(timezone.utc)
    duration = int(ad.get("duration_days") or 0)
    expires_at = now + timedelta(days=duration) if duration else None
    # Freeze the percentage and eligible active-user count before the ad is
    # visible, so no first interaction can race in with legacy reward rules.
    await _initialise_reactor_pool(
        db, ad, reward_model=EQUAL_ACTIVE_SHARE_MODEL,
    )
    publish_result = await db.ads.update_one(
        {"id": ad_id, "status": "pending_admin_review"},
        {"$set": {
            "status": "published",
            "published_at": now,
            "expires_at": expires_at,
            "admin_reviewed_at": now,
            "admin_reviewed_by": user["id"],
            "updated_at": now,
        }},
    )
    if publish_result.modified_count != 1:
        raise HTTPException(400, "Cette publicité n'est plus en attente de validation.")
    fresh_ad = await db.ads.find_one({"id": ad_id})
    await record_admin_operation_change(
        request, user, "paid_ad_approved", ad_id,
        before={"status": ad.get("status"), "user_id": ad.get("user_id"),
                "price": ad.get("price"), "duration_days": duration},
        after={"status": "published", "user_id": ad.get("user_id"),
               "price": ad.get("price"), "duration_days": duration},
    )

    # 🔔 Broadcast push notification to every user who opted-in (activated
    # or not — per spec 2026-02 point 3). Skip the ad creator.
    try:
        from push_helper import push_to_all_web_registered
        title_preview = (fresh_ad or {}).get("title") or (fresh_ad or {}).get("description") or ""
        title_preview = title_preview[:60].strip() or "Nouvelle publicité"
        await push_to_all_web_registered(
            db,
            title="📢 Nouvelle publicité disponible !",
            body=f"{title_preview} — Consultez-la et gagnez des récompenses.",
            link=f"/ads?ad_id={ad_id}",
            data={"kind": "ad_published", "ad_id": ad_id},
            tag=f"ad-published-{ad_id}",
            exclude_user_id=(fresh_ad or {}).get("user_id"),
            target_countries=(fresh_ad or {}).get("target_countries"),
        )
    except Exception:
        pass

    return _serialize(await db.ads.find_one({"id": ad_id}))


@admin.post("/ads/{ad_id}/reject", dependencies=[Depends(require_admin_operation)])
async def admin_reject(ad_id: str, data: AdRejectReason, request: Request, user=Depends(get_current_user)):
    db = request.app.state.db
    ad = await db.ads.find_one({"id": ad_id})
    if not ad:
        raise HTTPException(404, "Publicité introuvable.")
    if ad["status"] != "pending_admin_review":
        raise HTTPException(400, "Cette publicité n'est pas en attente de validation.")
    now = datetime.now(timezone.utc)
    await db.ads.update_one(
        {"id": ad_id},
        {"$set": {
            "status": "rejected",
            "reject_reason": data.reason,
            "admin_reviewed_at": now,
            "admin_reviewed_by": user["id"],
            "updated_at": now,
        }},
    )
    await record_admin_operation_change(
        request, user, "paid_ad_rejected", ad_id,
        before={"status": ad.get("status"), "user_id": ad.get("user_id"),
                "price": ad.get("price"), "duration_days": ad.get("duration_days")},
        after={"status": "rejected", "user_id": ad.get("user_id"),
               "price": ad.get("price"), "duration_days": ad.get("duration_days"),
               "reason_provided": bool(data.reason)},
    )
    return _serialize(await db.ads.find_one({"id": ad_id}))


@admin.delete("/ads/{ad_id}")
async def admin_delete_ad(ad_id: str, request: Request, user=Depends(get_current_user)):
    """Permanently delete an ad, regardless of its status.

    Wipes the ad document + related interaction records (likes / comments
    are stored inside the document itself, so they go with it). Reactor
    reward records in `ads_reactor_rewards` are kept for audit trail so
    the admin can still see historical payouts.
    """
    db = request.app.state.db
    ad = await db.ads.find_one({"id": ad_id})
    if not ad:
        raise HTTPException(404, "Publicité introuvable.")
    await db.ads.delete_one({"id": ad_id})
    await db.ads_reactor_eligible_users.delete_many({"ad_id": ad_id})
    return {"ok": True, "deleted": ad_id}
