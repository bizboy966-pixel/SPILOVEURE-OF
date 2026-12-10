"""Marketplace module — free product listings with admin review + auto-expiry.

Rules (2026-07-24):
    - Anyone authenticated can publish a listing (no payment required).
    - Admin approves → visible in feed for `duration_days` (default 14) then expires.
    - Buyers contact seller directly via WhatsApp (no in-app checkout).
    - Buyers can leave a rating + review after contact.
"""
from __future__ import annotations
import asyncio
import logging
import uuid
from datetime import datetime, timedelta, timezone
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from pymongo.errors import DuplicateKeyError

from auth import get_current_user, require_active_user, require_admin
from feature_flags import is_enabled as feature_enabled
from identity_policy import email_verified
from upload_paths import UPLOADS_DIR
from upload_sessions import (
    CHUNK_SIZE_BYTES,
    UploadCapacityError,
    begin_upload,
    complete_upload,
    verify_upload_owner,
    write_upload_chunk,
)


public = APIRouter(prefix="/api", tags=["marketplace"])
admin = APIRouter(prefix="/api/admin", tags=["marketplace_admin"], dependencies=[Depends(require_admin)])

DEFAULT_DURATION_DAYS = 14
MAX_MARKETPLACE_VIDEO_BYTES = 2 * 1024 * 1024 * 1024
log = logging.getLogger("marketplace")


async def initialize(db):
    """Indexes for marketplace interactions stored separately from listings."""
    await db.marketplace_listing_likes.create_index(
        [("listing_id", 1), ("user_id", 1)], unique=True,
        name="mk_listing_like_unique",
    )
    await db.marketplace_listing_comments.create_index(
        [("listing_id", 1), ("created_at", -1)],
        name="mk_listing_comments_recent",
    )
    await db.marketplace_listing_comments.create_index("id", unique=True)


class ListingCreate(BaseModel):
    images: List[str] = Field(..., min_length=1, max_length=10)
    videos: List[str] = Field(default_factory=list, max_length=5)
    audio: Optional[str] = Field(default=None, max_length=500)
    name: str = Field(..., min_length=2, max_length=200)
    category: str = Field(..., min_length=1, max_length=100)
    price: float = Field(..., ge=0)
    promo_price: Optional[float] = Field(default=None, ge=0)
    city: str = Field(..., min_length=1, max_length=100)
    whatsapp: str = Field(..., min_length=6, max_length=25)
    description: str = Field(default="", max_length=2000)
    comments_enabled: bool = True


class Review(BaseModel):
    rating: int = Field(..., ge=1, le=5)
    comment: str = Field(default="", max_length=500)


class ListingComment(BaseModel):
    text: str = Field(..., min_length=1, max_length=1000)
    parent_comment_id: Optional[str] = Field(default=None, max_length=64)


class ListingCommentsSettings(BaseModel):
    comments_enabled: bool


class MarketplaceVideoUploadStart(BaseModel):
    filename: str = Field(..., min_length=1, max_length=255)
    size: int = Field(..., gt=0)
    last_modified: int = Field(default=0, ge=0)
    fingerprint: str = Field(default="", max_length=64, pattern="^[a-f0-9]*$")
    mime_type: str = Field(default="", max_length=100)


class ConfigUpdate(BaseModel):
    duration_days: int = Field(..., ge=1, le=365)
    enabled: bool = True


def _serialize(doc: dict) -> dict:
    out = {k: v for k, v in doc.items() if k != "_id"}
    # Listings created before this setting existed remain open by default.
    if "seller_id" in out:
        out.setdefault("comments_enabled", True)
    for k in ("created_at", "approved_at", "expires_at"):
        v = out.get(k)
        if isinstance(v, datetime):
            out[k] = v.astimezone(timezone.utc).isoformat()
    for r in out.get("reviews") or []:
        if isinstance(r.get("at"), datetime):
            r["at"] = r["at"].astimezone(timezone.utc).isoformat()
    return out


async def _config(db) -> dict:
    doc = await db.marketplace_config.find_one({"key": "singleton"}) or {}
    return {
        "duration_days": int(doc.get("duration_days") or DEFAULT_DURATION_DAYS),
        "enabled": doc.get("enabled") if doc.get("enabled") is not None else True,
    }


async def _interaction_summaries(db, listing_ids: list[str], user_id: str):
    likes_by_listing: dict[str, dict] = {}
    comments_by_listing: dict[str, int] = {}
    if not listing_ids:
        return likes_by_listing, comments_by_listing
    async for row in db.marketplace_listing_likes.aggregate([
        {"$match": {"listing_id": {"$in": listing_ids}}},
        {"$group": {
            "_id": "$listing_id",
            "count": {"$sum": 1},
            "liked_by_me": {"$sum": {"$cond": [{"$eq": ["$user_id", user_id]}, 1, 0]}},
        }},
    ]):
        likes_by_listing[row["_id"]] = {
            "likes_count": row["count"], "liked_by_me": row["liked_by_me"] > 0,
        }
    async for row in db.marketplace_listing_comments.aggregate([
        {"$match": {"listing_id": {"$in": listing_ids}}},
        {"$group": {"_id": "$listing_id", "count": {"$sum": 1}}},
    ]):
        comments_by_listing[row["_id"]] = row["count"]
    return likes_by_listing, comments_by_listing


async def _public_listing_rows(db, listings: list[dict], user_id: str):
    listing_ids = [row["id"] for row in listings]
    seller_ids = list({row.get("seller_id") for row in listings if row.get("seller_id")})
    sellers = {
        row["id"]: row async for row in db.users.find(
            {"id": {"$in": seller_ids}},
            {"id": 1, "username": 1, "profile_photo": 1, "avatar_url": 1,
             "email_verified": 1, "email_verified_address": 1, "email": 1},
        )
    }
    likes, comments = await _interaction_summaries(db, listing_ids, user_id)
    result = []
    for listing in listings:
        row = _serialize(listing)
        seller = sellers.get(listing.get("seller_id"), {})
        row["seller_profile"] = {
            "username": seller.get("username") or listing.get("seller_username") or "Vendeur",
            "avatar": seller.get("profile_photo") or seller.get("avatar_url") or "",
            "verified": email_verified(seller),
        }
        row.update(likes.get(listing["id"], {"likes_count": 0, "liked_by_me": False}))
        row["comments_count"] = comments.get(listing["id"], 0)
        result.append(row)
    return result


async def _approved_listing(db, listing_id: str):
    listing = await db.marketplace_listings.find_one({"id": listing_id, "status": "approved"})
    if not listing:
        raise HTTPException(404, "Annonce introuvable ou indisponible.")
    return listing


# ---------- USER ----------
@public.get("/marketplace/config")
async def cfg(request: Request, user=Depends(get_current_user)):
    return await _config(request.app.state.db)


@public.post("/marketplace")
async def create_listing(data: ListingCreate, request: Request, user=Depends(require_active_user)):
    db = request.app.state.db
    if not await feature_enabled(db, "marketplace"):
        raise HTTPException(503, "Marketplace momentanément désactivé par l'administrateur.")
    if not await feature_enabled(db, "marketplace_publish"):
        raise HTTPException(503, "Publication d'articles momentanément désactivée par l'administrateur.")
    c = await _config(db)
    if not c["enabled"]:
        raise HTTPException(503, "La publication est momentanément désactivée par l'administrateur.")
    now = datetime.now(timezone.utc)
    doc = {
        "id": str(uuid.uuid4()),
        "seller_id": user["id"],
        "seller_username": user.get("username"),
        "images": data.images,
        "videos": data.videos,
        "audio": data.audio,
        "name": data.name,
        "category": data.category,
        "price": data.price,
        "promo_price": data.promo_price,
        "currency": "FCFA",
        "city": data.city,
        "whatsapp": data.whatsapp,
        "description": data.description,
        "comments_enabled": data.comments_enabled,
        "status": "pending_admin_review",
        "views": 0,
        "reviews": [],
        "created_at": now,
    }
    await db.marketplace_listings.insert_one(doc)
    return _serialize(doc)


@public.post("/marketplace/uploads/sessions")
async def begin_marketplace_video_upload(
    data: MarketplaceVideoUploadStart,
    user=Depends(require_active_user),
):
    """Prepare a resumable Marketplace video upload on the persistent VPS volume."""
    if data.size > MAX_MARKETPLACE_VIDEO_BYTES:
        raise HTTPException(413, "La vidéo dépasse la taille maximale de 2 Go.")
    declared_type = data.mime_type.lower()
    if declared_type and not declared_type.startswith("video/") and declared_type != "application/octet-stream":
        raise HTTPException(415, "Sélectionnez un fichier vidéo au format accepté.")
    owner_id = str(user.get("id") or user.get("_id") or "")
    if not owner_id:
        raise HTTPException(401, "Identité du compte introuvable.")
    try:
        return await asyncio.to_thread(
            begin_upload,
            root=UPLOADS_DIR,
            owner_id=owner_id,
            filename=data.filename,
            size=data.size,
            last_modified=data.last_modified,
            fingerprint=data.fingerprint,
            kind="video",
            max_size_bytes=MAX_MARKETPLACE_VIDEO_BYTES,
        )
    except UploadCapacityError as error:
        raise HTTPException(507, str(error)) from None
    except ValueError as error:
        raise HTTPException(415, str(error)) from None
    except OSError:
        log.exception("could not prepare Marketplace video upload")
        raise HTTPException(503, "Le stockage vidéo est inaccessible. Réessayez plus tard.") from None


@public.put("/marketplace/uploads/sessions/{session_id}/chunks/{index}")
async def upload_marketplace_video_chunk(
    session_id: str,
    index: int,
    request: Request,
    user=Depends(require_active_user),
):
    declared_size = request.headers.get("content-length")
    if declared_size:
        try:
            if int(declared_size) > CHUNK_SIZE_BYTES:
                raise HTTPException(413, "Bloc trop volumineux.")
        except ValueError:
            raise HTTPException(400, "Taille de bloc invalide.") from None
    owner_id = str(user.get("id") or user.get("_id") or "")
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
            raise HTTPException(413, "Bloc trop volumineux.")
        chunk_data.extend(body_part)
    data = bytes(chunk_data)
    try:
        return await asyncio.to_thread(
            write_upload_chunk,
            root=UPLOADS_DIR,
            session_id=session_id,
            owner_id=owner_id,
            index=index,
            data=data,
        )
    except FileNotFoundError:
        raise HTTPException(404, "Session d’envoi introuvable ou expirée.") from None
    except PermissionError:
        raise HTTPException(403, "Cette session d’envoi ne vous appartient pas.") from None
    except ValueError as error:
        raise HTTPException(400, str(error)) from None
    except OSError:
        log.exception("could not write Marketplace video chunk")
        raise HTTPException(507, "Le stockage manque d’espace ou ne peut pas écrire ce bloc.") from None


@public.post("/marketplace/uploads/sessions/{session_id}/complete")
async def complete_marketplace_video_upload(
    session_id: str,
    user=Depends(require_active_user),
):
    owner_id = str(user.get("id") or user.get("_id") or "")
    try:
        result = await asyncio.to_thread(
            complete_upload,
            root=UPLOADS_DIR,
            session_id=session_id,
            owner_id=owner_id,
            require_video_signature=True,
        )
    except FileNotFoundError:
        raise HTTPException(404, "Session d’envoi introuvable ou expirée.") from None
    except PermissionError:
        raise HTTPException(403, "Cette session d’envoi ne vous appartient pas.") from None
    except ValueError as error:
        status = 415 if "contenu reçu" in str(error).lower() else 400
        raise HTTPException(status, str(error)) from None
    except OSError:
        log.exception("could not finalize Marketplace video upload")
        raise HTTPException(507, "La vidéo n’a pas pu être finalisée sur le stockage. Réessayez.") from None
    return result


@public.get("/marketplace")
async def public_feed(request: Request, user=Depends(get_current_user)):
    db = request.app.state.db
    if not await feature_enabled(db, "marketplace"):
        return {"items": []}
    now = datetime.now(timezone.utc)
    # Auto-expire past-due listings on read (lazy expiration).
    await db.marketplace_listings.update_many(
        {"status": "approved", "expires_at": {"$lte": now}},
        {"$set": {"status": "expired"}},
    )
    listings = await db.marketplace_listings.find(
        {"status": "approved"},
    ).sort("approved_at", -1).limit(500).to_list(500)
    return {"items": await _public_listing_rows(db, listings, user["id"])}


@public.post("/marketplace/{listing_id}/like")
async def toggle_listing_like(listing_id: str, request: Request, user=Depends(get_current_user)):
    db = request.app.state.db
    await _approved_listing(db, listing_id)
    likes = db.marketplace_listing_likes
    existing = await likes.find_one({"listing_id": listing_id, "user_id": user["id"]})
    liked = False
    if existing:
        removed = await likes.delete_one({"listing_id": listing_id, "user_id": user["id"]})
        liked = removed.deleted_count == 0
    else:
        try:
            await likes.insert_one({
                "listing_id": listing_id, "user_id": user["id"],
                "created_at": datetime.now(timezone.utc),
            })
            liked = True
        except DuplicateKeyError:
            # Two quick taps may race; the unique index still prevents a
            # duplicate like, and the returned state reflects persistence.
            liked = True
    return {
        "liked_by_me": liked,
        "likes_count": await likes.count_documents({"listing_id": listing_id}),
    }


@public.get("/marketplace/{listing_id}/comments")
async def listing_comments(
    listing_id: str, request: Request, limit: int = 50, user=Depends(get_current_user),
):
    if limit < 1 or limit > 100:
        raise HTTPException(422, "Choisissez entre 1 et 100 commentaires.")
    await _approved_listing(request.app.state.db, listing_id)
    comments = request.app.state.db.marketplace_listing_comments
    roots = await comments.find({
        "listing_id": listing_id,
        "$or": [
            {"parent_comment_id": {"$exists": False}},
            {"parent_comment_id": None},
        ],
    }).sort("created_at", -1).limit(limit).to_list(limit)
    roots.reverse()
    root_ids = [row["id"] for row in roots]
    replies_by_parent: dict[str, list[dict]] = {}
    if root_ids:
        replies = await comments.find({
            "listing_id": listing_id,
            "parent_comment_id": {"$in": root_ids},
        }).sort("created_at", 1).to_list(500)
        for reply in replies:
            replies_by_parent.setdefault(reply["parent_comment_id"], []).append(
                _serialize(reply),
            )
    result = []
    for root in roots:
        serialized = _serialize(root)
        serialized["replies"] = replies_by_parent.get(root["id"], [])
        result.append(serialized)
    return result


@public.put("/marketplace/{listing_id}/comments-settings")
async def update_listing_comments_settings(
    listing_id: str, data: ListingCommentsSettings, request: Request,
    user=Depends(get_current_user),
):
    db = request.app.state.db
    listing = await _approved_listing(db, listing_id)
    if listing.get("seller_id") != user.get("id"):
        raise HTTPException(403, "Seul le vendeur peut modifier les commentaires de cette annonce.")
    await db.marketplace_listings.update_one(
        {"id": listing_id, "seller_id": user["id"], "status": "approved"},
        {"$set": {"comments_enabled": data.comments_enabled}},
    )
    return {"comments_enabled": data.comments_enabled}


@public.post("/marketplace/{listing_id}/comments")
async def add_listing_comment(
    listing_id: str, body: ListingComment, request: Request,
    user=Depends(get_current_user),
):
    db = request.app.state.db
    listing = await _approved_listing(db, listing_id)
    if listing.get("comments_enabled", True) is False:
        raise HTTPException(403, "Le vendeur a fermé les commentaires de cette annonce.")
    comments = db.marketplace_listing_comments
    if await comments.count_documents({"listing_id": listing_id}) >= 500:
        raise HTTPException(400, "Limite de commentaires atteinte.")
    text = body.text.strip()
    if not text:
        raise HTTPException(400, "Votre commentaire est vide.")
    parent_comment_id = (body.parent_comment_id or "").strip() or None
    if parent_comment_id:
        parent = await comments.find_one(
            {"id": parent_comment_id, "listing_id": listing_id},
            {"_id": 0},
        )
        if not parent:
            raise HTTPException(404, "Commentaire introuvable pour cette annonce.")
        if parent.get("parent_comment_id"):
            raise HTTPException(400, "Répondez au commentaire principal.")
    row = {
        "id": str(uuid.uuid4()), "listing_id": listing_id,
        "user_id": user["id"], "username": user.get("username") or "Membre",
        "text": text, "created_at": datetime.now(timezone.utc),
    }
    if parent_comment_id:
        row["parent_comment_id"] = parent_comment_id
    await comments.insert_one(row)
    return _serialize(row)


@public.delete("/marketplace/{listing_id}/comments/{comment_id}")
async def delete_listing_comment(
    listing_id: str, comment_id: str, request: Request,
    user=Depends(get_current_user),
):
    db = request.app.state.db
    listing = await _approved_listing(db, listing_id)
    comments = db.marketplace_listing_comments
    comment = await comments.find_one(
        {"id": comment_id, "listing_id": listing_id},
        {"_id": 0},
    )
    if not comment:
        raise HTTPException(404, "Commentaire introuvable pour cette annonce.")

    can_delete = (
        listing.get("seller_id") == user.get("id")
        or comment.get("user_id") == user.get("id")
        or user.get("role") == "admin"
    )
    if not can_delete:
        raise HTTPException(403, "Vous ne pouvez pas supprimer ce commentaire.")

    if comment.get("parent_comment_id"):
        result = await comments.delete_one({"id": comment_id, "listing_id": listing_id})
    else:
        result = await comments.delete_many({
            "listing_id": listing_id,
            "$or": [
                {"id": comment_id},
                {"parent_comment_id": comment_id},
            ],
        })
    return {"deleted": result.deleted_count > 0, "deleted_count": result.deleted_count}


# ---------- "Nouveauté" badge + WhatsApp-style ring (v27ao) ----------
# NOTE: these static routes MUST come before `/marketplace/{listing_id}` so
# that FastAPI doesn't interpret "unread-count" / "mark-seen" / "unread-ring"
# as a listing id.
#
# v27ao (2026-03-04) — per-listing seen tracking (WhatsApp status style).
# Each (user_id, listing_id) pair that the user has consulted is stored in
# `marketplace_views` with `seen_at`. A listing counts as "unread" for a
# user when :
#   • It is `status=approved` AND
#   • `seller_id != user.id` AND
#   • No `marketplace_views` row exists for (user, listing)
# The classic `/unread-count` + `/mark-seen` endpoints are kept for backward
# compat (bottom-nav badge). The new ring UI uses `/unread-ring` which
# returns the segmented list of recent items.

# How many recent items to materialise in the ring (max). More than this
# collapses to a compact "9+" indicator on the frontend.
_RING_MAX = 9
# How many additional "already-seen" items we include so the ring also
# shows the WhatsApp-style gray tail (consumed items). Keep this small
# so the ring never looks cluttered.
_RING_SEEN_TAIL = 0  # we show ONLY unread + the current view transitions


@public.get("/marketplace/unread-count")
async def marketplace_unread_count(request: Request, user=Depends(get_current_user)):
    """Return how many approved listings the user hasn't individually
    consulted yet (v27ao — per-item tracking, not just a timestamp).

    Owned listings are excluded. Expired items are excluded.
    """
    db = request.app.state.db
    if not await feature_enabled(db, "marketplace"):
        return {"unread": 0}
    # Collect all approved listings not owned by caller.
    cursor = db.marketplace_listings.find(
        {"status": "approved", "seller_id": {"$ne": user["id"]}},
        {"id": 1},
    )
    ids = [doc["id"] async for doc in cursor]
    if not ids:
        return {"unread": 0}
    # Collect the listings this user has already consulted individually.
    seen_cur = db.marketplace_views.find(
        {"user_id": user["id"], "listing_id": {"$in": ids}},
        {"listing_id": 1},
    )
    seen_set = {d["listing_id"] async for d in seen_cur}
    unread = sum(1 for i in ids if i not in seen_set)
    return {"unread": int(unread)}


@public.get("/marketplace/unread-ring")
async def marketplace_unread_ring(request: Request, user=Depends(get_current_user)):
    """v27ao — per-item seen status for the WhatsApp-style ring on the
    dashboard Marketplace card.

    Response :
        unread_count : total number of unread approved listings
        segments     : up to `_RING_MAX` recent items, each
                       {"id": str, "seen": bool, "approved_at": iso}
                       ordered by `approved_at` desc. The frontend uses
                       these to render the segmented ring.
        has_more     : true when `unread_count > _RING_MAX` → frontend
                       shows the compact "9+" ring variant.
    """
    db = request.app.state.db
    if not await feature_enabled(db, "marketplace"):
        return {"unread_count": 0, "segments": [], "has_more": False}
    # Fetch the latest approved listings not owned by caller.
    recent_cur = db.marketplace_listings.find(
        {"status": "approved", "seller_id": {"$ne": user["id"]}},
        {"id": 1, "approved_at": 1},
    ).sort("approved_at", -1).limit(_RING_MAX + 1)
    recent = [d async for d in recent_cur]
    if not recent:
        return {"unread_count": 0, "segments": [], "has_more": False}
    # Fetch which of these the user has already consulted.
    rec_ids = [d["id"] for d in recent]
    seen_cur = db.marketplace_views.find(
        {"user_id": user["id"], "listing_id": {"$in": rec_ids}},
        {"listing_id": 1},
    )
    seen_set = {d["listing_id"] async for d in seen_cur}

    # Also compute global unread count across all approved listings.
    all_ids_cur = db.marketplace_listings.find(
        {"status": "approved", "seller_id": {"$ne": user["id"]}}, {"id": 1},
    )
    all_ids = [d["id"] async for d in all_ids_cur]
    all_seen_cur = db.marketplace_views.find(
        {"user_id": user["id"], "listing_id": {"$in": all_ids}}, {"listing_id": 1},
    )
    all_seen = {d["listing_id"] async for d in all_seen_cur}
    unread_total = sum(1 for i in all_ids if i not in all_seen)

    has_more = unread_total > _RING_MAX
    segments = []
    for d in recent[:_RING_MAX]:
        ts = d.get("approved_at")
        segments.append({
            "id": d["id"],
            "seen": d["id"] in seen_set,
            "approved_at": ts.astimezone(timezone.utc).isoformat() if isinstance(ts, datetime) else None,
        })
    return {
        "unread_count": int(unread_total),
        "segments": segments,
        "has_more": bool(has_more),
    }


@public.post("/marketplace/mark-seen")
async def marketplace_mark_seen(request: Request, user=Depends(get_current_user)):
    """v27ao — kept for backward compat with the bottom-nav badge.

    Marks EVERY currently-approved listing as individually seen by the
    caller (idempotent upsert). After this call `/unread-count` and
    `/unread-ring` both return 0.
    """
    db = request.app.state.db
    now = datetime.now(timezone.utc)
    # Keep the legacy timestamp for anyone still reading it.
    await db.users.update_one(
        {"id": user["id"]},
        {"$set": {"last_marketplace_seen_at": now}},
    )
    # Upsert a view row for every approved listing not owned by the user.
    cur = db.marketplace_listings.find(
        {"status": "approved", "seller_id": {"$ne": user["id"]}}, {"id": 1},
    )
    async for doc in cur:
        await db.marketplace_views.update_one(
            {"user_id": user["id"], "listing_id": doc["id"]},
            {"$setOnInsert": {"user_id": user["id"], "listing_id": doc["id"], "seen_at": now}},
            upsert=True,
        )
    return {"ok": True, "at": now.isoformat()}


@public.post("/marketplace/{listing_id}/mark-seen")
async def marketplace_mark_listing_seen(
    listing_id: str, request: Request, user=Depends(get_current_user),
):
    """v27ao — mark ONE specific listing as consulted by this user.

    Fires when the user actually views the listing (card impression in the
    feed, open-detail, etc.). Idempotent — repeated calls update nothing.
    Returns the refreshed unread count so the UI can decrement its badge
    in a single round-trip.
    """
    db = request.app.state.db
    l = await db.marketplace_listings.find_one({"id": listing_id}, {"id": 1, "seller_id": 1})
    if not l:
        raise HTTPException(404, "Annonce introuvable.")
    # Owner viewing their own listing : no-op (not counted anyway).
    if l.get("seller_id") == user["id"]:
        return {"ok": True, "unread": 0, "owned": True}
    now = datetime.now(timezone.utc)
    await db.marketplace_views.update_one(
        {"user_id": user["id"], "listing_id": listing_id},
        {"$setOnInsert": {"user_id": user["id"], "listing_id": listing_id, "seen_at": now}},
        upsert=True,
    )
    # Recompute unread count (cheap — a few hundred listings max).
    cursor = db.marketplace_listings.find(
        {"status": "approved", "seller_id": {"$ne": user["id"]}}, {"id": 1},
    )
    ids = [d["id"] async for d in cursor]
    seen_cur = db.marketplace_views.find(
        {"user_id": user["id"], "listing_id": {"$in": ids}}, {"listing_id": 1},
    )
    seen_set = {d["listing_id"] async for d in seen_cur}
    unread = sum(1 for i in ids if i not in seen_set)
    return {"ok": True, "unread": int(unread), "listing_id": listing_id}


@public.get("/marketplace/mine")
async def my_listings(request: Request, user=Depends(get_current_user)):
    db = request.app.state.db
    items = []
    async for l in db.marketplace_listings.find({"seller_id": user["id"]}).sort("created_at", -1):
        items.append(_serialize(l))
    return {"items": items}


@public.get("/marketplace/{listing_id}")
async def get_listing(listing_id: str, request: Request, user=Depends(get_current_user)):
    db = request.app.state.db
    l = await db.marketplace_listings.find_one({"id": listing_id})
    if not l:
        raise HTTPException(404, "Annonce introuvable.")
    if l["status"] != "approved":
        # Sellers can still see their own
        if l["seller_id"] != user["id"] and (user.get("role") or "") != "admin":
            raise HTTPException(404, "Annonce indisponible.")
    return _serialize(l)


@public.post("/marketplace/{listing_id}/view")
async def register_view(listing_id: str, request: Request, user=Depends(get_current_user)):
    db = request.app.state.db
    await db.marketplace_listings.update_one(
        {"id": listing_id, "status": "approved", "viewers": {"$ne": user["id"]}},
        {"$addToSet": {"viewers": user["id"]}, "$inc": {"views": 1}},
    )
    return {"ok": True}


@public.post("/marketplace/{listing_id}/review")
async def add_review(listing_id: str, data: Review, request: Request, user=Depends(get_current_user)):
    db = request.app.state.db
    l = await db.marketplace_listings.find_one({"id": listing_id, "status": "approved"})
    if not l:
        raise HTTPException(404, "Annonce introuvable.")
    if l["seller_id"] == user["id"]:
        raise HTTPException(400, "Vous ne pouvez pas noter votre propre annonce.")
    if any((r.get("user_id") == user["id"]) for r in (l.get("reviews") or [])):
        raise HTTPException(400, "Vous avez déjà laissé un avis.")
    review = {
        "id": str(uuid.uuid4()),
        "user_id": user["id"],
        "username": user.get("username"),
        "rating": data.rating,
        "comment": data.comment,
        "at": datetime.now(timezone.utc),
    }
    await db.marketplace_listings.update_one({"id": listing_id}, {"$push": {"reviews": review}})
    review["at"] = review["at"].isoformat()
    return {"review": review}


# ---------- ADMIN ----------
@admin.get("/marketplace/config")
async def admin_cfg(request: Request):
    return await _config(request.app.state.db)


@admin.put("/marketplace/config")
async def admin_set_cfg(data: ConfigUpdate, request: Request):
    db = request.app.state.db
    await db.marketplace_config.update_one(
        {"key": "singleton"},
        {"$set": {"key": "singleton", "duration_days": data.duration_days, "enabled": data.enabled}},
        upsert=True,
    )
    return await _config(db)


@admin.get("/marketplace")
async def admin_list(request: Request, status: Optional[str] = None):
    db = request.app.state.db
    q: dict = {}
    if status:
        q["status"] = status
    items = []
    async for l in db.marketplace_listings.find(q).sort("created_at", -1).limit(500):
        items.append(_serialize(l))
    return {"items": items}


@admin.post("/marketplace/{listing_id}/approve")
async def admin_approve(listing_id: str, request: Request, user=Depends(get_current_user)):
    db = request.app.state.db
    l = await db.marketplace_listings.find_one({"id": listing_id})
    if not l:
        raise HTTPException(404, "Annonce introuvable.")
    if l["status"] != "pending_admin_review":
        raise HTTPException(400, "Cette annonce n'est pas en attente.")
    c = await _config(db)
    now = datetime.now(timezone.utc)
    await db.marketplace_listings.update_one(
        {"id": listing_id},
        {"$set": {
            "status": "approved",
            "approved_at": now,
            "expires_at": now + timedelta(days=c["duration_days"]),
            "admin_reviewed_by": user["id"],
        }},
    )
    # 🔔 Push notification for every user who opted-in (activated or not —
    # spec 2026-02 point 4). Skip the listing owner.
    try:
        from push_helper import push_to_all_registered
        listing = await db.marketplace_listings.find_one({"id": listing_id})
        title_preview = (listing or {}).get("title") or (listing or {}).get("name") or ""
        title_preview = title_preview[:60].strip() or "Nouvel article"
        await push_to_all_registered(
            db,
            title="🛍️ Nouveau produit disponible !",
            body=f"{title_preview} — Découvrez-le sur le Marketplace.",
            link=f"/(app)/marketplace?listing_id={listing_id}",
            data={"kind": "marketplace_approved", "listing_id": listing_id},
            tag=f"mk-approved-{listing_id}",
            exclude_user_id=(listing or {}).get("user_id"),
        )
    except Exception:
        pass
    return _serialize(await db.marketplace_listings.find_one({"id": listing_id}))


@admin.post("/marketplace/{listing_id}/reject")
async def admin_reject(listing_id: str, request: Request, user=Depends(get_current_user)):
    db = request.app.state.db
    r = await db.marketplace_listings.update_one(
        {"id": listing_id, "status": "pending_admin_review"},
        {"$set": {"status": "rejected", "admin_reviewed_by": user["id"]}},
    )
    if r.matched_count == 0:
        raise HTTPException(404, "Annonce introuvable ou déjà traitée.")
    return {"ok": True}


@admin.delete("/marketplace/{listing_id}")
async def admin_delete(listing_id: str, request: Request):
    db = request.app.state.db
    r = await db.marketplace_listings.delete_one({"id": listing_id})
    if r.deleted_count == 0:
        raise HTTPException(404, "Annonce introuvable.")
    return {"ok": True}
