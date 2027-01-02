"""SPILIVERE FastAPI backend - main entrypoint."""
from __future__ import annotations
import asyncio
import mimetypes
import os
import re
import logging
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timezone, timedelta
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from pathlib import Path
from typing import Optional, List
from zoneinfo import ZoneInfo

from dotenv import load_dotenv
from fastapi import FastAPI, APIRouter, Depends, HTTPException, Request, status, Query, UploadFile, File
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from motor.motor_asyncio import AsyncIOMotorClient
from pydantic import BaseModel, Field
from cors_policy import cors_origins

ROOT_DIR = Path(__file__).parent
load_dotenv(ROOT_DIR / ".env")

# Hostinger mounts this configured directory to its persistent Docker volume.
# The local path remains the development/preview fallback.
from upload_paths import UPLOADS_DIR  # noqa: E402

UPLOADS_DIR.mkdir(parents=True, exist_ok=True)

# Whitelisted file extensions per type (lowercase)
ALLOWED_IMAGE_EXT = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".svg"}
ALLOWED_VIDEO_EXT = {".mp4", ".mov", ".webm", ".m4v"}
ALLOWED_AUDIO_EXT = {".mp3", ".wav", ".m4a", ".ogg", ".aac"}
ALLOWED_DOC_EXT = {".pdf"}
ALLOWED_APP_EXT = {".apk"}
ALLOWED_UPLOAD_EXT = ALLOWED_IMAGE_EXT | ALLOWED_VIDEO_EXT | ALLOWED_AUDIO_EXT | ALLOWED_DOC_EXT | ALLOWED_APP_EXT

from auth import (  # noqa: E402
    hash_password, verify_password, create_access_token, create_pwd_confirm_token,
    get_current_user, require_admin, require_pwd_confirm,
)
from admin_two_factor import (  # noqa: E402
    router as admin_two_factor_router,
    require_admin_operation,
    record_admin_operation_change,
)
from levels import LEVELS, LEVELS_BY_NUM, COUNTRIES, OPERATORS_BY_COUNTRY  # noqa: E402


def _mobile_activation_amount(currency: str = "XOF") -> float:
    """v20 (2026-02-14) — mobile-money Level 1 activation fee.

    Bumped from 2 500 to 2 650 FCFA per product owner request. Crypto
    (5 USDT ≈ 2 500 FCFA) still reads `LEVELS_BY_NUM[1]["price"]` so
    the canonical matrix / commission math (invites=2, commission=2 000,
    upgrade_reserve=1 000) stays untouched. Only the entry fee grows —
    the extra 150 FCFA goes to the platform.
    """
    try:
        from ashtec_activation import ACTIVATION_AMOUNT_BY_CURRENCY  # type: ignore
        amt = ACTIVATION_AMOUNT_BY_CURRENCY.get((currency or "XOF").upper())
        if amt:
            return float(amt)
    except Exception:
        pass
    return 2650.0
from matrix import activate_level, try_auto_upgrade  # noqa: E402
from models import (  # noqa: E402
    RegisterIn, LoginIn, TokenOut, ChangePasswordIn, ConfirmPasswordIn,
    ActivationRequestIn, WalletIn, WithdrawalIn, AnnouncementIn, ChannelIn,
    UpdateProfileIn, AdminUserActionIn,
)
from finance_tracking import (
    credit_profit_balance,
    debit_profit_balance,
    restore_profit_balance,
    TRACKING_VERSION,
)

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
log = logging.getLogger("spilivere")


@asynccontextmanager
async def lifespan(app: FastAPI):
    client = AsyncIOMotorClient(os.environ["MONGO_URL"])
    db = client[os.environ.get("DB_NAME", "spilivere")]
    app.state.mongo = client
    app.state.db = db
    from ads import initialize_reactor_reward_indexes
    await initialize_reactor_reward_indexes(db)
    # Community messenger owns separate collections; support retention never touches them.
    from messenger_core import initialize as initialize_messenger
    await initialize_messenger(db)
    from identity_core import initialize as initialize_identity
    await initialize_identity(db)
    from marketplace import initialize as initialize_marketplace
    await initialize_marketplace(db)
    from wallet_finance import initialize as initialize_wallet_finance
    await initialize_wallet_finance(db)
    # Bind DB to modules that need it for observability (BizTransPay API logs).
    try:
        from biztranspay import _bind_db as _biztranspay_bind_db
        _biztranspay_bind_db(db)
    except Exception:
        pass
    # v27aj — minimalist app versioning: ensure defaults exist.
    try:
        from app_versions import auto_sync_from_frontend_version  # noqa: WPS433
        res = await auto_sync_from_frontend_version(db)
        log.info("app_version auto-sync result: %s", res)
    except Exception as _e:
        log.warning("app_version auto-sync skipped: %s", _e)
    await db.users.create_index("email", unique=True)
    await db.users.create_index("username", unique=True)
    await db.users.create_index("sponsor_id")
    await db.users.create_index("status")
    # Every signed-in request looks its member up by "id".
    await db.users.create_index("id")
    for collection, keys in (
        (db.notifications, [("user_id", 1), ("read", 1)]),
        (db.commissions, [("user_id", 1), ("created_at", -1)]),
        (db.ads_reactor_rewards, [("user_id", 1), ("created_at", -1)]),
        (db.mission_completions, [("user_id", 1), ("completed_at", -1)]),
    ):
        try:
            await collection.create_index(keys)
        except Exception as exc:  # an index only speeds up reads
            logging.getLogger("startup").warning("index not created: %s", type(exc).__name__)
    from promoter_salary import initialize_indexes
    await initialize_indexes(db)
    await db.admin_mfa.create_index("user_id", unique=True)
    from db_indexes import ensure_speed_indexes
    await ensure_speed_indexes(db)
    # Ask the payout provider now so that no member waits for it.
    from biztranspay import crypto_payout_status_for_display
    payout_warmup = asyncio.create_task(crypto_payout_status_for_display(db))
    payout_warmup.add_done_callback(lambda task: task.cancelled() or task.exception())
    # v27ao (2026-03-04) — per-user per-listing seen tracking for the
    # WhatsApp-style Marketplace ring. Unique on (user_id, listing_id)
    # so repeated POSTs are naturally idempotent.
    try:
        await db.marketplace_views.create_index(
            [("user_id", 1), ("listing_id", 1)], unique=True,
            name="mk_views_user_listing_unique",
        )
    except Exception as _e:
        log.warning("marketplace_views index skipped: %s", _e)
    await db.matrix_placements.create_index([("level", 1), ("parent_id", 1)])
    await db.matrix_placements.create_index([("user_id", 1), ("level", 1)], unique=True)
    await db.matrix_placements.create_index([("parent_id", 1), ("is_spillover", 1)])
    await db.matrix_placements.create_index("sponsor_id")
    await db.commissions.create_index("user_id")
    await db.withdrawals.create_index("user_id")
    try:
        await db.withdrawals.create_index(
            [("user_id", 1), ("client_request_id", 1)],
            unique=True,
            partialFilterExpression={"client_request_id": {"$exists": True}},
            name="crypto_withdrawal_request_unique",
        )
    except Exception as _idx_e:
        log.warning("crypto withdrawal idempotency index skipped: %s", _idx_e)
    await db.activations.create_index("user_id")
    await db.payments.create_index("user_id")
    # v27l (Phase 4) — idempotency: reference must be globally unique across
    # ALL payments (activations, ads, missions, marketplace). Prevents
    # double-credit/double-activation from webhook replays or concurrent
    # dispatchers hitting the same reference. Named separately so it can
    # coexist with the legacy non-unique `reference_1` index if present.
    try:
        await db.payments.create_index("reference", unique=True, name="reference_unique")
    except Exception as _idx_e:
        # Legacy `reference_1` (non-unique) still around — best-effort drop
        # + recreate. If drop fails we keep going without the constraint.
        try:
            await db.payments.drop_index("reference_1")
            await db.payments.create_index("reference", unique=True, name="reference_unique")
        except Exception:
            log.warning("payments.reference unique index skipped: %s", _idx_e)
    await db.payments.create_index("transaction_id")
    await db.payments.create_index("moneyfusion_active_key", unique=True, sparse=True)
    await db.payments.create_index(
        [("provider", 1), ("provider_token", 1)], unique=True,
        partialFilterExpression={"provider": "moneyfusion", "provider_token": {"$type": "string"}},
        name="moneyfusion_token_unique",
    )
    # FCM push tokens — one row per (user_id, device_id)
    await db.push_tokens.create_index([("user_id", 1), ("device_id", 1)], unique=True)
    await db.push_tokens.create_index("token")
    await db.moneyfusion_payouts.create_index("wd_id", unique=True)
    await db.moneyfusion_payouts.create_index("tokenPay", unique=True, sparse=True)
    # v27i (2026-02-20) — Normalized payment provider registry (Phase 1).
    # Idempotently mirrors the flat config into normalized collections so
    # the future PaymentProviderRouter (Phase 2) can consume them.
    try:
        from payment_providers import sync_providers as _sync_pp
        await _sync_pp(db)
    except Exception as _e:
        log.warning(f"payment_providers sync failed at boot: {_e}")
    # Seed the bootstrap administrator once; preserve existing password
    # changes across restarts.
    from admin_bootstrap import ensure_bootstrap_admin
    await ensure_bootstrap_admin(db, os.environ)
    log.info("Bootstrap administrator ready")
    # Init Emergent Object Storage session once at startup. The persistent
    # Docker upload volume remains available if this optional mirror is off.
    try:
        import object_storage as _obj  # noqa: WPS433
        if _obj.is_enabled():
            _obj._ensure_key()  # noqa: SLF001
            log.info("Object storage initialised")
        else:
            log.warning("EMERGENT_LLM_KEY not set — object storage disabled")
    except Exception as _e:
        log.warning(f"Object storage init failed: {_e}")
    # Seed feature flags (idempotent — new keys ship disabled by default).
    try:
        from feature_flags import ensure_default_flags as _seed_flags  # noqa: WPS433
        await _seed_flags(db)
        log.info("Feature flags seeded")
    except Exception as _e:
        log.warning(f"Feature flags seed failed: {_e}")
    # Launch chat retention background worker. It sleeps 30 min between passes
    # and permanently removes messages older than the admin-configured window.
    retention_task = None
    moneyfusion_payout_task = None
    announcement_push_task = None
    try:
        from chat import start_retention_worker as _start_retention  # noqa: WPS433
        retention_task = asyncio.create_task(_start_retention(db))
        log.info("Chat retention worker scheduled")
    except Exception as _e:
        log.warning("Chat retention worker failed to start: %s", _e)
    # A failure importing an optional feature must not disable payment polling.
    try:
        asyncio.create_task(_automatic_payment_reconciliation_loop(db))
    except Exception as _e:
        log.warning("Automatic payment reconciliation failed to start: %s", _e)
    try:
        from biztranspay import polling_loop as _btp_poll
        asyncio.create_task(_btp_poll(db))
        log.info("Biz-transPay polling worker scheduled (4-sec interval)")
    except Exception as _btp_e:
        log.warning("Biz-transPay polling worker failed to start: %s", _btp_e)
    try:
        from moneyfusion import payout_polling_loop as _mf_payout_poll
        moneyfusion_payout_task = asyncio.create_task(_mf_payout_poll(db))
        log.info("MoneyFusion payout polling worker scheduled (30-sec interval)")
    except Exception as _mf_e:
        log.warning("MoneyFusion payout polling worker failed to start: %s", _mf_e)
    try:
        from missions import mission_window_watcher as _mission_watch
        asyncio.create_task(_mission_watch(db))
        log.info("Mission window watcher scheduled (60-sec interval)")
    except Exception as _mw_e:
        log.warning("Mission window watcher failed to start: %s", _mw_e)
    try:
        from special_tasks import special_task_notify_watcher as _st_watch
        asyncio.create_task(_st_watch(db))
        log.info("Special task watcher scheduled (20-sec interval)")
    except Exception as _st_e:
        log.warning("Special task watcher failed to start: %s", _st_e)
    try:
        from official_news_notifications import (
            announcement_push_watcher,
            initialize_announcement_push_notifications,
        )
        await initialize_announcement_push_notifications(db)
        announcement_push_task = asyncio.create_task(announcement_push_watcher(db))
        log.info("Official announcement push watcher scheduled")
    except Exception as _announcement_push_error:
        log.warning("Official announcement push watcher failed to start: %s", _announcement_push_error)
    from messenger_delivery import delivery_worker
    messenger_delivery_task = asyncio.create_task(delivery_worker(db))
    from messenger_files import file_retention_worker
    messenger_file_retention_task = asyncio.create_task(file_retention_worker(db))
    yield
    messenger_delivery_task.cancel()
    messenger_file_retention_task.cancel()
    if announcement_push_task:
        announcement_push_task.cancel()
        try:
            await announcement_push_task
        except asyncio.CancelledError:
            pass
    if moneyfusion_payout_task:
        moneyfusion_payout_task.cancel()
        try:
            await moneyfusion_payout_task
        except asyncio.CancelledError:
            pass
    try:
        await messenger_delivery_task
    except asyncio.CancelledError:
        pass
    try:
        await messenger_file_retention_task
    except asyncio.CancelledError:
        pass
    if retention_task:
        retention_task.cancel()
        try:
            await retention_task
        except Exception:
            pass
    client.close()


app = FastAPI(lifespan=lifespan, title="SPILIVERE API")

# Serve uploaded media at /api/uploads/<file>. Hostinger's UPLOADS_DIR points
# at the persistent Docker volume; object storage is an optional mirror, and
# the old local directory remains a migration-period fallback. Returning a
# clear French error message (410 Gone) helps admins identify missing files.
from fastapi import APIRouter as _UploadsRouter  # noqa: E402
from fastapi.responses import FileResponse as _FileResponse, Response  # noqa: E402
import object_storage as _obj_storage  # noqa: E402
from upload_delivery import serve_uploaded_file  # noqa: E402

_uploads_api = _UploadsRouter()


@_uploads_api.get("/api/uploads/{filename}")
async def _serve_upload(filename: str, request: Request):
    db = request.app.state.db
    if Path(filename).name == filename:
        # Server-imported training videos must only be read through the
        # short-lived, range-enabled ticket route.
        if Path(filename).suffix.lower() in ALLOWED_VIDEO_EXT:
            address = {"$regex": re.escape(f"/api/uploads/{filename}") + r"(?:\?.*)?$"}
            training_video = await db.formations.find_one(
                {"$or": [{"video_url": address}, {"parts.video_url": address}]},
                {"_id": 1},
            )
            if training_video:
                raise HTTPException(403, "Utilisez le lecteur sécurisé de la formation.")

        local_path = Path(UPLOADS_DIR) / filename
        if filename.startswith("media-") and local_path.is_file():
            return _FileResponse(
                local_path,
                media_type=mimetypes.guess_type(filename)[0],
                headers={
                    "Cache-Control": "public, max-age=31536000, immutable",
                    "X-Content-Type-Options": "nosniff",
                },
            )

    return serve_uploaded_file(filename, UPLOADS_DIR, _obj_storage)


app.include_router(_uploads_api)

app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_origins(),
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

api = APIRouter(prefix="/api")


# ============ PUBLIC ============

@api.get("/")
async def root():
    return {"app": "SPILIVERE", "ok": True}


@api.get("/config")
async def get_config():
    return {
        "levels": LEVELS,
        "countries": COUNTRIES,
        "operators_by_country": OPERATORS_BY_COUNTRY,
    }


@api.get("/sponsor/{username}")
async def get_sponsor(username: str, request: Request):
    db = request.app.state.db
    sp = await db.users.find_one({"username": username}, {"_id": 0, "username": 1, "id": 1, "max_level": 1})
    if not sp:
        raise HTTPException(404, "Vendeur introuvable.")
    return sp


# ============ AUTH ============

@api.post("/auth/register", response_model=TokenOut)
async def register(data: RegisterIn, request: Request):
    from identity import register_account
    return await register_account(data, request)


@api.post("/auth/login", response_model=TokenOut)
async def login(data: LoginIn, request: Request):
    from account_login import login_account
    return await login_account(data, request)


@api.get("/auth/me")
async def me(user=Depends(get_current_user)):
    """Return the current authenticated user, fresh from the DB.

    Strong no-cache headers so no browser / service worker / CDN edge
    can serve a stale snapshot right after an activation write — the
    layout guard reads `max_level` from this response and any staleness
    bounces the user back to /pay (bug fix 2026-09-07).
    """
    from fastapi.responses import JSONResponse
    from fastapi.encoders import jsonable_encoder as _jenc
    public_user = dict(user)
    public_user.pop("promoter_salary_activation_snapshot", None)
    public_user.pop("promoter_salary_program_history", None)
    return JSONResponse(
        content=_jenc(public_user),
        headers={
            "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
            "Pragma": "no-cache",
            "Expires": "0",
        },
    )


@api.post("/auth/change-password")
async def change_password(data: ChangePasswordIn, request: Request, user=Depends(get_current_user)):
    if data.new_password != data.new_password_confirm:
        raise HTTPException(400, "Les nouveaux mots de passe ne correspondent pas.")
    db = request.app.state.db
    full = await db.users.find_one({"id": user["id"]})
    if not verify_password(data.current_password, full["password_hash"]):
        raise HTTPException(400, "Mot de passe actuel incorrect.")
    await db.users.update_one({"id": user["id"]}, {"$set": {"password_hash": hash_password(data.new_password)}})
    return {"ok": True}


# ─── Photo de profil (v12) ──────────────────────────────────────────────
# Stockage base64 dans le document utilisateur — simple, atomique, aucune
# dépendance externe. Le client réduit la résolution avant l’envoi.

class ProfilePhotoIn(BaseModel):
    data: str  # data:image/{jpeg,png,webp};base64,<...>


@api.post("/me/profile-photo")
async def upload_profile_photo(payload: ProfilePhotoIn, request: Request,
                               user=Depends(get_current_user)):
    """Upload / remplace la photo de profil de l'utilisateur.

    Accepte un data-URI base64 (`data:image/jpeg;base64,...`). Valide le
    mime-type et l’encodage, puis écrase l'ancienne photo.
    """
    raw = (payload.data or "").strip()
    if not raw.startswith("data:image/"):
        raise HTTPException(400, "Format d'image invalide (data-URI attendu).")
    try:
        header, b64 = raw.split(",", 1)
    except ValueError:
        raise HTTPException(400, "Data-URI mal formé.")
    mime = header.split(";")[0].removeprefix("data:")
    if mime not in {"image/jpeg", "image/png", "image/webp"}:
        raise HTTPException(400, f"Type d'image non supporté : {mime}. Utilisez JPEG/PNG/WEBP.")
    import base64 as _b64
    try:
        _b64.b64decode(b64, validate=True)
    except Exception:
        raise HTTPException(400, "Base64 invalide.")
    db = request.app.state.db
    await db.users.update_one(
        {"id": user["id"]},
        {"$set": {"profile_photo": raw,
                  "profile_photo_updated_at": datetime.now(timezone.utc)}},
    )
    return {"ok": True, "profile_photo": raw}


@api.delete("/me/profile-photo")
async def delete_profile_photo(request: Request, user=Depends(get_current_user)):
    """Supprime la photo de profil — revient à l'avatar générique."""
    db = request.app.state.db
    await db.users.update_one(
        {"id": user["id"]},
        {"$unset": {"profile_photo": "", "profile_photo_updated_at": ""}},
    )
    return {"ok": True}


@api.post("/auth/confirm-password")
async def confirm_password(data: ConfirmPasswordIn, request: Request, user=Depends(get_current_user)):
    db = request.app.state.db
    full = await db.users.find_one({"id": user["id"]})
    if not verify_password(data.password, full["password_hash"]):
        raise HTTPException(400, "Mot de passe incorrect.")
    return {"confirm_token": create_pwd_confirm_token(user["id"], auth_version=user.get("auth_version", 0)), "expires_in_minutes": 10}


@api.post("/auth/update-profile")
async def update_profile(data: UpdateProfileIn, request: Request, user=Depends(get_current_user)):
    # Kept as a clear rejection for older app versions. Email and phone
    # changes now require the purpose-specific profile-security OTP flows.
    raise HTTPException(
        400,
        "Utilisez les vérifications par code pour modifier votre e-mail ou votre téléphone.",
    )


from pydantic import BaseModel as _LangBaseModel  # noqa: E402


class LanguageIn(_LangBaseModel):
    language: str  # "fr" | "en"


@api.put("/auth/language")
async def update_language(data: LanguageIn, request: Request, user=Depends(get_current_user)):
    """Persist the user's preferred UI language. Allowed: 'fr' or 'en'."""
    lang = (data.language or "").strip().lower()
    if lang not in ("fr", "en"):
        raise HTTPException(400, "Langue non supportée. Utilisez 'fr' ou 'en'.")
    db = request.app.state.db
    await db.users.update_one({"id": user["id"]}, {"$set": {"preferred_language": lang}})
    return {"ok": True, "preferred_language": lang}


# ============ ACTIVATIONS ============

@api.post("/activations/request")
async def request_activation(data: ActivationRequestIn, request: Request, user=Depends(require_pwd_confirm)):
    db = request.app.state.db
    if data.level < 1 or data.level > 12:
        raise HTTPException(400, "Niveau invalide.")
    if data.level >= 2:
        from matrix import PAID_LEVELS_STOPPED
        raise HTTPException(400, PAID_LEVELS_STOPPED)
    expected = user.get("max_level", 0) + 1
    if data.level != expected:
        raise HTTPException(400, f"Vous devez d'abord activer le niveau {expected}.")
    # for level >= 2, must have enough upgrade balance: try auto-activate directly
    if data.level >= 2:
        try:
            await activate_level(db, user["id"], data.level, source="manual")
        except ValueError as e:
            raise HTTPException(400, str(e))
        refreshed = await db.users.find_one({"id": user["id"]}, {"_id": 0, "password_hash": 0})
        return {"status": "activated", "user": refreshed}
    # Level 1: create pending activation request (admin validates)
    act_id = str(uuid.uuid4())
    await db.activations.insert_one({
        "id": act_id,
        "user_id": user["id"],
        "username": user["username"],
        "email": user["email"],
        "level": data.level,
        "amount": LEVELS_BY_NUM[data.level]["price"],
        "payment_method": data.payment_method,
        "operator": data.operator,
        "payment_phone": data.payment_phone,
        "transaction_ref": data.transaction_ref,
        "status": "pending",
        "created_at": datetime.now(timezone.utc),
    })
    return {"status": "pending", "activation_id": act_id}


@api.get("/activations/mine")
async def my_activations(request: Request, user=Depends(get_current_user)):
    db = request.app.state.db
    items = await db.activations.find({"user_id": user["id"]}, {"_id": 0}).sort("created_at", -1).to_list(100)
    return items


# ============ MATRIX + TEAM ============

@api.get("/matrix/tree")
async def matrix_tree(request: Request, level: int = 1, user=Depends(get_current_user)):
    db = request.app.state.db
    # BFS down 4 layers under user — batched user lookups (avoids N+1).
    layers = []
    current = [user["id"]]
    for depth in range(4):
        children_layer = []
        if current:
            kids = await db.matrix_placements.find(
                {"level": level, "parent_id": {"$in": current}}, {"_id": 0}
            ).to_list(20 * len(current))
            uids = [k["user_id"] for k in kids]
            users_by_id: dict[str, dict] = {}
            if uids:
                async for u in db.users.find(
                    {"id": {"$in": uids}},
                    {"_id": 0, "username": 1, "max_level": 1, "status": 1, "created_at": 1, "id": 1},
                ):
                    users_by_id[u["id"]] = u
            for k in kids:
                u = users_by_id.get(k["user_id"])
                if u:
                    k["user"] = u
                children_layer.append(k)
        layers.append(children_layer)
        current = [c["user_id"] for c in children_layer]
        if not current:
            break
    return {"root": user, "layers": layers, "level": level}


@api.get("/team/levels")
async def team_levels_view(request: Request, user=Depends(get_current_user)):
    from team_levels import team_by_level
    return {"levels": await team_by_level(request.app.state.db, user["id"])}


@api.get("/team/search")
async def team_search(
    request: Request,
    q: str = Query("", max_length=120),
    user=Depends(get_current_user),
):
    from team_levels import search_team
    return {"members": await search_team(request.app.state.db, user["id"], q)}


@api.get("/team/details")
async def team_details(
    request: Request,
    level: int = 1,
    search: Optional[str] = None,
    sort: str = "newest",
    user=Depends(get_current_user),
):
    db = request.app.state.db
    # BFS all descendants at given level — batched per depth (avoids N+1).
    frontier = [user["id"]]
    visited = {user["id"]}
    member_ids: list[str] = []
    while frontier:
        rows = await db.matrix_placements.find(
            {"level": level, "parent_id": {"$in": frontier}}, {"_id": 0, "user_id": 1}
        ).to_list(2000 * len(frontier))
        next_frontier: list[str] = []
        for r in rows:
            uid = r["user_id"]
            if uid in visited:
                continue
            visited.add(uid)
            member_ids.append(uid)
            next_frontier.append(uid)
        frontier = next_frontier
    if not member_ids:
        return []
    q = {"id": {"$in": member_ids}}
    if search:
        q["$or"] = [
            {"username": {"$regex": search, "$options": "i"}},
        ]
    cursor = db.users.find(q, {"_id": 0, "password_hash": 0})
    order = -1 if sort == "newest" else 1
    cursor = cursor.sort("created_at", order)
    members = await cursor.to_list(5000)
    from team_levels import public_member
    return [public_member(member) for member in members]


@api.get("/team/tree")
async def team_tree(request: Request, max_depth: int = 4, user=Depends(get_current_user)):
    """Return the binary matrix tree (level 1 placements) rooted at the current user.

    Walks down `matrix_placements` where level=1, parent_id chain starts from user.
    Returns a nested structure: { user: {...}, left: ..., right: ..., children: [...] }.
    Depth is capped by `max_depth` to keep payload small (default 4 → up to 30 nodes).
    """
    db = request.app.state.db

    # Pre-fetch ALL placements & users in the sub-tree via BFS to avoid N+1.
    placements_by_parent: dict[str, list[dict]] = {}
    frontier = [user["id"]]
    all_user_ids: set[str] = set()
    for _ in range(max_depth):
        if not frontier:
            break
        rows = await db.matrix_placements.find(
            {"level": 1, "parent_id": {"$in": frontier}},
            {"_id": 0, "parent_id": 1, "user_id": 1, "leg": 1, "is_spillover": 1},
        ).to_list(4 * len(frontier))
        next_frontier: list[str] = []
        for r in rows:
            placements_by_parent.setdefault(r["parent_id"], []).append(r)
            uid = r["user_id"]
            if uid not in all_user_ids:
                all_user_ids.add(uid)
                next_frontier.append(uid)
        frontier = next_frontier

    users_by_id: dict[str, dict] = {}
    if all_user_ids:
        async for u in db.users.find(
            {"id": {"$in": list(all_user_ids)}},
            {"_id": 0, "id": 1, "username": 1, "status": 1, "max_level": 1, "created_at": 1},
        ):
            users_by_id[u["id"]] = u

    def build(node_id: str, depth: int) -> Optional[dict]:
        if depth > max_depth:
            return None
        kids = placements_by_parent.get(node_id, [])
        children: dict = {}
        for k in kids:
            child_doc = users_by_id.get(k["user_id"])
            if not child_doc:
                continue
            child_doc = dict(child_doc)
            child_doc["is_spillover"] = bool(k.get("is_spillover"))
            child_doc["children"] = build(k["user_id"], depth + 1)
            children[k.get("leg") or "left"] = child_doc
        return children if children else None

    root_user = {
        "id": user["id"], "username": user.get("username"),
        "status": user.get("status"), "max_level": user.get("max_level"),
        "is_spillover": False, "is_self": True,
        "children": build(user["id"], 1),
    }
    return root_user


@api.get("/team/level")
async def team_level(request: Request, level: int = Query(..., ge=1, le=12), user=Depends(get_current_user)):
    """Return all matrix-level-1 descendants at exactly tree-depth N below the user.

    N1 = 2 max members, N2 = 4 max, N3 = 8 max, ... Nk = 2^k max.
    Implements the binary forced matrix semantics: the placement chain via
    `matrix_placements.level=1` defines positions in the binary tree.
    """
    db = request.app.state.db

    # BFS down the level-1 placement tree, collecting nodes at each depth.
    current = [user["id"]]
    for _ in range(level):
        next_layer: list[str] = []
        if not current:
            break
        kids = await db.matrix_placements.find(
            {"level": 1, "parent_id": {"$in": current}},
            {"_id": 0, "user_id": 1, "parent_id": 1, "leg": 1, "is_spillover": 1},
        ).to_list(10000)
        for k in kids:
            next_layer.append(k["user_id"])
        current = next_layer

    if not current:
        return []
    docs = await db.users.find(
        {"id": {"$in": current}},
        {"_id": 0, "password_hash": 0},
    ).to_list(10000)
    by_id = {d["id"]: d for d in docs}
    spill_map = {}
    placements = await db.matrix_placements.find(
        {"user_id": {"$in": current}, "level": 1},
        {"_id": 0, "user_id": 1, "is_spillover": 1, "leg": 1},
    ).to_list(10000)
    for p in placements:
        spill_map[p["user_id"]] = {"is_spillover": p.get("is_spillover"), "leg": p.get("leg")}
    from team_levels import public_member
    out = []
    for uid in current:
        u = by_id.get(uid)
        if not u:
            continue
        s = spill_map.get(uid, {})
        u = public_member(u)
        u["is_spillover"] = bool(s.get("is_spillover"))
        u["leg"] = s.get("leg")
        out.append(u)
    return out



@api.get("/team/direct")
async def team_direct(request: Request, user=Depends(get_current_user)):
    db = request.app.state.db
    items = await db.users.find(
        {"sponsor_id": user["id"]},
        {"_id": 0, "password_hash": 0},
    ).sort("created_at", -1).to_list(1000)
    direct_active = sum(1 for u in items if u.get("status") == "active")
    direct_inactive = len(items) - direct_active
    from team_levels import public_member
    items = [public_member(item) for item in items]
    return {"members": items, "active": direct_active, "inactive": direct_inactive, "total": len(items)}


@api.get("/team/indirect")
async def team_indirect(request: Request, user=Depends(get_current_user)):
    """Return the "indirect team" — every user in my network who is NOT one of
    my direct referrals. This is the union of:
      • all descendants of my direct referrals down the sponsor chain
        (i.e. people registered via the link of my directs, transitively),
      • users placed under me via matrix Spillover (`parent_id == me.id`
        AND `is_spillover == True`), even if they were sponsored by someone
        outside my sponsor branch.
    We dedupe so a single user only appears once. Users I sponsored directly
    are excluded — they belong to /team/direct.
    """
    db = request.app.state.db
    me_id = user["id"]

    # 1) My direct referrals (excluded from indirect).
    direct_ids: set[str] = set(
        await db.users.distinct("id", {"sponsor_id": me_id})
    )

    # 2) BFS down the sponsor tree starting from my direct referrals.
    indirect_ids: set[str] = set()
    frontier = list(direct_ids)
    while frontier:
        next_frontier: list[str] = []
        chunk_ids = await db.users.distinct("id", {"sponsor_id": {"$in": frontier}})
        for uid in chunk_ids:
            if uid == me_id or uid in direct_ids or uid in indirect_ids:
                continue
            indirect_ids.add(uid)
            next_frontier.append(uid)
        frontier = next_frontier

    # 3) Spillover placements attached under me (may include users not in the
    # sponsor descendants of my directs, e.g. spillovers from above).
    spillover_meta: dict[str, dict] = {}
    async for pl in db.matrix_placements.find(
        {"parent_id": me_id, "is_spillover": True},
        {"_id": 0, "user_id": 1, "level": 1, "created_at": 1},
    ).sort("level", 1):
        uid = pl.get("user_id")
        if not uid or uid == me_id or uid in direct_ids:
            continue
        if uid not in spillover_meta:
            spillover_meta[uid] = {
                "placement_level": pl.get("level"),
                "placed_at": pl.get("created_at"),
            }
        indirect_ids.add(uid)

    if not indirect_ids:
        return {"members": [], "active": 0, "inactive": 0, "total": 0}

    members = []
    async for u in db.users.find(
        {"id": {"$in": list(indirect_ids)}},
        {"_id": 0, "password_hash": 0},
    ).sort("created_at", -1):
        meta = spillover_meta.get(u["id"])
        if meta:
            u["placement_level"] = meta["placement_level"]
            u["placed_at"] = meta["placed_at"]
        from team_levels import public_member
        u = public_member(u)
        if meta:
            u["placement_level"] = meta["placement_level"]
            u["placed_at"] = meta["placed_at"]
        members.append(u)

    active = sum(1 for u in members if u.get("status") == "active")
    return {
        "members": members,
        "active": active,
        "inactive": len(members) - active,
        "total": len(members),
    }


# ============ DASHBOARD ============

@api.get("/dashboard")
async def dashboard(request: Request, user=Depends(get_current_user)):
    db = request.app.state.db
    # The reads are independent: they are sent together, not one after another.
    async def _spillover() -> tuple[int, int]:
        query = {"parent_id": user["id"], "is_spillover": True}
        count, ids = await asyncio.gather(
            db.matrix_placements.count_documents(query),
            db.matrix_placements.distinct("user_id", query),
        )
        active = await db.users.count_documents({"id": {"$in": ids}, "status": "active"}) if ids else 0
        return count, active

    cur = user.get("max_level", 0)
    level_info = LEVELS_BY_NUM.get(cur) if cur else None
    # v27h/v27i (2026-02-14) — task rewards (Special Tasks, Ads reactor,
    # paid_tasks, lottery wins) are credited to `balance_profit` but NOT
    # to the two counters `commission_direct` / `commission_spillover`.
    # Different modules log to different collections:
    #   • Special tasks & lottery & paid tasks → db.commissions with a
    #     non-commission `kind`.
    #   • Ads reactor rewards                  → db.ads_reactor_rewards.
    # We aggregate BOTH so the Dashboard "Total profit cumulé" reflects
    # every gain on the platform.
    _reward_kinds = {
        "direct", "spillover_sponsor", "spillover_beneficiary",
    }
    async def _total(collection, match: dict, field: str) -> float:
        total = 0.0
        try:
            async for row in collection.aggregate([
                {"$match": match},
                {"$group": {"_id": None, "total": {"$sum": field}}},
            ]):
                total += float(row.get("total") or 0)
        except Exception:
            pass
        return total

    # v27j (2026-02-14) — Missions rémunérées credit dedicated wallets
    # (balance_youtube / _tiktok / _instagram / _facebook / _questionnaire)
    # AND maintain a running total `balance_missions_total` on the user
    # document (see missions.py line 426). Include it in the cumulative
    # total profit so mission earnings surface on the Dashboard.
    mission_earnings = float(user.get("balance_missions_total", 0) or 0)

    # ─── Daily activity trend (v14 dashboard hero) ──────────────
    # Compute the daily variation (%) between today and yesterday for
    # each of the 3 top stats + a 7-day sparkline used by the mini
    # graph inside each stat card. Any DB error is silently swallowed
    # so the dashboard endpoint always returns a stable payload.
    async def _trend() -> dict:
        trend = {
            "profit_pct": 0.0, "balance_pct": 0.0, "activation_pct": 0.0,
            "profit_series": [0.0] * 7,
            "balance_series": [0.0] * 7,
            "activation_series": [0.0] * 7,
        }
        try:
            now = datetime.now(timezone.utc)
            today_start = datetime(now.year, now.month, now.day, tzinfo=timezone.utc)
            yesterday_start = today_start - timedelta(days=1)
            window_start = today_start - timedelta(days=6)

            async def _daily_totals(collection, date_field: str = "created_at"):
                """Return a dict {YYYY-MM-DD: sum(amount)} for the last 7 days."""
                pipeline = [
                    {"$match": {"user_id": user["id"], date_field: {"$gte": window_start}}},
                    {"$group": {
                        "_id": {"$dateToString": {"format": "%Y-%m-%d", "date": f"${date_field}"}},
                        "total": {"$sum": "$amount"},
                    }},
                ]
                out: dict[str, float] = {}
                async for row in collection.aggregate(pipeline):
                    out[str(row["_id"])] = float(row.get("total", 0) or 0)
                return out

            comm_by_day, wd_by_day = await asyncio.gather(
                _daily_totals(db.commissions), _daily_totals(db.withdrawals),
            )

            # Build 7-day arrays ending today (index 6 = today).
            keys = [(window_start + timedelta(days=i)).strftime("%Y-%m-%d") for i in range(7)]
            profit_series = [comm_by_day.get(k, 0.0) for k in keys]
            balance_series = [
                comm_by_day.get(k, 0.0) - wd_by_day.get(k, 0.0) for k in keys
            ]

            # Activation series: 2650 XOF on the day the user was created /
            # activated (level 1 flat fee, v20 bump). Non-zero only on that day.
            activation_series = [0.0] * 7
            created_at = user.get("created_at")
            if created_at and (user.get("max_level") or 0) >= 1:
                if isinstance(created_at, str):
                    try:
                        created_at = datetime.fromisoformat(created_at.replace("Z", "+00:00"))
                    except Exception:
                        created_at = None
                if isinstance(created_at, datetime):
                    day_key = created_at.strftime("%Y-%m-%d")
                    if day_key in keys:
                        activation_series[keys.index(day_key)] = 2650.0

            def _pct(today_v: float, yest_v: float) -> float:
                if yest_v == 0:
                    return 100.0 if today_v > 0 else 0.0
                return round(((today_v - yest_v) / abs(yest_v)) * 100.0, 1)

            trend = {
                "profit_pct": _pct(profit_series[6], profit_series[5]),
                "balance_pct": _pct(balance_series[6], balance_series[5]),
                "activation_pct": _pct(activation_series[6], activation_series[5]),
                "profit_series": profit_series,
                "balance_series": balance_series,
                "activation_series": activation_series,
            }
        except Exception:
            pass
        return trend

    async def _withdrawn() -> float:
        rows = await db.withdrawals.aggregate([
            {"$match": {"user_id": user["id"], "status": {"$in": ["completed", "validated"]}}},
            {"$group": {"_id": None, "sum": {"$sum": "$amount"}}},
        ]).to_list(1)
        return float(rows[0]["sum"]) if rows else 0.0

    async def _crypto_assets() -> list:
        # Never wait for the payment provider to draw the dashboard.
        try:
            from btp_catalog import known_crypto_assets
            return await known_crypto_assets(db, "deposit")
        except Exception:
            return []

    async def _exchange_assets() -> list:
        # Keep admin-configured exchange assets visible even when the provider's
        # live catalog is temporarily unavailable; never invent an asset code.
        try:
            return await db.wallet_exchange_rates.find(
                {}, {"_id": 0, "asset_code": 1},
            ).to_list(2000)
        except Exception:
            return []

    (
        direct_count, direct_active, (spillover_count, spillover_active),
        commission_tasks, ads_tasks, trend, total_withdrawn_confirmed,
        crypto_assets, exchange_assets, unread_notifications,
    ) = await asyncio.gather(
        db.users.count_documents({"sponsor_id": user["id"]}),
        db.users.count_documents({"sponsor_id": user["id"], "status": "active"}),
        _spillover(),
        _total(db.commissions, {"user_id": user["id"], "kind": {"$nin": list(_reward_kinds)}}, "$profit_share"),
        _total(db.ads_reactor_rewards, {"user_id": user["id"], "status": {"$ne": "pending"}}, "$amount"),
        _trend(),
        _withdrawn(),
        _crypto_assets(),
        _exchange_assets(),
        db.notifications.count_documents({"user_id": user["id"], "read": False}),
    )
    task_earnings = commission_tasks + ads_tasks + mission_earnings

    # v19 (2026-02-14) — `total_profit` reflects ALL profit-side inflows,
    # not only the automatic commission attributions. Admin-side credits
    # (bucket=profit OR upgrade) are tracked in `admin_credit_total` so
    # they surface on the Profit Total card. Withdrawals never affect
    # this cumulative number (they only reduce `balance_profit`).
    total_profit = (
        float(user.get("commission_direct", 0) or 0)
        + float(user.get("commission_spillover", 0) or 0)
        + float(user.get("admin_credit_total", 0) or 0)
        + task_earnings
    )

    wallet_balances = dict(user.get("wallet_balances") or {})
    wallet_asset_codes = dict(user.get("wallet_asset_codes") or {})

    def _ensure_wallet_currency(asset_code: str) -> None:
        code = str(asset_code or "").strip().upper()
        if not code:
            return
        storage_key = code.replace(".", "_")
        wallet_balances.setdefault(storage_key, 0.0)
        wallet_asset_codes.setdefault(storage_key, code)

    # Include the CEMAC CFA wallet even before its first credit so it is
    # available in the portfolio currency selector.
    _ensure_wallet_currency("XAF")
    for asset in crypto_assets:
        _ensure_wallet_currency(asset.get("code") or asset.get("asset_code") or "")
    for asset in exchange_assets:
        _ensure_wallet_currency(asset.get("asset_code") or "")

    return {
        "user": user,
        "balance_total": user.get("balance_profit", 0) + user.get("balance_upgrade", 0),
        "balance_profit": user.get("balance_profit", 0),
        "balance_upgrade": user.get("balance_upgrade", 0),
        # v18 (2026-02-14) — wallet_deposit_balance is a NEW field that
        # tracks ONLY confirmed deposit/recharge amounts. It MUST stay
        # separated from commissions/rewards which live in balance_profit.
        # Keep confirmed deposit funds separate from commissions/rewards.
        "wallet_deposit_balance": float(user.get("wallet_deposit_balance", 0) or 0),
        # Dedicated, internal USDT.BEP20 balance available for crypto withdrawal.
        # It is independent from the crypto deposit wallets in wallet_balances.
        "balance_crypto": float(user.get("balance_crypto", 0) or 0),
        "wallet_balances": {
            wallet_asset_codes.get(code, code.replace("_", ".")): float(amount or 0)
            for code, amount in wallet_balances.items()
        },
        "commission_direct": user.get("commission_direct", 0),
        "commission_spillover": user.get("commission_spillover", 0),
        "admin_credit_total": float(user.get("admin_credit_total", 0) or 0),
        # v27h (2026-02-14) — cumulative task rewards (special tasks, paid
        # tasks, reactor). Frontend can display this separately if needed.
        "task_earnings": task_earnings,
        "total_profit": total_profit,
        "total_withdrawn": float(user.get("total_withdrawn", 0) or 0),
        "total_withdrawn_confirmed": total_withdrawn_confirmed,
        "direct_count": direct_count,
        "direct_active": direct_active,
        "direct_inactive": direct_count - direct_active,
        "spillover_count": spillover_count,
        "spillover_active": spillover_active,
        "spillover_inactive": spillover_count - spillover_active,
        "current_level": level_info,
        "trend": trend,
        # v27 (2026-02-14) — feed the dashboard bell badge without an extra
        # round-trip. Frontend already reads `stats.unread_notifications`.
        "unread_notifications": unread_notifications,
    }


# ============ WALLET + WITHDRAWAL ============

@api.get("/wallet")
async def get_wallet(request: Request, user=Depends(get_current_user)):
    db = request.app.state.db
    w = await db.wallets.find_one({"user_id": user["id"]}, {"_id": 0})
    if not w:
        return None
    profiles = dict(w.get("profiles") or {})
    legacy_method = "crypto" if (w.get("method") == "crypto" or w.get("wallet_address")) else "mobile"
    if legacy_method not in profiles:
        profiles[legacy_method] = {
            "country": w.get("country") or "",
            "full_name": w.get("full_name") or "",
            "method": legacy_method,
            "operator": w.get("operator") or "",
            "phone": w.get("phone") or "",
            "network": w.get("network") or "",
            "asset_code": w.get("asset_code") or "",
            "wallet_address": w.get("wallet_address") or "",
        }
    for method, profile in profiles.items():
        if method == "crypto" and isinstance(profile, dict):
            profile["asset_code"] = "USDT.BEP20"
            profile["network"] = "USDT.BEP20"
    selected_method = w.get("method") if w.get("method") in {"mobile", "crypto"} else legacy_method
    selected = profiles.get(selected_method) or {}
    return {**selected, "method": selected_method, "profiles": profiles}


@api.post("/wallet")
async def save_wallet(data: WalletIn, request: Request, user=Depends(get_current_user)):
    db = request.app.state.db
    method = (data.method or "mobile").lower()
    if method not in {"mobile", "crypto"}:
        raise HTTPException(400, "Mode de retrait invalide.")
    if not str(data.country or "").strip() or not str(data.full_name or "").strip():
        raise HTTPException(400, "Pays et nom du titulaire requis.")
    if method == "mobile":
        if not (str(data.operator or "").strip() and str(data.phone or "").strip()):
            raise HTTPException(400, "Opérateur et numéro de téléphone requis.")
    else:  # crypto
        if not re.fullmatch(r"0x[0-9a-fA-F]{40}", str(data.wallet_address or "").strip()):
            raise HTTPException(400, "Adresse USDT BEP20 invalide (format 0x de 42 caractères).")
    existing = await db.wallets.find_one({"user_id": user["id"]}, {"_id": 0, "user_id": 1})
    if existing:
        raise HTTPException(
            403,
            "Le portefeuille est en lecture seule. Contactez le service client pour toute correction.",
        )
    profile = {
        "country": str(data.country).strip().upper(),
        "full_name": str(data.full_name).strip(),
        "method": method,
        "operator": str(data.operator or "").strip() if method == "mobile" else "",
        "phone": str(data.phone or "").strip() if method == "mobile" else "",
        "network": "USDT.BEP20" if method == "crypto" else "",
        "asset_code": "USDT.BEP20" if method == "crypto" else "",
        "wallet_address": (data.wallet_address or "").strip() if method == "crypto" else "",
        "updated_at": datetime.now(timezone.utc),
    }
    await db.wallets.insert_one({
        "user_id": user["id"], **profile, "profiles": {method: profile},
    })
    return {"ok": True}


async def _reject_unsubmitted_withdrawal(db, wd: dict, reason: str) -> bool:
    """Reject/refund once only when the provider definitively did not accept a payout."""
    wd_id = str(wd.get("id") or "")
    user_id = wd.get("user_id")
    if not wd_id or not user_id:
        return False
    now = datetime.now(timezone.utc)
    safe_to_refund = (
        wd.get("gateway_status") in ("not_submitted", "refused")
        and not wd.get("payout_id")
        and not wd.get("btp_submission_claimed")
    )
    if not safe_to_refund:
        return False
    claimed = await db.withdrawals.update_one(
        {"id": wd_id, "status": {"$in": ["pending", "processing", "dispatched", "unknown"]},
         "gateway_status": {"$in": ["not_submitted", "refused"]},
         "payout_id": {"$in": [None, ""]},
         "btp_submission_claimed": {"$ne": True}},
        {"$set": {
            "status": "rejected", "rejected_at": now,
            "reject_reason": str(reason)[:300],
            "settlement_source": "automatic_pre_dispatch_rejection",
            "updated_at": now,
        }},
    )
    if not claimed.modified_count:
        return False
    refunded = await restore_profit_balance(
        db, user_id, float(wd.get("amount") or 0), wd.get("tracking_allocation"),
        extra_filter={"automatic_withdrawal_refunds": {"$ne": wd_id}},
        extra_add_to_set={"automatic_withdrawal_refunds": wd_id},
    )
    title = "Retrait indisponible"
    body = f"{str(reason)[:220]} Le montant a été recrédité sur votre solde."
    notification_id = f"withdrawal:{wd_id}:rejected"
    try:
        await db.notifications.update_one(
            {"_id": notification_id},
            {"$setOnInsert": {
                "id": notification_id, "user_id": user_id,
                "kind": "withdrawal_status", "title": title, "body": body,
                "meta": {"withdrawal_id": wd_id, "status": "rejected"},
                "read": False, "created_at": now,
            }},
            upsert=True,
        )
    except Exception:
        log.exception("Automatic withdrawal rejection notification failed wd=%s", wd_id)
    if refunded.modified_count:
        try:
            from push_helper import push_to_user
            await push_to_user(
                db, user_id, title=title, body=body,
                link="/(app)/withdrawal",
                data={"kind": "withdrawal_status", "withdrawal_id": wd_id,
                      "status": "rejected"},
                tag=notification_id,
            )
        except Exception:
            log.debug("Automatic withdrawal rejection push failed wd=%s", wd_id)
    return True


async def _settle_crypto_withdrawal(
    db, wd: dict, target_status: str, gateway_status: str, *, source: str,
) -> dict:
    """Finalize a crypto withdrawal with one-time refund/accounting."""
    wd_id = str(wd.get("id") or "")
    user_id = wd.get("user_id")
    if not wd_id or not user_id or target_status not in {"completed", "rejected", "validated"}:
        return {"ok": False, "reason": "invalid_terminal_status"}
    finalizing = f"settling_{target_status}"
    claim = await db.withdrawals.update_one(
        {"id": wd_id, "status": {"$nin": [
            "completed", "rejected", "validated", "settling_completed",
            "settling_rejected", "settling_validated",
        ]}},
        {"$set": {
            "status": finalizing, "gateway_status": gateway_status,
            "settlement_source": source, "updated_at": datetime.now(timezone.utc),
        }},
    )
    current = await db.withdrawals.find_one({"id": wd_id}, {"_id": 0}) or wd
    if current.get("status") in {"completed", "rejected", "validated"}:
        return {"ok": True, "status": current["status"], "changed": False}
    if not claim.modified_count and current.get("status") != finalizing:
        return {"ok": False, "reason": "conflicting_terminal_status"}

    now = datetime.now(timezone.utc)
    if target_status == "rejected":
        amount = float(current.get("wallet_debit") or current.get("amount") or 0)
        refund = await db.users.update_one(
            {"id": user_id, "crypto_withdrawal_refunds": {"$ne": wd_id}},
            {"$inc": {"balance_crypto": amount},
             "$addToSet": {"crypto_withdrawal_refunds": wd_id}},
        )
        if not refund.modified_count:
            user = await db.users.find_one(
                {"id": user_id}, {"_id": 0, "crypto_withdrawal_refunds": 1},
            )
            if not user or wd_id not in (user.get("crypto_withdrawal_refunds") or []):
                raise RuntimeError("Retrait crypto non remboursé : marqueur idempotent absent.")
        fields = {"status": "rejected", "rejected_at": now}
    else:
        await db.users.update_one(
            {"id": user_id, "crypto_withdrawal_completed": {"$ne": wd_id}},
            {"$inc": {"total_withdrawn_crypto": float(current.get("amount") or 0)},
             "$addToSet": {"crypto_withdrawal_completed": wd_id}},
        )
        fields = (
            {"status": "validated", "validated_at": now}
            if target_status == "validated"
            else {"status": "completed", "completed_at": now}
        )
    fields.update({
        "gateway_status": gateway_status, "settled_at": now,
        "settlement_source": source, "updated_at": now,
    })
    result = await db.withdrawals.update_one(
        {"id": wd_id, "status": finalizing}, {"$set": fields},
    )
    notification_id = f"withdrawal:{wd_id}:{target_status}"
    try:
        await db.notifications.update_one(
            {"_id": notification_id},
            {"$setOnInsert": {
                "id": notification_id, "user_id": user_id,
                "kind": "withdrawal_status",
                "title": (
                    "Retrait crypto refusé" if target_status == "rejected"
                    else "Retrait crypto validé" if target_status == "validated"
                    else "Retrait crypto confirmé"
                ),
                "body": (
                    f"Votre retrait de {current.get('net_payout')} {current.get('asset_code')} est confirmé."
                    if target_status == "completed" else
                    f"Votre retrait crypto de {current.get('net_payout')} {current.get('asset_code')} a été validé."
                    if target_status == "validated" else
                    f"Votre retrait crypto a échoué; {current.get('wallet_debit') or current.get('amount')} "
                    f"{current.get('asset_code')} ont été recrédités."
                ),
                "meta": {"withdrawal_id": wd_id, "status": target_status},
                "read": False, "created_at": now,
            }},
            upsert=True,
        )
    except Exception:
        log.exception("Crypto withdrawal notification persistence failed wd=%s", wd_id)
    return {"ok": True, "status": target_status, "changed": bool(result.modified_count)}


async def _reconcile_izichange_withdrawal(db, wd: dict) -> dict:
    """Read the original IziChange payout; this function never submits a payout."""
    payout_id = wd.get("payout_id")
    try:
        from izichange import get_payout, get_payout_by_reference
        payout = (
            await get_payout(str(payout_id)) if payout_id
            else await get_payout_by_reference(str(wd.get("id") or ""))
        )
    except Exception as exc:
        log.info("IziChange payout status unavailable wd=%s (%s)", wd.get("id"), type(exc).__name__)
        return {"ok": False, "reason": "provider_status_unavailable"}
    if payout.get("ok") is False:
        return payout
    payout_id = str(payout.get("id") or payout_id or "").strip()
    if payout_id:
        await db.withdrawals.update_one(
            {"id": wd.get("id"), "status": {"$nin": ["completed", "rejected", "validated"]}},
            {"$set": {"payout_id": payout_id, "provider_intent_id": payout_id,
                      "updated_at": datetime.now(timezone.utc)}},
        )
    status = str(payout.get("status") or "").strip().lower()
    if status in {"completed", "confirmed", "succeeded", "paid", "success"}:
        outcome = await _settle_crypto_withdrawal(
            db, wd, "completed", status, source="poll",
        )
        return {**outcome, "gateway_status": status}
    if status in {"failed", "declined", "cancelled", "canceled", "rejected", "expired"}:
        outcome = await _settle_crypto_withdrawal(
            db, wd, "rejected", status, source="poll",
        )
        return {**outcome, "gateway_status": status}
    if status:
        await db.withdrawals.update_one(
            {"id": wd.get("id"), "status": {"$nin": ["completed", "rejected", "validated"]}},
            {"$set": {"gateway_status": status, "updated_at": datetime.now(timezone.utc)}},
        )
    return {"ok": True, "changed": False, "gateway_status": status or "pending"}


async def _reconcile_biztranspay_crypto_withdrawal(db, wd: dict) -> dict:
    """Read a BTP crypto payout by ID; never issue a second payout."""
    payout_id = str(wd.get("payout_id") or "").strip()
    if not payout_id:
        return {"ok": False, "reason": "provider_payout_id_missing"}
    try:
        from biztranspay import get_crypto_payout
        payout = await get_crypto_payout(db, payout_id)
    except Exception as exc:
        log.info(
            "BTP crypto payout status unavailable wd=%s (%s)",
            wd.get("id"), type(exc).__name__,
        )
        return {"ok": False, "reason": "provider_status_unavailable"}
    if payout.get("ok") is False:
        return payout
    status = str(payout.get("status") or "").strip().lower()
    updates = {"updated_at": datetime.now(timezone.utc)}
    if payout.get("id"):
        updates.update({"payout_id": payout["id"], "provider_intent_id": payout["id"]})
    if payout.get("tx_hash"):
        updates["tx_hash"] = payout["tx_hash"]
    if status:
        updates["gateway_status"] = status
    if len(updates) > 1:
        await db.withdrawals.update_one(
            {"id": wd.get("id"), "status": {"$nin": ["completed", "rejected", "validated"]}},
            {"$set": updates},
        )
    if status in {"completed", "confirmed", "succeeded", "paid", "success", "sent", "delivered"}:
        outcome = await _settle_crypto_withdrawal(
            db, wd, "completed", status, source="poll",
        )
        return {**outcome, "gateway_status": status}
    if status in {"failed", "declined", "cancelled", "canceled", "rejected", "expired"}:
        outcome = await _settle_crypto_withdrawal(
            db, wd, "rejected", status, source="poll",
        )
        return {**outcome, "gateway_status": status}
    return {"ok": True, "changed": False, "gateway_status": status or "pending"}


async def _request_crypto_withdrawal(
    db, user: dict, wallet: dict, data: WithdrawalIn, settings: dict,
) -> dict:
    from biztranspay import (
        CRYPTO_WITHDRAWAL_ASSET, CryptoPayoutSubmissionError,
        create_crypto_payout, crypto_withdrawal_assets,
    )
    asset = str(wallet.get("asset_code") or wallet.get("network") or "").strip().upper()
    if asset in {"USDT BEP20", "USDT_BEP20", "BEP20"}:
        asset = CRYPTO_WITHDRAWAL_ASSET
    requested_asset = str(data.asset_code or asset).strip().upper()
    if requested_asset in {"USDT BEP20", "USDT_BEP20", "BEP20"}:
        requested_asset = CRYPTO_WITHDRAWAL_ASSET
    if asset != CRYPTO_WITHDRAWAL_ASSET or requested_asset != asset:
        raise HTTPException(400, "L’actif sélectionné ne correspond pas au portefeuille crypto enregistré.")
    payout_assets = await crypto_withdrawal_assets(db)
    if not payout_assets:
        raise HTTPException(503, "Le retrait crypto automatique n’est pas disponible pour le moment.")
    if not re.fullmatch(r"0x[0-9a-fA-F]{40}", str(wallet.get("wallet_address") or "").strip()):
        raise HTTPException(400, "Adresse USDT BEP20 invalide.")

    request_id = str(data.request_id or uuid.uuid4().hex).strip()
    if len(request_id) > 120 or not re.fullmatch(r"[A-Za-z0-9_.:-]+", request_id):
        raise HTTPException(400, "Identifiant de demande invalide.")
    existing = await db.withdrawals.find_one(
        {"user_id": user["id"], "client_request_id": request_id}, {"_id": 0},
    )
    if existing and (
        existing.get("status") != "pending"
        or existing.get("crypto_submission_claimed")
    ):
        return {
            "id": existing["id"], "status": existing.get("status", "pending"),
            "amount": existing.get("amount"), "fee": existing.get("fee"),
            "net_payout": existing.get("net_payout"),
        }

    quantum = Decimal("0.000001")
    raw_amount = Decimal(str(data.amount))
    if not raw_amount.is_finite() or raw_amount <= 0:
        raise HTTPException(400, "Montant crypto invalide.")
    try:
        amount = raw_amount.quantize(quantum, rounding=ROUND_HALF_UP)
    except InvalidOperation as exc:
        raise HTTPException(400, "Montant crypto invalide.") from exc
    minimum = Decimal(str(settings.get("crypto_min_amount") or 0))
    if minimum and amount < minimum:
        raise HTTPException(400, f"Montant minimum de retrait : {minimum} {CRYPTO_WITHDRAWAL_ASSET}.")
    rate = Decimal(str(settings.get("crypto_fee_percent") or 0))
    fixed = Decimal(str(settings.get("crypto_fee_flat") or 0))
    fee = min(amount, (amount * rate / Decimal(100) + fixed).quantize(
        quantum, rounding=ROUND_HALF_UP,
    ))
    net = (amount - fee).quantize(quantum, rounding=ROUND_HALF_UP)
    if net <= 0:
        raise HTTPException(400, "Les frais sont supérieurs ou égaux au montant.")

    wd_id = str(uuid.uuid5(
        uuid.NAMESPACE_URL, f"spiloveure:crypto-withdrawal:{user['id']}:{request_id}",
    ))
    now = datetime.now(timezone.utc)
    wd = {
        "_id": wd_id, "id": wd_id, "client_request_id": request_id,
        "user_id": user["id"], "username": user.get("username"),
        "amount": float(amount), "wallet_debit": float(amount),
        "fee": float(fee), "net_payout": float(net),
        "asset_code": CRYPTO_WITHDRAWAL_ASSET, "method": "crypto",
        "wallet_address": str(wallet["wallet_address"]).strip(),
        "network": CRYPTO_WITHDRAWAL_ASSET, "country": wallet.get("country") or "",
        "provider_asset_code": payout_assets[0]["asset_code"],
        "provider_network_code": payout_assets[0].get("network_code") or "",
        "full_name": wallet.get("full_name") or user.get("full_name") or "",
        "gateway": "biztranspay_crypto", "gateway_status": "not_submitted",
        "status": "pending", "created_at": now, "updated_at": now,
    }
    try:
        await db.withdrawals.insert_one(wd)
    except Exception:
        existing = await db.withdrawals.find_one(
            {"user_id": user["id"], "client_request_id": request_id}, {"_id": 0},
        )
        if not existing:
            raise
        wd = existing
        amount = Decimal(str(wd.get("amount") or amount))
        fee = Decimal(str(wd.get("fee") or fee))
        net = Decimal(str(wd.get("net_payout") or net))
    debited = await db.users.update_one(
        {"id": user["id"], "balance_crypto": {"$gte": float(amount)},
         "crypto_withdrawal_debits": {"$ne": wd_id}},
        {"$inc": {"balance_crypto": -float(amount)},
         "$addToSet": {"crypto_withdrawal_debits": wd_id}},
    )
    if not debited.modified_count:
        current_user = await db.users.find_one(
            {"id": user["id"]}, {"_id": 0, "crypto_withdrawal_debits": 1},
        ) or {}
        if wd_id not in (current_user.get("crypto_withdrawal_debits") or []):
            await db.withdrawals.delete_one({
                "id": wd_id, "status": "pending",
                "crypto_submission_claimed": {"$ne": True},
            })
            raise HTTPException(400, "Solde crypto USDT.BEP20 insuffisant.")
    claimed = await db.withdrawals.update_one(
        {"id": wd_id, "status": "pending", "crypto_submission_claimed": {"$ne": True}},
        {"$set": {
            "status": "processing", "gateway_status": "submitting",
            "gateway": "biztranspay_crypto",
            "crypto_submission_claimed": True, "auto_dispatched": True,
            "updated_at": datetime.now(timezone.utc),
        }},
    )
    if not claimed.modified_count:
        current = await db.withdrawals.find_one({"id": wd_id}, {"_id": 0}) or {}
        return {"id": wd_id, "status": current.get("status", "processing"),
                "amount": current.get("amount", float(amount)),
                "fee": current.get("fee", float(fee)),
                "net_payout": current.get("net_payout", float(net))}

    try:
        payout = await create_crypto_payout(
            db, reference=wd_id, amount_usdt=float(net),
            destination_address=wd["wallet_address"], asset=payout_assets[0],
        )
    except CryptoPayoutSubmissionError as exc:
        if exc.uncertain:
            await db.withdrawals.update_one(
                {"id": wd_id, "status": "processing"},
                {"$set": {"status": "unknown", "gateway_status": "unknown",
                          "auto_dispatch_reason": str(exc)[:240],
                          "updated_at": datetime.now(timezone.utc)}},
            )
            return {"id": wd_id, "status": "unknown", "amount": float(amount),
                    "fee": float(fee), "net_payout": float(net)}
        current = await db.withdrawals.find_one({"id": wd_id}, {"_id": 0}) or wd
        await _settle_crypto_withdrawal(
            db, current, "rejected", "refused", source="provider",
        )
        return {"id": wd_id, "status": "rejected", "amount": float(amount),
                "fee": float(fee), "net_payout": float(net),
                "message": "Le retrait a été refusé et le solde a été recrédité."}
    except Exception as exc:
        log.warning("Biz-transPay crypto payout dispatch uncertain wd=%s (%s)", wd_id, type(exc).__name__)
        await db.withdrawals.update_one(
            {"id": wd_id, "status": "processing"},
            {"$set": {"status": "unknown", "gateway_status": "unknown",
                      "updated_at": datetime.now(timezone.utc)}},
        )
        return {"id": wd_id, "status": "unknown", "amount": float(amount),
                "fee": float(fee), "net_payout": float(net)}

    payout_id = str(payout.get("id") or "").strip()
    remote_status = str(payout.get("status") or "").strip().lower()
    if not payout_id:
        await db.withdrawals.update_one(
            {"id": wd_id, "status": {"$nin": ["completed", "rejected"]}},
            {"$set": {
                "status": "unknown", "gateway_status": "unknown",
                "auto_dispatch_reason": "Réponse sans identifiant; vérification par référence requise.",
                "updated_at": datetime.now(timezone.utc),
            }},
        )
        return {"id": wd_id, "status": "unknown", "amount": float(amount),
                "fee": float(fee), "net_payout": float(net)}
    await db.withdrawals.update_one(
        {"id": wd_id, "status": {"$nin": ["completed", "rejected"]}},
        {"$set": {
            "status": "dispatched", "gateway_status": remote_status or "pending",
            "payout_id": payout_id or None, "provider_intent_id": payout_id or None,
            "tx_hash": payout.get("tx_hash"), "dispatched_at": datetime.now(timezone.utc),
            "updated_at": datetime.now(timezone.utc),
        }},
    )
    latest = await db.withdrawals.find_one({"id": wd_id}, {"_id": 0}) or wd
    if remote_status in {"completed", "confirmed", "succeeded", "paid", "success", "sent", "delivered"}:
        await _settle_crypto_withdrawal(db, latest, "completed", remote_status, source="dispatch")
    elif remote_status in {"failed", "declined", "cancelled", "canceled", "rejected", "expired"}:
        await _settle_crypto_withdrawal(db, latest, "rejected", remote_status, source="dispatch")
    latest = await db.withdrawals.find_one({"id": wd_id}, {"_id": 0}) or latest
    return {
        "id": wd_id, "status": latest.get("status", "dispatched"),
        "amount": float(amount), "fee": float(fee), "net_payout": float(net),
    }


@api.post("/withdrawals")
async def request_withdrawal(data: WithdrawalIn, request: Request, user=Depends(require_pwd_confirm)):
    db = request.app.state.db
    # ⚡ Activation guard (v16) — MLM withdrawals require an activated account.
    # Frontend shows an "Activate your account" modal for pending users, but
    # the backend enforces the rule so the endpoint can never be bypassed.
    if (user.get("status") != "active") and (int(user.get("max_level") or 0) < 1):
        raise HTTPException(403, "ACTIVATION_REQUIRED")
    if user.get("withdrawals_disabled"):
        raise HTTPException(403, "Retraits désactivés par l’administrateur.")
    if str(data.method or "").lower() == "crypto" and data.request_id:
        request_id = str(data.request_id).strip()
        if len(request_id) > 120 or not re.fullmatch(r"[A-Za-z0-9_.:-]+", request_id):
            raise HTTPException(400, "Identifiant de demande invalide.")
        existing = await db.withdrawals.find_one(
            {"user_id": user["id"], "client_request_id": request_id}, {"_id": 0},
        )
        if existing:
            return {
                "id": existing["id"], "status": existing.get("status", "pending"),
                "amount": existing.get("amount"), "fee": existing.get("fee"),
                "net_payout": existing.get("net_payout"),
            }
    # R2 (2026-03-04) — rate-limit: max 5 withdrawal attempts per rolling 5 min
    # per user. Defends against automated abuse of the Biz-transPay payout
    # gateway (each PayOut hits the provider quota + costs real money). Admin
    # accounts bypass. Applies to all users regardless of preferred gateway.
    if not user.get("is_admin"):
        _rl_since = datetime.now(timezone.utc) - timedelta(minutes=5)
        _rl_count = await db.withdrawals.count_documents({
            "user_id": user["id"],
            "created_at": {"$gte": _rl_since},
        })
        if _rl_count >= 5:
            raise HTTPException(
                429,
                "Trop de demandes de retrait. Réessayez dans quelques minutes.",
            )
    wallet_doc = await db.wallets.find_one({"user_id": user["id"]})
    if not wallet_doc:
        raise HTTPException(400, "Veuillez d’abord enregistrer votre portefeuille de retrait.")
    requested_method = (data.method or wallet_doc.get("method") or "mobile").lower()
    if requested_method not in {"mobile", "crypto"}:
        raise HTTPException(400, "Mode de retrait invalide.")
    profiles = wallet_doc.get("profiles") or {}
    wallet = profiles.get(requested_method)
    if not wallet:
        legacy_method = "crypto" if (wallet_doc.get("method") == "crypto" or wallet_doc.get("wallet_address")) else "mobile"
        if legacy_method == requested_method:
            wallet = wallet_doc
    if not wallet:
        raise HTTPException(400, "Enregistrez d’abord un portefeuille pour ce mode de retrait.")
    if data.amount <= 0:
        raise HTTPException(400, "Montant invalide.")

    # Load admin-configured withdrawal settings
    wd_settings = await _get_withdrawal_settings(db)
    if not wd_settings["enabled"]:
        raise HTTPException(403, "Les retraits sont actuellement désactivés.")
    window_err = _check_withdrawal_window(wd_settings)
    if window_err:
        raise HTTPException(403, window_err)
    if requested_method == "crypto":
        return await _request_crypto_withdrawal(db, user, wallet, data, wd_settings)
    if not float(data.amount).is_integer():
        raise HTTPException(400, "Le montant Mobile Money doit être un nombre entier.")
    if wd_settings["min_amount"] and data.amount < wd_settings["min_amount"]:
        raise HTTPException(400, f"Montant minimum de retrait : {wd_settings['min_amount']:.0f} FCFA.")
    if wd_settings["max_amount"] and data.amount > wd_settings["max_amount"]:
        raise HTTPException(400, f"Montant maximum de retrait : {wd_settings['max_amount']:.0f} FCFA.")
    if data.amount > user.get("balance_profit", 0):
        raise HTTPException(400, "Solde profit insuffisant.")

    fee, net = _compute_withdrawal_fee(float(data.amount), wd_settings)

    # Lock the wallet using the selected legacy-first/proportional allocation.
    try:
        tracking_allocation = await debit_profit_balance(db, user["id"], float(data.amount))
    except RuntimeError as exc:
        raise HTTPException(409, "Le solde a changé. Actualisez puis réessayez.") from exc
    if tracking_allocation is None:
        raise HTTPException(400, "Solde profit insuffisant.")
    wd_id = str(uuid.uuid4())
    wd_doc = {
        "id": wd_id, "user_id": user["id"], "username": user["username"],
        "amount": data.amount, "fee": fee, "net_payout": net,
        "tracking_allocation": tracking_allocation,
        "status": "pending",
        "method": wallet.get("method") or ("crypto" if wallet.get("wallet_address") else "mobile"),
        "operator": wallet.get("operator", ""), "phone": wallet.get("phone", ""),
        "network": wallet.get("network", ""), "wallet_address": wallet.get("wallet_address", ""),
        "full_name": wallet["full_name"], "country": wallet["country"],
        "created_at": datetime.now(timezone.utc),
    }
    try:
        await db.withdrawals.insert_one(wd_doc)
    except Exception:
        # A network error can happen after Mongo accepted the insert. Restore
        # funds only when absence of the withdrawal is confirmed, avoiding a
        # duplicate spendable balance for a persisted request.
        persisted = await db.withdrawals.find_one({"id": wd_id}, {"_id": 1})
        if not persisted:
            await restore_profit_balance(db, user["id"], float(data.amount), tracking_allocation)
        raise

    # Destinations without an available payout route are rejected immediately;
    # the amount is returned because no provider has received a payout request.
    auto_result = {"auto_dispatched": False}
    dispatched_gateway = None
    country_upper = (wallet.get("country") or "").upper()
    method = (wd_doc.get("method") or "").lower()
    preferred = None
    if method in ("mobile", "mobile_money", "mm"):
        route = await resolve_payout_gateway_for_country(
            db, country_upper, wd_doc.get("operator"),
        )
        preferred = route.get("provider_id")
        if not preferred:
            auto_result = {"auto_dispatched": False, "reason": "route_unavailable",
                           "detail": route.get("reason")}
            await db.withdrawals.update_one(
                {"id": wd_id},
                {"$set": {
                    "auto_dispatch_reason": route.get("reason"),
                    "gateway_error_code": "provider_unavailable",
                    "gateway_error": route.get("reason"),
                    "gateway_status": "not_submitted",
                    "updated_at": datetime.now(timezone.utc),
                }},
            )
    else:
        await db.withdrawals.update_one(
            {"id": wd_id},
            {"$set": {"auto_dispatch_reason": "Retrait crypto : traitement manuel par l’administration."}},
        )

    if preferred == "moneyfusion" and method in ("mobile", "mobile_money", "mm"):
        try:
            from moneyfusion import dispatch_withdrawal
            auto_result = await dispatch_withdrawal(db, wd_doc)
        except HTTPException as e:
            auto_result = {"auto_dispatched": False, "reason": "routing_or_provider_error",
                           "detail": str(e.detail)[:300]}
        except Exception as e:
            log.exception("MoneyFusion P-Out dispatch failed for wd_id=%s", wd_id)
            auto_result = {"auto_dispatched": False, "reason": "exception",
                           "detail": "Erreur interne lors de la préparation du retrait automatique."}
        if auto_result.get("auto_dispatched"):
            dispatched_gateway = "moneyfusion"
    elif preferred == "biztranspay" and method in ("mobile", "mobile_money", "mm"):
        try:
            from biztranspay import dispatch_biztranspay_withdrawal
            auto_result = await dispatch_biztranspay_withdrawal(db, wd_doc)
        except HTTPException as e:
            auto_result = {"auto_dispatched": False, "reason": "routing_or_provider_error",
                           "detail": str(e.detail)[:300]}
        except Exception as e:
            import logging as _lg
            _lg.getLogger("biztranspay").exception(
                "Biz-transPay P-Out dispatch failed for wd_id=%s: %s", wd_id, e)
            auto_result = {"auto_dispatched": False, "reason": "exception",
                           "detail": "Erreur interne lors de la préparation du retrait automatique."}
        if auto_result.get("auto_dispatched"):
            dispatched_gateway = "biztranspay"

    if not auto_result.get("auto_dispatched") and auto_result.get("detail"):
        await db.withdrawals.update_one(
            {"id": wd_id, "status": {"$nin": ["completed", "rejected", "validated"]}},
            {"$set": {"auto_dispatch_reason": str(auto_result["detail"])[:300],
                      "updated_at": datetime.now(timezone.utc)}},
        )
    current_withdrawal = await db.withdrawals.find_one({"id": wd_id}, {"_id": 0})
    if (method in ("mobile", "mobile_money", "mm")
            and current_withdrawal
            and current_withdrawal.get("gateway_status") in ("not_submitted", "refused")):
        rejection_reason = (
            current_withdrawal.get("auto_dispatch_reason")
            or current_withdrawal.get("gateway_error")
            or "Le prestataire ne peut pas traiter cet opérateur."
        )
        await _reject_unsubmitted_withdrawal(db, current_withdrawal, rejection_reason)
    final_withdrawal = await db.withdrawals.find_one(
        {"id": wd_id}, {"_id": 0, "status": 1, "reject_reason": 1},
    )
    resp = {"id": wd_id, "status": (final_withdrawal or {}).get("status", "pending"),
            "amount": data.amount, "fee": fee, "net_payout": net}
    if resp["status"] == "rejected":
        reason = (final_withdrawal or {}).get("reject_reason") or (
            "Le prestataire ne prend pas en charge cette destination."
        )
        resp["message"] = (
            f"{reason} Votre demande a été rejetée et le montant de "
            f"{int(data.amount):,} FCFA a été recrédité sur votre solde."
        ).replace(",", " ")
    if auto_result.get("auto_dispatched"):
        resp["auto_dispatched"] = True
        resp["gateway"] = dispatched_gateway
    return resp


@api.get("/withdrawals/mine")
async def my_withdrawals(
    request: Request, user=Depends(get_current_user), refresh_provider: bool = True,
):
    db = request.app.state.db
    items = await db.withdrawals.find({"user_id": user["id"]}, {"_id": 0}).sort("created_at", -1).to_list(200)
    if refresh_provider:
        for wd in items[:30]:
            if (
                wd.get("gateway") == "biztranspay_crypto"
                and wd.get("method") == "crypto"
                and wd.get("status") not in ("completed", "rejected", "validated")
            ):
                await _reconcile_biztranspay_crypto_withdrawal(db, wd)
            elif (wd.get("gateway") == "izichange" and wd.get("method") == "crypto"
                  and wd.get("status") not in ("completed", "rejected", "validated")):
                await _reconcile_izichange_withdrawal(db, wd)
    if items:
        items = await db.withdrawals.find(
            {"user_id": user["id"]}, {"_id": 0},
        ).sort("created_at", -1).to_list(200)
    public_fields = (
        "id", "amount", "fee", "net_payout", "status", "method", "operator",
        "phone", "network", "asset_code", "wallet_address", "created_at",
    )
    public_items = []
    for item in items:
        public_item = {key: item[key] for key in public_fields if key in item}
        mismatch_pending = (
            item.get("status") not in ("completed", "validated", "rejected", "failed")
            and str(item.get("gateway_error_code") or "").startswith("moneyfusion_verified_")
        )
        if mismatch_pending:
            public_item["reconciliation_required"] = True
            public_item["reconciliation_message"] = (
                "Les informations vérifiées ne correspondent pas au retrait. "
                "Il reste bloqué pour vérification."
            )
        public_items.append(public_item)
    return public_items



@api.get("/transactions")
async def my_transactions(request: Request, user=Depends(get_current_user)):
    """Unified transaction history for the current user.

    Returns activations + payments + withdrawals + commissions + mission rewards,
    sorted by date (newest first), with a stable shape used by both the user UI
    and the admin "Historique" tab:
        {type, status, amount, fee?, net?, currency, label, ref, date,
         from_user_id?, from_username?, level?, meta}
    """
    db = request.app.state.db
    return await _build_transaction_history(db, user["id"])


TASK_ACTION_LABELS = {
    "like": "J’aime", "comment": "Commentaire", "share": "Partage",
    "follow": "Abonnement", "subscribe": "Abonnement", "view": "Visionnage",
    "join": "Adhésion", "install": "Installation",
}
MISSION_TYPE_LABELS = {
    "youtube": "YouTube", "tiktok": "TikTok", "instagram": "Instagram",
    "facebook": "Facebook", "questionnaire": "questionnaire",
}


async def _build_transaction_history(db, user_id: str) -> list[dict]:
    """Shared helper used by /transactions and /admin/users/{id}/transactions."""
    out: list[dict] = []

    # MLM commissions (level 1..12, direct or spillover)
    commissions = await db.commissions.find(
        {"user_id": user_id}, {"_id": 0},
    ).sort("created_at", -1).limit(1000).to_list(1000)
    from_ids = list({c["from_user_id"] for c in commissions if c.get("from_user_id")})
    from_users = {}
    if from_ids:
        async for member in db.users.find(
            {"id": {"$in": from_ids}}, {"_id": 0, "id": 1, "username": 1, "sponsor_id": 1},
        ):
            from_users[member["id"]] = member
    for c in commissions:
        from_uid = c.get("from_user_id")
        from_username = None
        from_sponsor_id = None
        from_user_exists = False
        if from_uid:
            fu = from_users.get(from_uid)
            if fu:
                from_user_exists = True
                from_username = fu.get("username")
                from_sponsor_id = fu.get("sponsor_id")
        kind = c.get("kind") or "direct"
        level = c.get("level")
        # User-facing label — strip all MLM jargon (Spillover / Parrain / Bénéficiaire).
        # "Vente niveau 1" = revenue earned from a user who registered with
        # the recipient's OWN referral link, regardless of the activation level or
        # the matrix spillover placement. The sponsor relationship is defined by
        # `users.sponsor_id` (immutable).
        #   Primary check   : from_user.sponsor_id == recipient user_id.
        #   Fallback (from_user deleted from DB): matrix.py guarantees that
        #     kind ∈ {direct, spillover_sponsor} with level == 1 means the
        #     recipient IS the direct sponsor of the new user.
        #   Otherwise a level (2..12) is used → "Vente niveau X".
        #   Lottery-related kinds keep their own dedicated labels.
        is_direct_sponsor = (
            (from_user_exists and from_sponsor_id == user_id)
            or (not from_user_exists and level == 1 and kind in ("direct", "spillover_sponsor"))
        )
        tx_type = f"commission_{kind}"
        ref = from_uid
        if kind == "special_task_reward":
            task = c.get("meta") or {}
            action = str(task.get("action_type") or "")
            label = " ".join(part for part in (
                "Tâche spéciale —", TASK_ACTION_LABELS.get(action, action),
                str(task.get("network") or "").capitalize(),
            ) if part)
            # A task reward is not a commission: it is listed with the tasks.
            tx_type, ref, from_uid, from_username = "mission", task.get("task_id"), None, None
        elif kind == "lottery_win":
            label = "Gain Loterie"
        elif kind == "lottery_entry":
            label = "Participation Loterie"
        elif kind == "lottery_loss":
            label = "Perte Loterie"
        elif is_direct_sponsor:
            label = "Commission — Vente niveau 1"
        elif level:
            label = f"Commission — Vente niveau {level}"
        else:
            label = "Commission — Vente"
        out.append({
            "type": tx_type,
            "status": "completed",
            "amount": float(c.get("amount", 0) or 0),
            "fee": None, "net": None, "currency": "XOF",
            "label": label,
            "ref": ref,
            "date": c.get("created_at"),
            "from_user_id": from_uid,
            "from_username": from_username,
            "level": level,
            "meta": {
                "kind": kind,
                "level": level,
                "upgrade_share": float(c.get("upgrade_share", 0) or 0),
                "profit_share": float(c.get("profit_share", 0) or 0),
                "from_user_id": from_uid,
                "from_username": from_username,
            },
        })

    # Activations (manual / crypto)
    async for a in db.activations.find({"user_id": user_id}, {"_id": 0}).sort("created_at", -1):
        out.append({
            "type": "activation",
            "status": a.get("status", "pending"),
            "amount": float(a.get("amount", 0) or 0),
            "fee": None, "net": None, "currency": "XOF",
            "label": f"Activation niveau {a.get('level', '?')}",
            "ref": a.get("id"),
            "date": a.get("created_at"),
            "level": a.get("level"),
            "meta": {
                "level": a.get("level"),
                "operator": a.get("operator"),
                "payment_method": a.get("payment_method"),
                "transaction_ref": a.get("transaction_ref"),
            },
        })

    # Automatic payment history.
    async for p in db.payments.find({"user_id": user_id}, {"_id": 0, "events": 0, "last_provider_payload": 0}).sort("created_at", -1):
        out.append({
            "type": "payment",
            "status": p.get("status", "pending"),
            "amount": float(p.get("amount", 0) or 0),
            "fee": None, "net": None, "currency": p.get("currency", "XOF"),
            "label": f"Paiement automatique niveau {p.get('level', '?')}",
            "ref": p.get("reference"),
            "date": p.get("created_at"),
            "level": p.get("level"),
            "meta": {
                "level": p.get("level"),
                "operator": p.get("service_label"),
                "phone": p.get("phone"),
                "country": p.get("country_code"),
                "transaction_ref": p.get("transaction_id"),
                "activation_done": p.get("activation_done"),
            },
        })

    # Withdrawals (MLM commissions)
    async for w in db.withdrawals.find({"user_id": user_id}, {"_id": 0}).sort("created_at", -1):
        is_crypto_withdrawal = w.get("method") == "crypto"
        withdrawal_asset = (
            w.get("asset_code") or w.get("network") or "USDT.BEP20"
            if is_crypto_withdrawal else "XOF"
        )
        out.append({
            "type": "withdrawal",
            "status": w.get("status", "pending"),
            "amount": float(w.get("amount", 0) or 0),
            "fee": float(w.get("fee", 0) or 0) if w.get("fee") is not None else None,
            "net": float(w.get("net_payout", 0) or 0) if w.get("net_payout") is not None else None,
            "currency": withdrawal_asset,
            "label": "Retrait crypto" if is_crypto_withdrawal else "Retrait des ventes",
            "ref": w.get("id"),
            "date": w.get("created_at"),
            "meta": {
                "withdrawal_type": "crypto" if is_crypto_withdrawal else "commissions",
                "operator": w.get("operator"),
                "phone": w.get("phone"),
                "country": w.get("country"),
                "network": w.get("network"),
                "wallet_address": w.get("wallet_address"),
                "full_name": w.get("full_name"),
                "reject_reason": w.get("reject_reason"),
            },
        })

    # Mission withdrawals (paid missions module — separate collection)
    try:
        async for w in db.mission_withdrawals.find({"user_id": user_id}, {"_id": 0}).sort("created_at", -1):
            out.append({
                "type": "withdrawal",
                "status": w.get("status", "pending"),
                "amount": float(w.get("amount", 0) or 0),
                "fee": float(w.get("fee", 0) or 0) if w.get("fee") is not None else None,
                "net": float(w.get("net_payout", 0) or 0) if w.get("net_payout") is not None else None,
                "currency": "XOF",
                "label": f"🎥 Retrait Mission ({w.get('wallet', '')})",
                "ref": w.get("id"),
                "date": w.get("created_at"),
                "meta": {
                    "withdrawal_type": "mission",
                    "wallet": w.get("wallet"),
                    "operator": w.get("operator"),
                    "phone": w.get("phone"),
                    "country": w.get("country"),
                    "network": w.get("network"),
                    "wallet_address": w.get("wallet_address"),
                    "full_name": w.get("full_name"),
                    "reject_reason": w.get("reject_reason"),
                },
            })
    except Exception:
        pass

    # Daily paid tasks (videos and questionnaire)
    completions = await db.mission_completions.find(
        {"user_id": user_id}, {"_id": 0},
    ).sort("completed_at", -1).limit(1000).to_list(1000)
    titles = {}
    mission_ids = list({m["mission_id"] for m in completions if m.get("mission_id")})
    if mission_ids:
        async for mission in db.missions.find(
            {"id": {"$in": mission_ids}}, {"_id": 0, "id": 1, "title": 1},
        ):
            titles[mission["id"]] = mission.get("title")
    for done in completions:
        kind_label = MISSION_TYPE_LABELS.get(done.get("mission_type"), "rémunérée")
        title = titles.get(done.get("mission_id"))
        out.append({
            "type": "mission",
            "status": "completed",
            "amount": float(done.get("reward", 0) or 0),
            "fee": None, "net": None, "currency": "XOF",
            "label": f"Tâche {kind_label}" + (f" — {title}" if title else ""),
            "ref": done.get("id"),
            "date": done.get("completed_at"),
            "meta": {"mission_id": done.get("mission_id"), "mission_type": done.get("mission_type")},
        })

    # Advertising tasks (like, comment, share); unpaid reservations are ignored.
    async for reward in db.ads_reactor_rewards.find(
        {"user_id": user_id, "status": {"$ne": "pending"}}, {"_id": 0},
    ).sort("created_at", -1).limit(1000):
        action = str(reward.get("action") or "")
        out.append({
            "type": "mission",
            "status": "completed",
            "amount": float(reward.get("amount", 0) or 0),
            "fee": None, "net": None, "currency": "XOF",
            "label": f"Tâche publicité — {TASK_ACTION_LABELS.get(action, action)}",
            "ref": reward.get("id"),
            "date": reward.get("created_at"),
            "meta": {"ad_id": reward.get("ad_id"), "action": action},
        })

    # Mission rewards (paid missions module, isolated wallet)
    try:
        async for mc in db.mission_claims.find(
            {"user_id": user_id, "status": {"$in": ["validated", "approved", "paid"]}},
            {"_id": 0},
        ).sort("created_at", -1):
            mission = None
            if mc.get("mission_id"):
                mission = await db.missions.find_one({"id": mc["mission_id"]}, {"_id": 0, "title": 1, "reward": 1})
            out.append({
                "type": "mission",
                "status": mc.get("status") or "validated",
                "amount": float(mc.get("reward") or (mission or {}).get("reward") or 0),
                "fee": None, "net": None, "currency": "XOF",
                "label": f"Mission rémunérée — {(mission or {}).get('title') or mc.get('mission_id', '')}",
                "ref": mc.get("id"),
                "date": mc.get("validated_at") or mc.get("created_at"),
                "meta": {
                    "mission_id": mc.get("mission_id"),
                    "title": (mission or {}).get("title"),
                },
            })
    except Exception:
        # mission_claims collection may not exist on older DBs
        pass

    try:
        async for salary in db.promoter_salary_periods.find(
            {"user_id": user_id, "status": "paid"}, {"_id": 0},
        ).sort("credited_at", -1):
            out.append({
                "type": "salary",
                "status": "paid",
                "amount": int(salary.get("amount") or 0),
                "fee": None,
                "net": None,
                "currency": "XOF",
                "label": "Salaire promoteur",
                "ref": salary.get("transaction_ref"),
                "date": salary.get("credited_at"),
                "meta": {
                    "period_key": salary.get("period_key"),
                    "sales_count": int(salary.get("sales_count") or 0),
                    "transaction_ref": salary.get("transaction_ref"),
                },
            })
    except Exception:
        # Older installations may not have initialized the salary collection yet.
        pass

    out.sort(key=lambda r: (r.get("date") or datetime.now(timezone.utc)), reverse=True)
    return out



# ============ COMMUNITY / ANNOUNCEMENTS (public-ish to logged-in users) ============

@api.get("/announcements")
async def list_announcements(request: Request, user=Depends(get_current_user)):
    db = request.app.state.db
    now = datetime.now(timezone.utc)
    items = await db.announcements.find(
        {"active": True}, {"_id": 0}
    ).sort("created_at", -1).to_list(50)
    out = []
    for a in items:
        if a.get("starts_at") and a["starts_at"] > now:
            continue
        if a.get("ends_at") and a["ends_at"] < now:
            continue
        out.append(a)
    return out


@api.get("/channels")
async def list_channels(request: Request, user=Depends(get_current_user)):
    db = request.app.state.db
    items = await db.channels.find({"active": True}, {"_id": 0}).to_list(50)
    return items



# ============ PAYMENTS (Secure Gateway) ============

import ashtecpay  # noqa: E402

# ---------------------------------------------------------------------------
# Payment gateway selector — admin configurable.
#
# `db.app_settings.payment_gateway` stores:
#   {
#     "active": "ashtec",              # legacy automatic gateway selector
#     "ashtec_enabled": bool,
#     "ashtec_api_key": str,             # masked when read (last 4 chars)
#   }
# Disabled providers never receive a fallback transaction.
# ---------------------------------------------------------------------------

_PG_DEFAULTS = {
    "active": "ashtec",
    "ashtec_enabled": False,
    "ashtec_api_key": "",
    # v27bc (2026-03-05) — AshTech Pay Direct API v1 requires a `user_id`
    # on every /v1/collect body and /v1/transaction query. It's the
    # merchant profile identifier associated with the Bearer key, visible
    # in the AshTech dashboard. Without it, every call returns 400
    # user_id_required. Loaded here with env fallback.
    "ashtec_user_id": "",
    # Ashtech Pay Direct v1.2 webhook — HMAC-SHA256 shared secret set on the
    # Ashtech merchant dashboard. Required to authenticate incoming webhooks.
    "ashtec_webhook_secret": "",
    "ashtec_operators": {},
    # Country matrix for pay-IN gateway selection.
    "country_matrix": {},
    # v27h (2026-02-20) — Biz-transPay (SoftPay) integration, TG only.
    # v27s (2026-02-24) — migrated to Integration API v1: dual-key auth
    # (public + secret) + webhook secret.
    "biztranspay_enabled": False,
    "biztranspay_payin_enabled": True,
    "biztranspay_payout_enabled": False,
    "biztranspay_public_key": "",
    "biztranspay_secret_key": "",
    "biztranspay_api_key": "",   # legacy field, kept for backward-compat
    "biztranspay_webhook_secret": "",
    # v27w (2026-02-24) — USDT.BEP20 crypto pay-in (parallel to Mobile Money)
    "biztranspay_crypto_enabled": True,
    "biztranspay_crypto_refund_address": "",
    # One global switch; USDT.BEP20 withdrawals are not country-scoped.
    "biztranspay_crypto_payout_enabled": False,
    # { "TG": { "tmoney_tg": bool, "moov_tg": bool }, "BJ": {...}, "BF": {...} }
    "biztranspay_countries": {},
}


async def _load_payment_gateway(db) -> dict:
    doc = await db.app_settings.find_one({"key": "payment_gateway"}, {"_id": 0}) or {}
    val = (doc.get("value") if isinstance(doc.get("value"), dict) else {}) or {}
    cfg = dict(_PG_DEFAULTS)
    for k in _PG_DEFAULTS.keys():
        if k in val:
            cfg[k] = val[k]
    if cfg["active"] != "ashtec":
        cfg["active"] = "ashtec"
    cfg["country_matrix"] = {
        k: v for k, v in (cfg.get("country_matrix") or {}).items()
        if k in ("ashtec", "biztranspay", "moneyfusion")
    }
    return cfg


def _mask_key(k: str) -> str:
    """Mask a non-sensitive key (e.g. public key) showing 4 leading + 4 trailing chars."""
    if not k or not isinstance(k, str):
        return ""
    if len(k) <= 8:
        return "*" * len(k)
    return k[:4] + "*" * (len(k) - 8) + k[-4:]


def _mask_secret_strict(k: str) -> str:
    """R1 (2026-03-04) — strict masking for SECRET material (secret_key,
    webhook_secret, api_key). Never exposes the prefix (which would leak
    whether the key is `sk_test_*` vs `sk_live_*`), only the last 4 chars.
    Returns "" if empty, otherwise a fixed 8-dot prefix + last 4 chars."""
    if not k or not isinstance(k, str):
        return ""
    if len(k) <= 4:
        return "•" * len(k)
    return "••••••••" + k[-4:]


# Payment gateway admin endpoints — declared right after the helper, before any
# of the legacy /settings/manual-payment routes to avoid the duplicate handler
# loaded later in the file from masking them.
from pydantic import BaseModel as _PGBaseModel  # noqa: E402


class PaymentGatewayUpdate(_PGBaseModel):
    active: Optional[str] = None              # "ashtec"
    ashtec_enabled: Optional[bool] = None
    ashtec_api_key: Optional[str] = None      # new key, or "" to keep, "DELETE" to clear
    # v27bc — AshTech Pay merchant user_id (mandatory for /v1/collect body
    # and /v1/transaction query). Admin pastes it from AshTech dashboard.
    ashtec_user_id: Optional[str] = None
    ashtec_webhook_secret: Optional[str] = None  # "" to keep, "DELETE" to clear
    # v27h — Biz-transPay (SoftPay)
    # v27s (2026-02-24) — Integration API v1 dual-key + webhook secret.
    biztranspay_enabled: Optional[bool] = None
    biztranspay_payin_enabled: Optional[bool] = None
    biztranspay_payout_enabled: Optional[bool] = None
    biztranspay_public_key: Optional[str] = None
    biztranspay_secret_key: Optional[str] = None
    biztranspay_api_key: Optional[str] = None   # legacy alias
    biztranspay_webhook_secret: Optional[str] = None
    biztranspay_crypto_enabled: Optional[bool] = None    # v27w
    biztranspay_crypto_refund_address: Optional[str] = None
    biztranspay_crypto_payout_enabled: Optional[bool] = None
    biztranspay_countries: Optional[dict] = None


# Note: the actual @admin_router routes are registered later in the file
# (after admin_router is created at L1348). See `_register_payment_gateway_routes`
# right after the admin_router instantiation.


from payment_exclusivity import configuration_write


def _register_payment_gateway_routes(router):
    async def provider_snapshot(db, collection: str, query: dict, *fields: str) -> dict:
        row = await db[collection].find_one(query, {"_id": 0}) or {}
        return {field: row.get(field) for field in fields}

    @router.get("/payment-gateways")
    async def admin_get_payment_gateways(request: Request):
        db = request.app.state.db
        cfg = await _load_payment_gateway(db)
        return {
            "active": cfg["active"],
            "ashtec": {
                "enabled": bool(cfg["ashtec_enabled"]),
                "configured": bool((cfg.get("ashtec_api_key") or "").strip()),
                "api_key_masked": _mask_secret_strict(cfg.get("ashtec_api_key") or ""),
                "user_id_set": bool((cfg.get("ashtec_user_id") or "").strip()
                                    or (os.environ.get("ASHTECH_USER_ID") or "").strip()),
                "user_id": _mask_secret_strict(cfg.get("ashtec_user_id") or ""),
                "webhook_secret_set": bool(
                    (os.environ.get("ASHTECPAY_WEBHOOK_SECRET") or "").strip()
                    or (cfg.get("ashtec_webhook_secret") or "").strip()
                ),
                "webhook_secret_masked": _mask_secret_strict(cfg.get("ashtec_webhook_secret") or ""),
            },
            "country_matrix": cfg.get("country_matrix") or {},
            # v27h — Biz-transPay
            # v27s (2026-02-24) — expose public_key & secret_key masks; add
            # webhook_url so the admin knows where to point the BTP dashboard.
            "biztranspay": {
                "enabled": bool(cfg.get("biztranspay_enabled")),
                "payin_enabled": bool(cfg.get("biztranspay_payin_enabled", True)),
                "payout_enabled": bool(cfg.get("biztranspay_payout_enabled")),
                "configured": bool(
                    ((cfg.get("biztranspay_secret_key") or "").strip()
                     or (cfg.get("biztranspay_api_key") or "").strip())
                    and (cfg.get("biztranspay_public_key") or "").strip()
                ),
                "public_key_masked": _mask_key(cfg.get("biztranspay_public_key") or ""),
                "secret_key_masked": _mask_secret_strict(
                    (cfg.get("biztranspay_secret_key") or "")
                    or (cfg.get("biztranspay_api_key") or "")
                ),
                "webhook_secret_set": bool((cfg.get("biztranspay_webhook_secret") or "").strip()),
                "webhook_secret_masked": _mask_secret_strict(cfg.get("biztranspay_webhook_secret") or ""),
                "webhook_url": (os.environ.get("PUBLIC_APP_URL") or "").rstrip("/") + "/api/webhooks/biztranspay"
                    if os.environ.get("PUBLIC_APP_URL") else "/api/webhooks/biztranspay",
                # v27w — USDT.BEP20 crypto sub-status
                "crypto_enabled": bool(cfg.get("biztranspay_crypto_enabled", True)),
                "crypto_refund_address": cfg.get("biztranspay_crypto_refund_address") or "",
                "crypto_payout_enabled": bool(cfg.get("biztranspay_crypto_payout_enabled", False)),
                "countries": cfg.get("biztranspay_countries") or {},
                "catalog_url": "/api/admin/biztranspay/catalog",
            },
        }

    @router.post(
        "/payment-gateways/secrets/reveal",
        dependencies=[Depends(require_admin_operation)],
    )
    async def admin_reveal_payment_gateway_secrets(
        request: Request, admin=Depends(require_admin),
    ):
        db = request.app.state.db
        cfg = await _load_payment_gateway(db)
        clear = {
            "ashtec_api_key": (cfg.get("ashtec_api_key") or "").strip()
                or os.environ.get("ASHTECPAY_API_KEY", "").strip(),
            "ashtec_user_id": (cfg.get("ashtec_user_id") or "").strip()
                or os.environ.get("ASHTECH_USER_ID", "").strip(),
            "ashtec_webhook_secret": (cfg.get("ashtec_webhook_secret") or "").strip()
                or os.environ.get("ASHTECPAY_WEBHOOK_SECRET", "").strip(),
            "biztranspay_public_key": (cfg.get("biztranspay_public_key") or "").strip()
                or os.environ.get("BIZTRANSPAY_PUBLIC_KEY", "").strip(),
            "biztranspay_secret_key": (
                (cfg.get("biztranspay_secret_key") or "").strip()
                or (cfg.get("biztranspay_api_key") or "").strip()
                or os.environ.get("BIZTRANSPAY_SECRET_KEY", "").strip()
                or os.environ.get("BIZTRANSPAY_API_KEY", "").strip()
            ),
            "biztranspay_webhook_secret": (cfg.get("biztranspay_webhook_secret") or "").strip()
                or os.environ.get("BIZTRANSPAY_WEBHOOK_SECRET", "").strip(),
        }
        await record_admin_operation_change(
            request, admin, "payment_provider_secrets_revealed", "payment-gateways",
            before={},
            after={key: value for key, value in clear.items() if value},
        )
        return clear

    @router.put("/payment-gateways/country-matrix", dependencies=[Depends(require_admin_operation)])
    @configuration_write
    async def admin_update_country_matrix(request: Request, admin=Depends(require_admin)):
        """Persist a per-gateway country toggle map:
           { "ashtec": { "TG": true, "BJ": true, "CI": false, ... } }"""
        body = await request.json()
        matrix = body.get("country_matrix") or body
        if not isinstance(matrix, dict):
            raise HTTPException(400, "country_matrix doit être un dict.")
        matrix = {k: v for k, v in matrix.items()
                  if k in ("ashtec", "biztranspay", "moneyfusion")}
        db = request.app.state.db
        current = await _load_payment_gateway(db)
        previous_matrix = current.get("country_matrix") or {}
        current["country_matrix"] = matrix
        from payment_exclusivity import validate_change
        await validate_change(db, flat_config=current)
        await db.app_settings.update_one(
            {"key": "payment_gateway"},
            {"$set": {
                "key": "payment_gateway",
                "value": current,
                "updated_at": datetime.now(timezone.utc),
                "updated_by": admin.get("username"),
            }},
            upsert=True,
        )
        await record_admin_operation_change(
            request, admin, "payment_gateway_country_matrix_updated", "payment-gateways",
            before={"country_matrix": previous_matrix},
            after={"country_matrix": matrix},
        )
        return {"ok": True, "country_matrix": matrix}

    @router.put("/payment-gateways", dependencies=[Depends(require_admin_operation)])
    @configuration_write
    async def admin_update_payment_gateways(
        body: PaymentGatewayUpdate, request: Request, admin=Depends(require_admin),
    ):
        db = request.app.state.db
        current = await _load_payment_gateway(db)
        new = dict(current)
        if body.active is not None:
            if body.active != "ashtec":
                raise HTTPException(400, "Passerelle automatique non prise en charge.")
            new["active"] = body.active
        if body.ashtec_enabled is not None:
            new["ashtec_enabled"] = bool(body.ashtec_enabled)
        if body.ashtec_api_key is not None:
            key = body.ashtec_api_key.strip()
            if key == "DELETE":
                new["ashtec_api_key"] = ""
            elif key:
                new["ashtec_api_key"] = key
        if body.ashtec_user_id is not None:
            uid = body.ashtec_user_id.strip()
            if uid == "DELETE":
                new["ashtec_user_id"] = ""
            elif uid:
                new["ashtec_user_id"] = uid
        if body.ashtec_webhook_secret is not None:
            sec = body.ashtec_webhook_secret.strip()
            if sec == "DELETE":
                new["ashtec_webhook_secret"] = ""
            elif sec:
                new["ashtec_webhook_secret"] = sec
        # ── Biz-transPay ──
        if body.biztranspay_enabled is not None:
            new["biztranspay_enabled"] = bool(body.biztranspay_enabled)
        if body.biztranspay_payin_enabled is not None:
            new["biztranspay_payin_enabled"] = bool(body.biztranspay_payin_enabled)
        if body.biztranspay_payout_enabled is not None:
            new["biztranspay_payout_enabled"] = bool(body.biztranspay_payout_enabled)
        # v27s — public / secret keys (Integration API v1 dual-key auth).
        if body.biztranspay_public_key is not None:
            k = body.biztranspay_public_key.strip()
            if k == "DELETE":
                new["biztranspay_public_key"] = ""
            elif k:
                new["biztranspay_public_key"] = k
        if body.biztranspay_secret_key is not None:
            k = body.biztranspay_secret_key.strip()
            if k == "DELETE":
                new["biztranspay_secret_key"] = ""
                new["biztranspay_api_key"] = ""   # also clear legacy alias
            elif k:
                new["biztranspay_secret_key"] = k
                new["biztranspay_api_key"] = k     # keep legacy alias in sync
        # Legacy field — kept for backward compatibility with older clients.
        if body.biztranspay_api_key is not None:
            k = body.biztranspay_api_key.strip()
            if k == "DELETE":
                new["biztranspay_api_key"] = ""
                new["biztranspay_secret_key"] = ""
            elif k:
                new["biztranspay_api_key"] = k
                new["biztranspay_secret_key"] = k
        if body.biztranspay_webhook_secret is not None:
            s = body.biztranspay_webhook_secret.strip()
            if s == "DELETE":
                new["biztranspay_webhook_secret"] = ""
            elif s:
                new["biztranspay_webhook_secret"] = s
        if body.biztranspay_crypto_refund_address is not None:
            a = body.biztranspay_crypto_refund_address.strip()
            if a and not re.fullmatch(r"0x[0-9a-fA-F]{40}", a):
                raise HTTPException(400, "Adresse USDT BEP20 invalide (format 0x… de 42 caractères).")
            new["biztranspay_crypto_refund_address"] = a
        if body.biztranspay_countries is not None:
            if isinstance(body.biztranspay_countries, dict):
                new["biztranspay_countries"] = body.biztranspay_countries
        # v27w — USDT.BEP20 crypto sub-toggle
        if body.biztranspay_crypto_enabled is not None:
            new["biztranspay_crypto_enabled"] = bool(body.biztranspay_crypto_enabled)
        if body.biztranspay_crypto_payout_enabled is not None:
            new["biztranspay_crypto_payout_enabled"] = bool(
                body.biztranspay_crypto_payout_enabled,
            )
        # Allow any subset of gateways to be enabled — including none at all.
        act = new["active"]
        chain = [
                 ("ashtec", new.get("ashtec_enabled"))]
        active_enabled = next((en for k, en in chain if k == act), False)
        if not active_enabled:
            first_enabled = next((k for k, en in chain if en), None)
            if first_enabled:
                new["active"] = first_enabled
        from payment_exclusivity import validate_change
        await validate_change(db, flat_config=new)
        await db.app_settings.update_one(
            {"key": "payment_gateway"},
            {"$set": {
                "key": "payment_gateway",
                "value": new,
                "updated_at": datetime.now(timezone.utc),
                "updated_by": admin.get("username"),
            }},
            upsert=True,
        )
        await record_admin_operation_change(
            request, admin, "payment_gateways_updated", "payment-gateways",
            before=current, after=new,
        )
        try:
            from biztranspay import invalidate_crypto_payout_catalog_cache
            invalidate_crypto_payout_catalog_cache()
        except Exception:
            pass
        # v27j — re-sync the normalized `payment_providers` collections so
        # that the router immediately reflects the admin's toggle changes
        # (master, PayIn, PayOut, per-provider). Best-effort.
        try:
            from payment_providers import sync_providers as _sync_pp
            await _sync_pp(db)
        except Exception:
            pass
        return await admin_get_payment_gateways(request)

    # ─── v27j (Phase 2) — Router admin endpoints ────────────────────
    @router.get("/payment-providers")
    async def admin_list_providers(request: Request):
        """Return providers + countries + operators from the normalized
        collections (Phase 2 source of truth for the router)."""
        db = request.app.state.db
        try:
            from btp_catalog import fetch_catalog as _btp_fc
            from payment_providers import sync_btp_catalog_rows as _btp_sync
            await _btp_sync(db, await _btp_fc(db, "deposit"), direction="deposit")
            await _btp_sync(db, await _btp_fc(db, "payout"), direction="payout")
        except Exception as _e:
            log.warning("btp catalog sync on admin list failed: %s", _e)
        try:
            from moneyfusion import refresh_catalog as _mf_refresh, sync_provider as _mf_sync
            await _mf_refresh(db)
            await _mf_sync(db)
        except Exception as _e:
            log.warning("MoneyFusion catalog sync on admin list failed: %s", _e)
        providers = [p async for p in db.payment_providers.find({}, {"_id": 0}).sort("priority", 1)]
        for p in providers:
            p["countries"] = [
                c async for c in db.payment_provider_countries.find(
                    {"provider_id": p["id"]}, {"_id": 0}
                ).sort("country_code", 1)
            ]
            for c in p["countries"]:
                c["operators"] = [
                    o async for o in db.payment_provider_operators.find(
                        {"provider_id": p["id"], "country_code": c["country_code"]},
                        {"_id": 0}
                    ).sort("operator_code", 1)
                ]
            p["payout_countries"] = [
                c async for c in db.payment_provider_payout_countries.find(
                    {"provider_id": p["id"]}, {"_id": 0}
                ).sort("country_code", 1)
            ]
            for c in p["payout_countries"]:
                c["operators"] = [
                    o async for o in db.payment_provider_payout_operators.find(
                        {"provider_id": p["id"], "country_code": c["country_code"]},
                        {"_id": 0},
                    ).sort("operator_code", 1)
                ]
        return {"providers": providers}

    @router.put("/payment-providers/{provider_id}/priority", dependencies=[Depends(require_admin_operation)])
    async def admin_set_priority(
        provider_id: str, request: Request, admin=Depends(require_admin),
    ):
        body = await request.json()
        try:
            prio = int(body.get("priority"))
        except Exception:
            raise HTTPException(400, "priority must be an integer")
        db = request.app.state.db
        before = await provider_snapshot(db, "payment_providers", {"id": provider_id}, "priority")
        from payment_router import set_priority
        ok = await set_priority(db, provider_id, prio)
        if not ok:
            raise HTTPException(404, "Provider not found")
        await record_admin_operation_change(
            request, admin, "payment_provider_priority_updated", provider_id,
            before=before, after={"priority": prio},
        )
        return {"ok": True, "priority": prio}

    @router.put("/payment-providers/{provider_id}/countries/{country_code}", dependencies=[Depends(require_admin_operation)])
    async def admin_toggle_country(
        provider_id: str, country_code: str, request: Request,
        admin=Depends(require_admin),
    ):
        body = await request.json()
        enabled = bool(body.get("enabled"))
        db = request.app.state.db
        query = {"provider_id": provider_id, "country_code": country_code.upper()}
        before = await provider_snapshot(db, "payment_provider_countries", query, "status")
        from payment_router import toggle_country
        ok = await toggle_country(db, provider_id, country_code, enabled)
        if not ok:
            raise HTTPException(404, "Country not found for this provider")
        await record_admin_operation_change(
            request, admin, "payment_provider_country_toggled",
            f"{provider_id}:{country_code}",
            before=before, after={"status": "active" if enabled else "inactive"},
        )
        return {"ok": True, "enabled": enabled}

    @router.put("/payment-providers/{provider_id}/{kind}/countries/{country_code}", dependencies=[Depends(require_admin_operation)])
    async def admin_toggle_direction_country(
        provider_id: str, kind: str, country_code: str, request: Request,
        admin=Depends(require_admin),
    ):
        if kind not in ("payin", "payout"):
            raise HTTPException(400, "Le sens doit être payin ou payout.")
        body = await request.json()
        enabled = bool(body.get("enabled"))
        db = request.app.state.db
        collection = "payment_provider_payout_countries" if kind == "payout" else "payment_provider_countries"
        query = {"provider_id": provider_id, "country_code": country_code.upper()}
        before = await provider_snapshot(db, collection, query, "status")
        from payment_router import toggle_country
        ok = await toggle_country(
            db, provider_id, country_code, enabled, kind=kind,
        )
        if not ok:
            raise HTTPException(404, "Pays introuvable dans ce catalogue.")
        await record_admin_operation_change(
            request, admin, "payment_provider_direction_country_toggled",
            f"{provider_id}:{kind}:{country_code}",
            before=before, after={"status": "active" if enabled else "inactive"},
        )
        return {"ok": True, "enabled": enabled, "kind": kind}

    @router.put("/payment-providers/{provider_id}/countries/{country_code}/mode", dependencies=[Depends(require_admin_operation)])
    async def admin_set_country_mode(
        provider_id: str, country_code: str, request: Request,
        admin=Depends(require_admin),
    ):
        body = await request.json()
        mode = str(body.get("mode") or "").strip().lower()
        db = request.app.state.db
        before = await provider_snapshot(
            db, "payment_provider_countries",
            {"provider_id": provider_id, "country_code": country_code.upper()}, "mode",
        )
        try:
            from payment_router import set_country_mode
            ok = await set_country_mode(db, provider_id, country_code, mode)
        except ValueError as ve:
            raise HTTPException(400, str(ve))
        if not ok:
            raise HTTPException(404, "Country not found for this provider")
        await record_admin_operation_change(
            request, admin, "payment_provider_country_mode_updated",
            f"{provider_id}:{country_code}",
            before={"mode": before.get("mode") or "automatic"}, after={"mode": mode},
        )
        return {"ok": True, "mode": mode}

    @router.put("/payment-providers/{provider_id}/{kind}/countries/{country_code}/mode", dependencies=[Depends(require_admin_operation)])
    async def admin_set_direction_country_mode(
        provider_id: str, kind: str, country_code: str, request: Request,
        admin=Depends(require_admin),
    ):
        if kind not in ("payin", "payout"):
            raise HTTPException(400, "Le sens doit être payin ou payout.")
        body = await request.json()
        mode = str(body.get("mode") or "").strip().lower()
        db = request.app.state.db
        collection = "payment_provider_payout_countries" if kind == "payout" else "payment_provider_countries"
        before = await provider_snapshot(
            db, collection,
            {"provider_id": provider_id, "country_code": country_code.upper()}, "mode",
        )
        try:
            from payment_router import set_country_mode
            ok = await set_country_mode(
                db, provider_id, country_code, mode, kind=kind,
            )
        except ValueError as ve:
            raise HTTPException(400, str(ve))
        if not ok:
            raise HTTPException(404, "Pays introuvable dans ce catalogue.")
        await record_admin_operation_change(
            request, admin, "payment_provider_direction_mode_updated",
            f"{provider_id}:{kind}:{country_code}",
            before={"mode": before.get("mode") or "automatic"}, after={"mode": mode},
        )
        return {"ok": True, "mode": mode, "kind": kind}

    @router.post("/activations/{reference}/validate-manual", dependencies=[Depends(require_admin_operation)])
    async def admin_validate_manual_activation(
        reference: str, request: Request, admin=Depends(require_admin),
    ):
        """v27l (Phase 4) — validate a `pending_manual_review` payment
        created by the manual-mode dispatcher. Runs the same idempotent
        activation path as the automatic gateways."""
        db = request.app.state.db
        p = await db.payments.find_one({"reference": reference}, {"_id": 0})
        if not p:
            raise HTTPException(404, "Paiement introuvable.")
        if p.get("activation_done"):
            return {"ok": True, "already_activated": True}
        if p.get("status") != "pending_manual_review":
            raise HTTPException(400, f"Ce paiement n'est pas en validation manuelle (status={p.get('status')}).")
        # Idempotent CAS: only proceed if activation_done is still not set.
        r = await db.payments.update_one(
            {"reference": reference, "activation_done": {"$ne": True}},
            {"$set": {"status": "paid", "manual_validated_at": datetime.now(timezone.utc),
                      "updated_at": datetime.now(timezone.utc)}},
        )
        if r.modified_count == 0:
            return {"ok": True, "already_activated": True}
        try:
            await activate_level(db, p["user_id"], int(p.get("level") or 1),
                                 source="manual_review")
            await db.payments.update_one(
                {"reference": reference},
                {"$set": {"activation_done": True, "status": "validated"}},
            )
        except Exception as e:
            await db.payments.update_one(
                {"reference": reference},
                {"$set": {"activation_error": str(e)[:300]}},
            )
            raise HTTPException(500, f"Erreur activation: {e}")
        await record_admin_operation_change(
            request, admin, "manual_payment_validated", reference,
            before={"status": p.get("status"), "user_id": p.get("user_id"),
                    "amount": p.get("amount"), "level": p.get("level")},
            after={"status": "validated", "user_id": p.get("user_id"),
                   "amount": p.get("amount"), "level": p.get("level")},
        )
        return {"ok": True, "activated": True}

    @router.post("/activations/{reference}/reject-manual", dependencies=[Depends(require_admin_operation)])
    async def admin_reject_manual_activation(
        reference: str, request: Request, admin=Depends(require_admin),
    ):
        db = request.app.state.db
        body = await request.json()
        reason = str(body.get("reason") or "manual_rejected")[:300]
        r = await db.payments.update_one(
            {"reference": reference, "status": "pending_manual_review"},
            {"$set": {"status": "rejected", "rejected_reason": reason,
                      "updated_at": datetime.now(timezone.utc)}},
        )
        if r.modified_count == 0:
            raise HTTPException(404, "Aucun paiement en attente manuelle avec cette référence.")
        previous = await db.payments.find_one(
            {"reference": reference},
            {"_id": 0, "user_id": 1, "amount": 1, "level": 1},
        ) or {}
        await record_admin_operation_change(
            request, admin, "manual_payment_rejected", reference,
            before={"status": "pending_manual_review", **previous},
            after={"status": "rejected", "user_id": previous.get("user_id"),
                   "amount": previous.get("amount"), "level": previous.get("level"),
                   "reason_provided": bool(body.get("reason"))},
        )
        return {"ok": True}

    @router.put("/payment-providers/{provider_id}/countries/{country_code}/operators/{operator_code}", dependencies=[Depends(require_admin_operation)])
    async def admin_toggle_operator(
        provider_id: str, country_code: str, operator_code: str, request: Request,
        admin=Depends(require_admin),
    ):
        body = await request.json()
        enabled = bool(body.get("enabled"))
        db = request.app.state.db
        query = {"provider_id": provider_id, "country_code": country_code.upper(),
                 "operator_code": operator_code}
        before = await provider_snapshot(db, "payment_provider_operators", query, "status")
        from payment_router import toggle_operator
        ok = await toggle_operator(
            db, provider_id, country_code, operator_code, enabled,
        )
        if not ok:
            raise HTTPException(404, "Operator not found for this provider/country")
        await record_admin_operation_change(
            request, admin, "payment_provider_operator_toggled",
            f"{provider_id}:{country_code}:{operator_code}",
            before=before, after={"status": "active" if enabled else "inactive"},
        )
        return {"ok": True, "enabled": enabled}

    @router.put("/payment-providers/{provider_id}/{kind}/countries/{country_code}/operators/{operator_code}", dependencies=[Depends(require_admin_operation)])
    async def admin_toggle_direction_operator(
        provider_id: str, kind: str, country_code: str, operator_code: str,
        request: Request, admin=Depends(require_admin),
    ):
        if kind not in ("payin", "payout"):
            raise HTTPException(400, "Le sens doit être payin ou payout.")
        body = await request.json()
        enabled = bool(body.get("enabled"))
        db = request.app.state.db
        collection = "payment_provider_payout_operators" if kind == "payout" else "payment_provider_operators"
        query = {"provider_id": provider_id, "country_code": country_code.upper(),
                 "operator_code": operator_code}
        before = await provider_snapshot(db, collection, query, "status")
        from payment_router import toggle_operator
        ok = await toggle_operator(
            db, provider_id, country_code, operator_code,
            enabled, kind=kind,
        )
        if not ok:
            raise HTTPException(404, "Opérateur introuvable dans ce catalogue.")
        await record_admin_operation_change(
            request, admin, "payment_provider_direction_operator_toggled",
            f"{provider_id}:{kind}:{country_code}:{operator_code}",
            before=before, after={"status": "active" if enabled else "inactive"},
        )
        return {"ok": True, "enabled": enabled, "kind": kind}

    @router.get("/payment-router/logs")
    async def admin_router_logs(request: Request, limit: int = 50):
        db = request.app.state.db
        items = [
            l async for l in db.payment_router_logs.find({}, {"_id": 0})
            .sort("created_at", -1).limit(int(min(200, max(1, limit))))
        ]
        return {"items": items}

from pydantic import BaseModel, Field  # noqa: E402


def _new_order_id() -> str:
    return f"SPV-{uuid.uuid4().hex[:12].upper()}"


async def _record_payment_event(db, *, ref: str, new_status: str, payload: dict, source: str):
    await db.payments.update_one(
        {"reference": ref},
        {
            "$set": {
                "status": new_status,
                "updated_at": datetime.now(timezone.utc),
                "last_provider_payload": payload,
            },
            "$push": {
                "events": {
                    "status": new_status,
                    "source": source,
                    "received_at": datetime.now(timezone.utc),
                    "payload": payload,
                }
            },
        },
    )


@api.get("/payments/{reference}/status")
async def user_payment_status(reference: str, request: Request, user=Depends(get_current_user)):
    """User-facing status check + auto-activation.

    On each poll, if the payment is still `processing`/`pending`, we ACTIVELY
    re-verify against the supported gateway before returning.
    This eliminates the "stuck en attente" scenario caused by lost/rejected
    webhooks: even if no webhook ever arrives, the polling itself confirms
    the payment and triggers activation instantly.
    """
    db = request.app.state.db
    p = await db.payments.find_one({"reference": reference}, {"_id": 0})
    if not p:
        raise HTTPException(404, "Paiement introuvable")
    if p.get("user_id") != user.get("id"):
        raise HTTPException(403, "Ce paiement n'appartient pas à votre compte")

    gw = p.get("gateway") or p.get("provider")
    if gw == "moneyfusion":
        from moneyfusion import payin_status
        return await payin_status(reference, request, user)
    if gw == "biztranspay" and p.get("kind") != "activation_crypto":
        from biztranspay import biztranspay_status
        return await biztranspay_status(reference, request, user)
    current_status = str(p.get("status") or "").lower()
    # Biz-transPay live status poll.
    if gw == "biztranspay" and current_status in ("processing", "pending"):
        try:
            from biztranspay import _get_api_key as _btp_key, _get as _btp_get
            intent_id = p.get("provider_intent_id")
            key = await _btp_key(db)
            if intent_id and key:
                r = await _btp_get(f"/payments/{intent_id}/status", key)
                if r.status_code < 400:
                    jd = r.json()
                    remote = str(jd.get("status") or "").lower()
                    if remote == "paid":
                        await db.payments.update_one(
                            {"reference": reference, "activation_done": {"$ne": True}},
                            {"$set": {"status": "paid",
                                      "biztranspay_status": remote,
                                      "poll_verified_at": datetime.now(timezone.utc),
                                      "updated_at": datetime.now(timezone.utc)}},
                        )
                        p = await db.payments.find_one({"reference": reference}, {"_id": 0}) or p
                    elif remote == "failed":
                        await db.payments.update_one(
                            {"reference": reference},
                            {"$set": {"status": "rejected", "biztranspay_status": remote,
                                      "updated_at": datetime.now(timezone.utc)}},
                        )
                        p = await db.payments.find_one({"reference": reference}, {"_id": 0}) or p
        except Exception as exc:
            log.warning("poll biztranspay status failed ref=%s: %s", reference, exc)

    out = {
        "reference": reference,
        "status": p.get("status"),
        "level": p.get("level"),
        "activation_done": bool(p.get("activation_done")),
        "amount": p.get("amount"),
        "currency": p.get("currency"),
    }
    # Apply provider-confirmed service purchases without sending them through
    # the account-activation path.
    if (p.get("kind") in ("ads", "special_task", "lottery_entry")
            and p.get("status") in ("paid", "validated")
            and not p.get("activation_done")):
        try:
            from payment_purchases import complete_paid_purchase
            result = await complete_paid_purchase(db, p, source=str(gw or "gateway"))
            await db.payments.update_one(
                {"reference": reference},
                {"$set": {"status": result.get("status", "paid"),
                          "activation_done": True,
                          "updated_at": datetime.now(timezone.utc)}},
            )
            p = await db.payments.find_one({"reference": reference}, {"_id": 0}) or p
            out.update({
                "status": p.get("status"),
                "activation_done": bool(p.get("activation_done")),
                "registered": result.get("registered", False),
                "already_registered": result.get("already_registered", False),
                "manual_refund_required": result.get("manual_refund_required", False),
            })
        except Exception as exc:
            log.exception("service payment reconciliation failed ref=%s: %s", reference, exc)

    # ── Auto-activate any paid/validated payment that hasn't been activated
    #    yet (webhook lost, first-time hit, etc.).
    if (p.get("status") in ("paid", "validated")) and not p.get("activation_done"):
        try:
            # Resolve a WHITELISTED activation source for matrix.activate_level
            # (bug 2026-09-07 v7 — free-form strings like "poll_return" were
            # rejected by the security whitelist and silently blocked the
            # activation, leaving users in the ACTIVE-but-lvl-0 ghost state).
            gw_raw = str(p.get("gateway") or p.get("provider") or "").lower()
            _WL = {"ashtecpay", "sendavapay", "izichange", "biztranspay"}
            src = gw_raw if gw_raw in _WL else "gateway_return"
            await activate_level(db, p["user_id"], int(p.get("level") or 1), source=src)
            await db.payments.update_one(
                {"reference": reference},
                {"$set": {"activation_done": True, "status": "validated",
                          "updated_at": datetime.now(timezone.utc)},
                 "$unset": {"activation_error": ""}},
            )
            out["status"] = "validated"
            out["activation_done"] = True
            out["activated_now"] = True
            log.info("ACTIVATION_COMPLETED source=poll user=%s ref=%s level=%s",
                     p["user_id"], reference, p.get("level"))
        except Exception as exc:
            log.exception("ACTIVATION_FAILED source=poll ref=%s: %s", reference, exc)
            out["activation_error"] = str(exc)
    return out


# ────────────────────────────────────────────────────────────────────────
# Payment security utilities shared by supported integrations.
# ────────────────────────────────────────────────────────────────────────
import hmac as _hmac
import hashlib as _hashlib
import json as _json


async def pick_gateway_for_country(db, country: str) -> Optional[str]:
    """Cascade based on admin's `active` preference AND per-gateway coverage.

    v27j (Phase 2) — délègue au PaymentProviderRouter qui lit les
    collections normalisées `payment_providers` + `payment_provider_countries`.
    Le legacy `country_matrix` reste consulté en fallback si le router
    ne trouve aucun candidat (garde-fou pour les installations anciennes
    qui n'ont pas encore synchronisé les collections).
    """
    country = (country or "").upper()

    # v27j — router path (Phase 2). Any router exception falls back to the
    # legacy cascade below so we never regress a working payment flow.
    try:
        from payment_router import pick_provider, log_decision
        result = await pick_provider(db, kind="payin", country=country)
        pid = (result or {}).get("provider_id")
        await log_decision(db, kind="payin", country=country, operator=None, result=result)
        if pid:
            return pid
    except Exception as e:
        log.warning("payment_router pick_provider (payin) failed: %s", e)

    # Legacy cascade (kept as safety net — will be removed in Phase 4).
    cfg = await _load_payment_gateway(db)
    matrix = cfg.get("country_matrix") or {}

    # Biz-transPay TG override (legacy — router already handled this above).
    if country == "TG" and cfg.get("biztranspay_enabled") \
            and cfg.get("biztranspay_payin_enabled", True):
        api_key_ok = bool((cfg.get("biztranspay_api_key") or "").strip()
                          or (os.environ.get("BIZTRANSPAY_API_KEY") or "").strip())
        if api_key_ok:
            return "biztranspay"

    order = ["ashtec"]

    # Pre-load Ashtec coverage lazily.
    _ashtec_countries = None
    def _ashtec_supports(cc: str) -> bool:
        nonlocal _ashtec_countries
        if _ashtec_countries is None:
            try:
                from ashtec_activation import COUNTRIES as _AC  # type: ignore
                _ashtec_countries = set(_AC.keys())
            except Exception:
                _ashtec_countries = set()
        return cc in _ashtec_countries

    for gw in order:
        if not bool(cfg.get(f"{gw}_enabled")):
            continue
        gw_matrix = matrix.get(gw) or {}
        if country in gw_matrix and gw_matrix[country] is False:
            continue
        # NEW — coverage check: don't route to a gateway that has no operator
        # mapping for this country (otherwise activate() throws 400 later).
        if gw == "ashtec":
            if not _ashtec_supports(country):
                continue
        return gw
    return None


def _payout_route_reason(result: Optional[dict]) -> str:
    attempts = (result or {}).get("attempts") or []
    reason_labels = {
        "operator_not_supported_or_disabled": "L’opérateur n’est pas activé ou n’est pas disponible dans le catalogue de retraits.",
        "country_not_supported_or_disabled": "Le pays n’est pas activé dans un catalogue de retraits.",
        "payout_disabled": "Les retraits automatiques sont désactivés chez le prestataire.",
        "payout_not_configured": "La configuration des retraits du prestataire est incomplète.",
        "missing_api_key": "Les clés API requises par le prestataire ne sont pas configurées.",
        "missing_credentials": "Les identifiants requis par le prestataire ne sont pas configurés.",
        "payout_unsupported": "Ce prestataire ne prend pas en charge les retraits automatiques.",
    }
    for attempt in attempts:
        label = reason_labels.get(str(attempt.get("reason") or ""))
        if label:
            return label
    return "Aucun prestataire de retrait automatique n’est configuré pour ce pays et cet opérateur. Le retrait reste en attente de traitement manuel."


async def resolve_payout_gateway_for_country(
    db, country: str, operator: Optional[str] = None,
) -> dict:
    """Return the assigned provider plus a safe admin-facing failure reason."""
    country = (country or "").upper()
    result = None
    try:
        from payment_router import pick_provider, log_decision
        result = await pick_provider(
            db, kind="payout", country=country, operator=operator or None,
        )
        pid = (result or {}).get("provider_id")
        if pid:
            await log_decision(db, kind="payout", country=country,
                               operator=operator or None, result=result)
            return {"provider_id": pid, "attempts": (result or {}).get("attempts") or [],
                    "reason": None}
        await log_decision(db, kind="payout", country=country,
                           operator=operator or None, result=result)
    except Exception as e:
        log.warning("payment_router pick_provider (payout) failed: %s", e)
        detail = getattr(e, "detail", None)
        if operator:
            return {"provider_id": None, "attempts": [],
                    "reason": str(detail or "Conflit de routage Mobile Money.")[:240]}

    if operator:
        return {"provider_id": None, "attempts": (result or {}).get("attempts") or [],
                "reason": _payout_route_reason(result)}

    # Keep the legacy Togo route only for country-only diagnostics; a
    # withdrawal with a physical operator never falls back to another route.
    cfg = await _load_payment_gateway(db)
    if country == "TG" and cfg.get("biztranspay_enabled") and cfg.get("biztranspay_payout_enabled"):
        if (cfg.get("biztranspay_api_key") or "").strip() \
                or (os.environ.get("BIZTRANSPAY_API_KEY") or "").strip():
            return {"provider_id": "biztranspay", "attempts": [], "reason": None}
    return {"provider_id": None, "attempts": (result or {}).get("attempts") or [],
            "reason": _payout_route_reason(result)}


async def pick_payout_gateway_for_country(db, country: str, operator: Optional[str] = None) -> Optional[str]:
    """Return the P-Out provider; operator-specific routes never fall back."""
    result = await resolve_payout_gateway_for_country(db, country, operator)
    return result.get("provider_id")


@api.get("/admin/payment-gateways/route-check")
async def admin_route_check(request: Request, country: str, admin=Depends(require_admin)):
    db = request.app.state.db
    cc = country.upper()
    gw_in = await pick_gateway_for_country(db, cc)
    gw_out = await pick_payout_gateway_for_country(db, cc)
    return {
        "country": cc,
        "gateway": gw_in, "available": gw_in is not None,   # legacy alias
        "payin_gateway": gw_in,
        "payout_gateway": gw_out,
    }




# ═══════════════════════════════════════════════════════════════════════
# Reconciliation of supported payments after lost webhooks.
# ═══════════════════════════════════════════════════════════════════════

async def _automatic_payment_reconcile_once(db) -> dict:
    from datetime import datetime as _dt, timezone as _tz, timedelta as _td
    now = _dt.now(_tz.utc)
    cutoff = now - _td(seconds=90)
    expiration_cutoff = now - _td(minutes=30)
    stale_cutoff = now - _td(hours=24)  # older than 24h → give up

    # ── Step 1: verify all still-processing payments against the gateway.
    # Existing payment records use either `provider` or `gateway` — cover
    # BOTH field names or Ashtec payments never get reconciled.
    cur = db.payments.find({
        "$or": [
            {"gateway": "ashtecpay"},
            {"provider": "ashtecpay"},
        ],
        "status": {"$in": ["processing", "pending"]},
        "activation_done": {"$ne": True},
        "created_at": {"$lt": cutoff, "$gt": stale_cutoff},
    }).limit(50)
    checked = activated = expired = 0
    async for p in cur:
        checked += 1
        gw = p.get("gateway") or p.get("provider")
        pay_id = p.get("transaction_id") or p.get("provider_reference") or p["reference"]
        internal = None
        try:
            if gw == "ashtecpay":
                from ashtec_activation import _get_api_key as _ash_key  # type: ignore
                ak = await _ash_key(db)
                if ak and p.get("transaction_id"):
                    import ashtecpay as _ash  # type: ignore
                    resp = await _ash.verify_payment(api_key=ak, transaction_id=p["transaction_id"])
                    internal = _ash.normalize_status(resp.get("status") or "")
                else:
                    resp = {}
        except Exception as e:
            log.warning("reconcile: verify failed gw=%s ref=%s err=%s",
                        gw, p["reference"], e)
            continue

        if internal == "paid":
            upd = await db.payments.update_one(
                {"reference": p["reference"], "activation_done": {"$ne": True}},
                {"$set": {"status": "paid", "updated_at": now,
                          "reconcile_at": now, "reconcile_response": resp}},
            )
            if upd.modified_count > 0:
                try:
                    # Resolve WHITELISTED source (bug v7 — matrix.activate_level
                    # rejects free-form strings like f"reconcile:{ref}").
                    gw_raw = str(p.get("gateway") or p.get("provider") or "").lower()
                    _WL = {"ashtecpay", "sendavapay", "izichange", "biztranspay"}
                    src = gw_raw if gw_raw in _WL else "gateway_return"
                    await activate_level(db, p["user_id"], int(p.get("level") or 1),
                                         source=src)
                    # NOTE: do NOT pre-flip `user.status` to "active" here —
                    # activate_level does both max_level AND status in a
                    # single atomic $set. Splitting them caused the
                    # "ACTIVE but max_level=0" ghost state when activate_level
                    # raised afterwards (bug 2026-09-07 v4).
                    await db.payments.update_one(
                        {"reference": p["reference"]},
                        {"$set": {"activation_done": True, "status": "validated"},
                         "$unset": {"activation_error": ""}},
                    )
                    activated += 1
                    log.info("reconcile: activated user=%s ref=%s gw=%s",
                             p["user_id"], p["reference"], gw)
                except Exception as e:
                    await db.payments.update_one(
                        {"reference": p["reference"]},
                        {"$set": {"activation_error": str(e)[:300]}},
                    )
        elif internal == "failed":
            await db.payments.update_one(
                {"reference": p["reference"]},
                {"$set": {"status": "rejected", "updated_at": now,
                          "rejected_reason": "gateway_failed",
                          "reconcile_at": now}},
            )

    # Expire supported pending payments older than 30 minutes.
    exp_res = await db.payments.update_many(
        {"$or": [
            {"gateway": "ashtecpay"},
            {"provider": "ashtecpay"},
         ],
         "status": {"$in": ["processing", "pending"]},
         "activation_done": {"$ne": True},
         "created_at": {"$lt": expiration_cutoff}},
        {"$set": {"status": "expired", "updated_at": now,
                  "rejected_reason": "timeout_30min",
                  "expired_at": now}},
    )
    expired = exp_res.modified_count
    if expired > 0:
        log.info("reconcile: expired %d stale activations after 30 min", expired)
    return {"checked": checked, "activated": activated, "expired": expired}


# ═══════════════════════════════════════════════════════════════════════
# Unified admin activation tracker — same status buckets for ALL gateways.
# ═══════════════════════════════════════════════════════════════════════

@api.get("/admin/activations/unified")
async def admin_list_activations_unified(
    request: Request, admin=Depends(require_admin),
    bucket: str = "pending", limit: int = 100,
):
    """Return activations grouped by unified status bucket:
       - `pending`   → paiement lancé, non confirmé, non expiré (< 30 min)
       - `validated` → paiement confirmé + compte activé
       - `rejected`  → refusé, échoué, ou expiré à 30 min

    Includes historical automatic payments, sorted newest first.
    """
    db = request.app.state.db
    # Read either field so the financial history remains accessible.
    gw_filter = {"$or": [
        {"gateway": {"$type": "string"}},
        {"provider": {"$type": "string"}},
    ]}
    q_map = {
        "pending":   {**gw_filter, "status": {"$in": ["processing", "pending"]},
                      "activation_done": {"$ne": True}},
        "validated": {**gw_filter, "activation_done": True},
        "rejected":  {**gw_filter, "status": {"$in": ["failed", "rejected", "expired"]}},
    }
    q = q_map.get(bucket, q_map["pending"])
    rows = await db.payments.find(q, {"_id": 0}).sort("created_at", -1).limit(min(500, max(1, limit))).to_list(length=None)
    return {"bucket": bucket, "count": len(rows), "items": rows}


@api.post(
    "/admin/activations/reconcile",
    dependencies=[Depends(require_admin_operation)],
)
async def admin_activations_reconcile(request: Request, admin=Depends(require_admin)):
    """Manual sweep — verify pending, activate paid, expire >30min."""
    db = request.app.state.db
    r = await _automatic_payment_reconcile_once(db)
    await record_admin_operation_change(
        request, admin, "admin_activations_reconciled", "automatic-payments",
        before={"pending_checked": r.get("checked")},
        after={"activated": r.get("activated"), "expired": r.get("expired")},
    )
    return {"ok": True, **r}





async def _automatic_payment_reconciliation_loop(db):
    import asyncio as _a
    while True:
        try:
            r = await _automatic_payment_reconcile_once(db)
            if r["activated"] > 0:
                log.info("Automatic payment reconciliation: %s", r)
        except Exception as e:
            log.exception("Automatic payment reconciliation loop error: %s", e)
        await _a.sleep(60)


class ActivateIn(_PGBaseModel):
    method: str                     # "mobile" | "crypto"
    country: Optional[str] = None   # required for mobile
    operator: Optional[str] = None  # required for mobile — service_id (as string)
    phone: Optional[str] = None     # required for mobile
    # v27w (2026-02-24) — optional crypto provider selector: "izichange" (default)
    # or "biztranspay". Only read when method == "crypto".
    provider: Optional[str] = None
    # v27az (2026-03-05) — Orange BF deposit requires an OTP generated by
    # the user via `*144*4*6*{amount}#`. When the frontend re-submits with
    # the OTP code, we forward it to Biz-transPay.
    otp: Optional[str] = None
    ussd_authorized: bool = False


@api.post("/payments/activate")
async def payments_activate(
    body: ActivateIn, request: Request, user=Depends(get_current_user),
):
    """Server-side routing: given {method, country, operator, phone} the
    backend picks the correct gateway and calls its `initiate` handler.

    v27k (2026-02-14) — password confirm removed from the UX per product
    request. Auth is still enforced (JWT via `get_current_user`), and the
    real activation only happens after webhook confirmation of the actual
    payment. Removing the extra password prompt does not weaken this.
    """
    db = request.app.state.db
    method = (body.method or "").lower().strip()
    if method not in ("mobile", "crypto"):
        raise HTTPException(400, "Méthode invalide (mobile | crypto).")
    if user.get("max_level", 0) >= 1:
        raise HTTPException(400, "Votre niveau 1 est déjà activé.")

    # ── CRYPTO ── delegated to IziChangePay OR Biz-transPay (v27w).
    # The user can force a specific crypto provider via `provider` in the
    # body (frontend picks it based on the operator card tapped). If not
    # provided, we default to izichange for backward-compat.
    if method == "crypto":
        wanted_provider = (getattr(body, "provider", None) or "izichange").lower()
        if wanted_provider == "biztranspay":
            try:
                from biztranspay import biztranspay_crypto_create, BtpCryptoCreate
                r = await biztranspay_crypto_create(BtpCryptoCreate(level=1), request, user)
                return {
                    "reference": r.get("reference"),
                    "gateway": "biztranspay", "method": "crypto",
                    "status": "processing",
                    "deposit_address": r.get("deposit_address"),
                    "qr_data": r.get("qr_data") or r.get("deposit_address"),
                    "amount": r.get("amount_to_send") or r.get("amount"),
                    "asset_code": r.get("asset_code") or "USDT.BEP20",
                    "network": r.get("network") or "BEP20",
                    "memo": r.get("memo"),
                    "expires_at": r.get("expires_at"),
                }
            except HTTPException:
                raise
            except Exception as e:
                raise HTTPException(503, f"Biz-transPay Crypto indisponible : {e}")
        try:
            from izichange import create_crypto_charge, CryptoCreate as _IziCryptoCreate
            r = await create_crypto_charge(_IziCryptoCreate(level=1), request, user)
            # Normalize the response to the pay.tsx contract.
            return {
                "reference": r.get("reference"),
                "gateway": "izichange", "method": "crypto",
                "status": "processing",
                "deposit_address": r.get("deposit_address"),
                "qr_data": r.get("deposit_address"),
                "amount": r.get("amount_to_send"),
                "asset_code": r.get("coin"),
                "network": r.get("network"),
                "memo": r.get("memo"),
                "expires_at": r.get("expires_at"),
            }
        except HTTPException:
            raise
        except Exception as e:
            raise HTTPException(503, f"Passerelle Crypto indisponible : {e}")

    # Mobile payments use only supported gateways.
    cc = (body.country or "").upper().strip()
    op = (body.operator or "").strip()
    phone = (body.phone or "").strip()
    if not cc or not op or not phone:
        raise HTTPException(400, "Pays, opérateur et numéro requis.")
    pending = await db.payments.find_one({
        "user_id": user["id"], "activation_done": {"$ne": True},
        "status": {"$in": ["pending", "processing", "unknown", "paid", "validated", "pending_manual_review"]},
        "$or": [{"kind": "activation"}, {"provider": "moneyfusion", "level": 1}],
    }, {"_id": 0})
    if pending:
        return {
            "reference": pending["reference"],
            "gateway": pending.get("gateway") or pending.get("provider"),
            "method": "mobile", "status": pending.get("status") or "pending",
            "redirect_url": pending.get("payment_url") or pending.get("redirect_url"),
            "message": "Un paiement est déjà en cours. Son prestataire d’origine poursuit la vérification ; aucun nouveau paiement n’a été envoyé.",
        }
    from payment_router import pick_provider, log_decision
    _routed = await pick_provider(db, kind="payin", country=cc, operator=op)
    await log_decision(db, kind="payin", country=cc, operator=op, result=_routed, user_id=user["id"])
    gw = (_routed or {}).get("provider_id")
    op = (_routed or {}).get("operator_code") or op
    if not gw:
        raise HTTPException(400, "Aucun prestataire actif et configuré pour ce pays et cet opérateur.")

    # v27l (Phase 4) — Manual mode dispatch.
    # If the router picked a provider whose country_row.mode == "manual",
    # we DO NOT hit the gateway. We create a `pending_manual_review`
    # payment doc that admin then validates from the Activations tab.
    _mode = (_routed or {}).get("mode") or "automatic"
    _routed_pid = gw
    if _mode == "manual" and _routed_pid:
        order_id = _new_order_id()
        now = datetime.now(timezone.utc)
        amount = _mobile_activation_amount("XOF")
        await db.payments.insert_one({
            "reference": order_id, "user_id": user["id"], "username": user["username"],
            "email": user["email"], "level": 1, "amount": amount, "currency": "XOF",
            "gateway": _routed_pid, "provider": _routed_pid,
            "country": cc, "operator": op, "phone": phone,
            "manual_mode": True,
            "status": "pending_manual_review",
            "created_at": now, "updated_at": now,
        })
        return {"reference": order_id, "gateway": _routed_pid,
                "method": "mobile", "status": "pending_manual_review",
                "manual": True,
                "message": "Paiement en attente de validation manuelle par l'administration."}

    if gw == "moneyfusion":
        from moneyfusion import initiate_payin, PayInRequest
        result = await initiate_payin(PayInRequest(country_code=cc, phone=phone), request, user)
        return {"reference": result["reference"], "gateway": "moneyfusion", "method": "mobile",
                "status": result.get("status") or "pending", "redirect_url": result["url"],
                "message": "Terminez le paiement sur la page sécurisée MoneyFusion."}

    if (gw == "ashtec"):
        try:
            from ashtec_activation import create_ashtec_payment  # type: ignore
            # v20 — mobile-money Level 1 activation = 2 650 FCFA.
            _svc_curr = "XOF"
            _country = COUNTRIES.get(cc) if isinstance(COUNTRIES, dict) else None
            if isinstance(_country, dict):
                _svc_curr = _country.get("currency") or "XOF"
            amount = _mobile_activation_amount(_svc_curr)
            r = await create_ashtec_payment(
                db=db, user=user, kind="activation",
                amount=amount, country_code=cc,
                operator=op, phone=phone,
                extra_row={"level": 1},
            )
            return {"reference": r.get("reference"), "gateway": "ashtec",
                    "method": "mobile", "status": r.get("status") or "processing"}
        except HTTPException:
            raise
        except Exception as e:
            raise HTTPException(503, f"Passerelle Ashtec indisponible : {e}")

    if gw == "biztranspay":
        # Pass the exact operator code from the activation catalog through to
        # Biz-transPay; the provider refreshes and verifies it against its
        # current deposit catalog before quoting or creating a deposit.
        # v27az — forward optional `otp` so Orange BF users can confirm.
        try:
            from biztranspay import biztranspay_activation, BtpActivationIn  # type: ignore
            r = await biztranspay_activation(
                BtpActivationIn(country_code=cc, operator=op, phone=phone,
                                otp=getattr(body, "otp", None),
                                ussd_authorized=body.ussd_authorized),
                request, user,
            )
            return {"reference": r.get("reference"),
                    "gateway": "biztranspay", "method": "mobile",
                    "redirect_url": r.get("redirect_url"), "message": r.get("message"),
                    "status": r.get("status") or "processing"}
        except HTTPException:
            raise
        except Exception as e:
            raise HTTPException(503, f"Passerelle Biz-transPay indisponible : {e}")

    raise HTTPException(500, "Passerelle inconnue.")


@api.get("/payments/catalog")
async def payments_catalog(request: Request):
    """Unified public catalog for the simplified /(app)/pay page.

    Returns per method the countries + operators the CURRENT gateway config
    can serve. The frontend renders ONLY this — no gateway names exposed.
    """
    db = request.app.state.db
    cfg = await _load_payment_gateway(db)
    matrix_all = cfg.get("country_matrix") or {}

    # Mobile catalogue from supported, enabled integrations.
    mobile_countries: list = []
    seen = set()
    # Merge Ashtec countries — only for countries not already covered.
    if cfg.get("ashtec_enabled"):
        try:
            from ashtec_activation import COUNTRIES as ASHTEC_COUNTRIES  # type: ignore
        except Exception:
            ASHTEC_COUNTRIES = {}
        ashtec_matrix = matrix_all.get("ashtec") or {}
        for cc, info in ASHTEC_COUNTRIES.items():
            if cc in seen:
                continue
            if ashtec_matrix.get(cc, True) is False:
                continue
            operators = info.get("operators") or []
            if not operators:
                continue
            def _ash_op(o):
                if isinstance(o, str):
                    return {"code": o, "label": o, "currency": info.get("currency") or "XOF"}
                if isinstance(o, (list, tuple)):
                    return {"code": o[0], "label": o[1], "currency": info.get("currency") or "XOF"}
                return {"code": o.get("code"), "label": o.get("label"),
                        "currency": info.get("currency") or "XOF"}
            mobile_countries.append({
                "code": cc,
                "operators": [_ash_op(op) for op in operators],
            })

    # ── Crypto catalog: IziChangePay only, single row.
    # `available` = feature-flag `crypto_auto` ON  AND  IziChangePay API key set.
    crypto_available = False
    crypto_info = None
    try:
        from feature_flags import is_enabled as _feat_enabled
        from izichange import API_KEY as _IZI_KEY, AMOUNT_USDT as _IZI_AMOUNT
        flag_on = await _feat_enabled(db, "crypto_auto")
        crypto_available = bool(flag_on and _IZI_KEY)
        if crypto_available:
            crypto_info = {
                "amount_usdt": float(_IZI_AMOUNT or 5),
                "network": "BEP20",
                "keys_configured": True,
            }
        elif flag_on and not _IZI_KEY:
            # Flag is on but the gateway isn't configured — expose the state
            # so pay.tsx can display a friendly warning.
            crypto_available = True
            crypto_info = {"amount_usdt": 5.0, "network": "BEP20",
                           "keys_configured": False}
    except Exception:
        crypto_available = False
        crypto_info = None

    return {
        "methods": [
            {"code": "mobile", "label": "Paiement Mobile", "available": bool(mobile_countries),
             "countries": mobile_countries},
            {"code": "crypto", "label": "Crypto", "available": crypto_available,
             "info": crypto_info},
        ],
    }


@api.get("/payments/activation-catalog")
async def activation_catalog(request: Request):
    """v27k (2026-02-14) — country-centric catalog for the redesigned
    activation page.

    Returns the FULL country list from `levels.COUNTRIES` (~60 entries)
    regardless of Mobile Money availability. Each country is annotated
    with:
      • `type: "mobile"` and its available operators — when at least one
        Mobile Money operator is configured & enabled for that country.
      • `type: "crypto"` with a single "USDT BEP20" method — otherwise.

    The FCFA activation amount is fixed by backend policy (2 650 FCFA).
    """
    db = request.app.state.db
    cfg = await _load_payment_gateway(db)
    matrix_all = cfg.get("country_matrix") or {}

    # Build the mobile lookup once (cc → [{code,label,currency}]).
    mobile_lookup: dict[str, list] = {}
    if cfg.get("ashtec_enabled"):
        try:
            from ashtec_activation import COUNTRIES as ASHTEC_COUNTRIES  # type: ignore
        except Exception:
            ASHTEC_COUNTRIES = {}
        ashtec_matrix = matrix_all.get("ashtec") or {}
        for cc, info in ASHTEC_COUNTRIES.items():
            if ashtec_matrix.get(cc, True) is False:
                continue
            operators = info.get("operators") or []
            if not operators or cc in mobile_lookup:
                continue
            currency = info.get("currency") or "XOF"
            mobile_lookup[cc] = [
                {"code": op if isinstance(op, str) else op.get("code") or op.get("label"),
                 "label": op if isinstance(op, str) else op.get("label") or op.get("code"),
                 "currency": currency, "gateway": "ashtec"}
                for op in operators
            ]

    # v27h — Biz-transPay overrides any existing Togo entry when its
    # pay-in switch is on (product owner wants BizTransPay to take over
    # activations for TG when configured).
    # v27bb (2026-03-05) — annotate each operator with `requires_otp` +
    # `otp_ussd_template` so the frontend can PROACTIVELY render the OTP
    # card (USSD code + input) as soon as Orange BF (or any op needing an
    # OTP) is selected — no need to wait for the first failed submission.
    if cfg.get("biztranspay_enabled") and cfg.get("biztranspay_payin_enabled", True):
        try:
            from biztranspay import _toggle_on as _btp_toggle_on, is_payin_enabled as _btp_payin_on
            from btp_catalog import (fetch_catalog as _btp_fetch, activation_amount_for as _btp_price,
                                     flow_steps as _btp_steps, render_ussd as _btp_ussd,
                                     currency_label as _btp_cur_label)
            _btp_entries = await _btp_fetch(db, "deposit") if await _btp_payin_on(db) else []
        except Exception as _btp_e:
            log.warning("btp catalog unavailable: %s", _btp_e)
            _btp_entries = []
        _btp_by_cc: dict = {}
        _btp_off_cc = {r["country_code"] async for r in db.payment_provider_countries.find(
            {"provider_id": "biztranspay", "status": {"$ne": "active"}}, {"country_code": 1})}
        _btp_off_op = {(r["country_code"], r["operator_code"]) async for r in db.payment_provider_operators.find(
            {"provider_id": "biztranspay", "status": {"$ne": "active"}}, {"country_code": 1, "operator_code": 1})}
        for e in _btp_entries:
            if e["country"] in _btp_off_cc or (e["country"], e["code"]) in _btp_off_op:
                continue
            if not _btp_toggle_on(cfg, e["country"], e):
                continue
            price = await _btp_price(db, e["currency"])
            if not price:
                continue
            label_amt = f"{price:,}".replace(",", " ") + " " + _btp_cur_label(e["currency"])
            ussd = _btp_ussd(e["flow"], price)
            _btp_by_cc.setdefault(e["country"], []).append({
                "code": e["code"], "label": e["label"], "currency": e["currency"],
                "gateway": "biztranspay", "amount": price, "amount_label": label_amt,
                "flow": e["flow"],
                "requires_otp": bool(e["flow"].get("otp_required") and not e["flow"].get("otp_request_before_submit")),
                "otp_ussd_template": e["flow"].get("ussd_template") or "",
                "steps": _btp_steps(e["flow"], label_amt, ussd),
            })
        for cc, operators in _btp_by_cc.items():
            mobile_lookup.setdefault(cc, []).extend(operators)

    # The same country/operator selector also exposes hosted MoneyFusion.
    from moneyfusion import public_catalog as _mf_catalog
    mf_catalog = await _mf_catalog(request)
    for country in mf_catalog.get("countries", []):
        for operator in country["operators"]:
            mobile_lookup.setdefault(country["country_code"], []).append({
                **operator, "currency": country["currency"], "gateway": "moneyfusion",
                "amount": country["amount"],
                "amount_label": f"{country['amount']} {country['currency']}",
            })
    from payment_router import pick_provider
    for cc, operators in mobile_lookup.items():
        eligible = []
        for operator in operators:
            try:
                route = await pick_provider(db, kind="payin", country=cc, operator=operator["code"])
            except HTTPException as exc:
                if exc.status_code == 409:
                    continue  # Hide conflicting pairs until an administrator resolves them.
                raise
            if (route or {}).get("provider_id") == operator.get("gateway"):
                eligible.append(operator)
        mobile_lookup[cc] = eligible

    # Crypto availability — same rule as /payments/catalog.
    crypto_available = False
    try:
        from feature_flags import is_enabled as _feat_enabled
        from izichange import API_KEY as _IZI_KEY
        flag_on = await _feat_enabled(db, "crypto_auto")
        crypto_available = bool(flag_on and _IZI_KEY)
    except Exception:
        crypto_available = False

    # v27w (2026-02-24) — Biz-transPay USDT.BEP20 sub-toggle. Independent
    # from izichange: admin can turn OFF izichange yet keep BTP crypto on
    # (or vice versa). We expose each active crypto gateway as a distinct
    # operator card so the user can pick.
    btp_crypto_available = False
    try:
        from biztranspay import is_crypto_enabled as _btp_crypto_on
        btp_crypto_available = bool(await _btp_crypto_on(db))
    except Exception:
        btp_crypto_available = False

    countries_out: list = []
    # v27l (2026-02-14) — USDT BEP20 is a UNIVERSAL payment method,
    # available in every country in addition to any Mobile Money
    # operator. Each country therefore always exposes at least the
    # USDT_BEP20 entry (as long as the crypto gateway is configured).
    crypto_row = {"code": "USDT_BEP20", "label": "USDT BEP20 (IziChange)",
                  "currency": "USDT", "gateway": "izichange"}
    btp_crypto_row = {"code": "USDT_BEP20_BTP", "label": "USDT BEP20 (Biz-transPay)",
                      "currency": "USDT", "gateway": "biztranspay_crypto"}
    for c in COUNTRIES:
        cc = c.get("code")
        if not cc:
            continue
        ops = list(mobile_lookup.get(cc) or [])
        if crypto_available:
            ops.append(dict(crypto_row))
        if btp_crypto_available:
            ops.append(dict(btp_crypto_row))
        if not ops:
            # Neither Mobile Money nor Crypto configured — hide the country
            # from the picker to avoid a dead-end.
            continue
        # `type` reflects whether the country has at least one Mobile Money
        # operator. Kept for backward-compat, but the frontend now decides
        # from `operator.gateway` (mobile vs crypto) not from this field.
        has_mobile = any(o.get("gateway") not in ("izichange", "biztranspay_crypto") for o in ops)
        countries_out.append({
            "code": cc, "name": c.get("name") or cc,
            "flag": c.get("flag"), "dial": c.get("dial"),
            "type": "mobile" if has_mobile else "crypto",
            "operators": ops,
            "currency": (ops[0].get("currency") if has_mobile else "USDT"),
            "crypto_available": crypto_available or btp_crypto_available,
        })
    countries_out.sort(key=lambda x: (x["type"] != "mobile", x.get("name") or ""))
    return {
        "amount_fcfa": 2650,
        "crypto_available": crypto_available,
        "countries": countries_out,
    }



@api.get("/settings/payments")
async def get_payment_methods_status(request: Request):
    """Returns which payment methods are currently enabled, plus extra metadata for the client.

    Availability follows each supported provider's configuration.
    """
    db = request.app.state.db
    manual_doc = await db.app_settings.find_one({"_id": "manual_payment"}, {"_id": 0}) or {}
    crypto_doc = await db.app_settings.find_one({"_id": "crypto_payment"}, {"_id": 0}) or {}

    # Resolve the active automatic payment gateway from admin config.
    gw = await _load_payment_gateway(db)
    active = "ashtec"
    # DB-first for Ashtech key (admin panel wins), env is bootstrap fallback.
    ashtec_api_key = (gw.get("ashtec_api_key") or "").strip() \
                     or (os.environ.get("ASHTECPAY_API_KEY") or "").strip()
    ashtec_ready = bool(gw.get("ashtec_enabled")) and bool(ashtec_api_key)
    try:
        from moneyfusion import load_config as _mf_load_config, load_credentials as _mf_load_credentials
        mf_cfg = await _mf_load_config(db)
        mf_credentials = await _mf_load_credentials(db)
        moneyfusion_ready = bool(
            mf_cfg.get("payin_enabled")
            and mf_cfg.get("payin_local_currency_confirmed")
            and mf_cfg.get("mobile_money_only_confirmed")
            and mf_credentials.get("payin_api_url")
        )
    except Exception:
        moneyfusion_ready = False
    auto_enabled = ashtec_ready

    return {
        # Generic, gateway-agnostic auto-payment switch (preferred for new UI):
        "auto_enabled": auto_enabled,
        "active_gateway": active if auto_enabled else None,
        # Per-gateway toggles — the source of truth for UI visibility.
        # UI must hide provider buttons when the corresponding flag
        # is False. Backend also enforces these on every initiate call.
        "ashtec_enabled": ashtec_ready,
        "moneyfusion_enabled": moneyfusion_ready,
        "manual_enabled": bool(manual_doc.get("enabled", False)),
        "crypto_enabled": bool(crypto_doc.get("enabled", False)),
        "crypto": {
            "network": crypto_doc.get("network") or "USDT BEP20",
            "wallet_address": crypto_doc.get("wallet_address") or "",
            "amount_usdt": crypto_doc.get("amount_usdt") or 5.0,
            "instructions": crypto_doc.get("instructions") or "",
        } if crypto_doc.get("enabled") else None,
    }


# ============ APP SETTINGS (manual payment instructions) ============

class ManualPaymentSettings(BaseModel):
    enabled: bool = False
    payment_url: Optional[str] = None
    title: Optional[str] = "Paiement manuel"
    instructions: Optional[str] = None
    phone_to_pay: Optional[str] = None
    operator_name: Optional[str] = None
    allowed_countries: List[str] = Field(default_factory=list)


class CryptoPaymentSettings(BaseModel):
    enabled: bool = False
    network: Optional[str] = "USDT BEP20"
    wallet_address: Optional[str] = ""
    amount_usdt: Optional[float] = 5.0
    instructions: Optional[str] = ""


@api.get("/settings/manual-payment")
async def get_manual_payment(request: Request):
    """Public read of manual payment settings (used by /activation manual flow)."""
    db = request.app.state.db
    doc = await db.app_settings.find_one({"_id": "manual_payment"}, {"_id": 0}) or {}
    # Sanitize: never expose admin-only fields.
    return {
        "enabled": bool(doc.get("enabled", False)),
        "payment_url": doc.get("payment_url") or "",
        "title": doc.get("title") or "Paiement manuel",
        "instructions": doc.get("instructions") or "",
        "phone_to_pay": doc.get("phone_to_pay") or "",
        "operator_name": doc.get("operator_name") or "",
        "allowed_countries": doc.get("allowed_countries") or [],
    }


class ManualActivationIn(BaseModel):
    country: str
    operator: str
    phone: str


class CryptoActivationIn(BaseModel):
    country: Optional[str] = ""
    tx_hash: str


@api.post("/activations/manual-request")
async def create_manual_activation(
    data: ManualActivationIn, request: Request, user=Depends(get_current_user),
):
    """Record a manual activation request and return the configured payment URL.

    The user gets redirected client-side AFTER this call succeeds. The admin
    sees the pending activation immediately and can validate it once the user
    actually pays via the external link.
    """
    db = request.app.state.db
    cfg = await db.app_settings.find_one({"_id": "manual_payment"}, {"_id": 0}) or {}
    if not cfg.get("enabled"):
        raise HTTPException(400, "Le paiement manuel n'est pas activé.")
    allowed = cfg.get("allowed_countries") or []
    if allowed and data.country not in allowed:
        raise HTTPException(400, "Le paiement manuel n'est pas disponible dans votre pays.")
    if user.get("max_level", 0) >= 1:
        raise HTTPException(400, "Votre niveau 1 est déjà activé.")

    # Avoid duplicate pending manual requests for the same user.
    existing = await db.activations.find_one({
        "user_id": user["id"], "level": 1, "status": "pending", "payment_method": "manual",
    })
    if existing:
        return {
            "ok": True,
            "activation_id": existing["id"],
            "payment_url": cfg.get("payment_url") or "",
            "already_pending": True,
        }

    act_id = str(uuid.uuid4())
    # v20 — manual mobile-money Level 1 activation = 2 650 FCFA.
    amount = _mobile_activation_amount("XOF")
    now = datetime.now(timezone.utc)
    await db.activations.insert_one({
        "id": act_id,
        "user_id": user["id"],
        "username": user["username"],
        "email": user["email"],
        "level": 1,
        "amount": amount,
        "payment_method": "manual",
        "operator": data.operator,
        "payment_phone": data.phone,
        "payer_country": data.country,
        "status": "pending",
        "created_at": now,
    })
    return {
        "ok": True,
        "activation_id": act_id,
        "payment_url": cfg.get("payment_url") or "",
        "amount": amount,
        "currency": "FCFA",
    }


@api.post("/activations/crypto-request")
async def create_crypto_activation(
    data: CryptoActivationIn, request: Request, user=Depends(get_current_user),
):
    """Record a crypto (USDT BEP20) activation request awaiting admin validation."""
    db = request.app.state.db
    cfg = await db.app_settings.find_one({"_id": "crypto_payment"}, {"_id": 0}) or {}
    if not cfg.get("enabled"):
        raise HTTPException(400, "Le paiement crypto est désactivé.")
    if user.get("max_level", 0) >= 1:
        raise HTTPException(400, "Votre niveau 1 est déjà activé.")
    tx_hash = (data.tx_hash or "").strip()
    if len(tx_hash) < 8:
        raise HTTPException(400, "Hash de transaction invalide.")

    existing = await db.activations.find_one({
        "user_id": user["id"], "level": 1, "status": "pending", "payment_method": "crypto",
    })
    if existing:
        return {"ok": True, "activation_id": existing["id"], "already_pending": True}

    act_id = str(uuid.uuid4())
    amount = LEVELS_BY_NUM[1]["price"]
    amount_usdt = float(cfg.get("amount_usdt") or 5)
    now = datetime.now(timezone.utc)
    await db.activations.insert_one({
        "id": act_id,
        "user_id": user["id"],
        "username": user["username"],
        "email": user["email"],
        "level": 1,
        "amount": amount,
        "amount_usdt": amount_usdt,
        "network": cfg.get("network") or "USDT BEP20",
        "payment_method": "crypto",
        "tx_hash": tx_hash,
        "payer_country": data.country or user.get("country"),
        "status": "pending",
        "created_at": now,
    })
    return {
        "ok": True,
        "activation_id": act_id,
        "amount_usdt": amount_usdt,
        "network": cfg.get("network") or "USDT BEP20",
    }


class WithdrawalSettings(BaseModel):
    fee_percent: float = Field(default=0, ge=0, le=100)   # 0 .. 100 (%)
    fee_flat: float = Field(default=0, ge=0)              # absolute amount in user currency
    min_amount: float = Field(default=0, ge=0)            # minimum withdrawal amount
    max_amount: Optional[float] = Field(default=None, ge=0)
    crypto_fee_percent: float = Field(default=0, ge=0, le=100)
    crypto_fee_flat: float = Field(default=0, ge=0)
    crypto_min_amount: float = Field(default=0, ge=0)
    enabled: bool = True
    # Withdrawal time-window (Africa/Lome timezone)
    allowed_days: List[int] = Field(default_factory=lambda: [0, 1, 2, 3, 4, 5, 6])  # 0=Mon ... 6=Sun
    open_time: str = "07:00"   # HH:MM (24h)
    close_time: str = "20:00"  # HH:MM (24h)
    timezone: str = "Africa/Lome"


class SupportLinks(BaseModel):
    telegram_url: Optional[str] = None
    whatsapp_url: Optional[str] = None
    facebook_url: Optional[str] = None
    youtube_url: Optional[str] = None
    instagram_url: Optional[str] = None
    twitter_url: Optional[str] = None
    discord_url: Optional[str] = None
    email: Optional[str] = None
    phone: Optional[str] = None
    website_url: Optional[str] = None


class CommunityPopupSettings(BaseModel):
    enabled: bool = True
    title: str = "📢 COMMUNAUTÉ OFFICIELLE SPILOVEURE"
    description: str = (
        "Rejoignez notre communauté officielle pour recevoir les annonces, "
        "suivre les nouvelles formations, découvrir les nouveaux produits digitaux "
        "et ne manquer aucune opportunité."
    )
    image_url: Optional[str] = None
    telegram_url: Optional[str] = None
    button_label: str = "🚀 REJOINDRE MAINTENANT"
    auto_close_seconds: int = Field(default=5, ge=0, le=60)


class TradingSettings(BaseModel):
    """v26 (2026-02-14) — Trading Telegram channel shown on Dashboard card.

    Reused as-is on both the public read endpoint and the admin CRUD. The
    frontend `TradingCard` fetches the URL dynamically and opens it via
    `Linking.openURL` on tap. No trading logic changes — this is purely a
    community redirect.
    """
    enabled: bool = True
    telegram_url: Optional[str] = None
    title: str = "TRADING"
    description: str = (
        "Rejoignez notre canal Telegram Trading et retrouvez nos "
        "actualités, analyses et contenus liés au Trading."
    )
    button_label: str = "Accéder au canal Telegram"


def _withdrawal_defaults(doc: dict) -> dict:
    raw_days = doc.get("allowed_days")
    if isinstance(raw_days, list):
        allowed_days = [int(d) for d in raw_days if isinstance(d, (int, float, str)) and str(d).isdigit() and 0 <= int(d) <= 6]
    else:
        allowed_days = [0, 1, 2, 3, 4, 5, 6]
    return {
        "fee_percent": float(doc.get("fee_percent", 0) or 0),
        "fee_flat": float(doc.get("fee_flat", 0) or 0),
        "min_amount": float(doc.get("min_amount", 0) or 0),
        "max_amount": doc.get("max_amount"),
        "crypto_fee_percent": float(doc.get("crypto_fee_percent", 0) or 0),
        "crypto_fee_flat": float(doc.get("crypto_fee_flat", 0) or 0),
        "crypto_min_amount": float(doc.get("crypto_min_amount", 0) or 0),
        "crypto_payout_available": False,
        "crypto_payout_unavailable_reason": (
            "Le retrait crypto automatique n’est pas disponible pour le moment. Aucun montant ne sera débité."
        ),
        "enabled": bool(doc.get("enabled", True)),
        "allowed_days": allowed_days or [0, 1, 2, 3, 4, 5, 6],
        "open_time": doc.get("open_time") or "07:00",
        "close_time": doc.get("close_time") or "20:00",
        "timezone": doc.get("timezone") or "Africa/Lome",
    }


def _parse_hhmm(s: str) -> Optional[tuple[int, int]]:
    try:
        hh, mm = s.split(":")
        h, m = int(hh), int(mm)
        if 0 <= h <= 23 and 0 <= m <= 59:
            return h, m
    except Exception:
        pass
    return None


def _check_withdrawal_window(settings: dict) -> Optional[str]:
    """Return None if withdrawals are within the allowed window, else a user-facing FR error message."""
    try:
        from zoneinfo import ZoneInfo
        tz = ZoneInfo(settings.get("timezone") or "Africa/Lome")
    except Exception:
        tz = timezone.utc
    now = datetime.now(tz)
    weekday = now.weekday()  # 0=Mon..6=Sun
    allowed_days = settings.get("allowed_days") or [0, 1, 2, 3, 4, 5, 6]
    open_t = _parse_hhmm(settings.get("open_time") or "07:00") or (7, 0)
    close_t = _parse_hhmm(settings.get("close_time") or "20:00") or (20, 0)
    day_labels = ["Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi", "Dimanche"]
    pretty_days = ", ".join(day_labels[d] for d in sorted(set(int(d) for d in allowed_days))) or "Aucun jour"
    pretty_open = f"{open_t[0]:02d}:{open_t[1]:02d}"
    pretty_close = f"{close_t[0]:02d}:{close_t[1]:02d}"
    if weekday not in allowed_days:
        return (
            f"🚫 Retrait actuellement indisponible.\n\n"
            f"Les retraits sont autorisés :\n📅 {pretty_days}\n🕒 De {pretty_open} à {pretty_close}\n\n"
            f"Veuillez réessayer pendant les heures d'ouverture des retraits.\nMerci de votre compréhension. 🙏"
        )
    cur_min = now.hour * 60 + now.minute
    open_min = open_t[0] * 60 + open_t[1]
    close_min = close_t[0] * 60 + close_t[1]
    in_window = (open_min <= cur_min < close_min) if open_min <= close_min else (cur_min >= open_min or cur_min < close_min)
    if not in_window:
        return (
            f"🚫 Retrait actuellement indisponible.\n\n"
            f"Les retraits sont autorisés :\n📅 {pretty_days}\n🕒 De {pretty_open} à {pretty_close}\n\n"
            f"Veuillez réessayer pendant les heures d'ouverture des retraits.\nMerci de votre compréhension. 🙏"
        )
    return None


def _support_defaults(doc: dict) -> dict:
    return {
        "telegram_url": doc.get("telegram_url") or "",
        "whatsapp_url": doc.get("whatsapp_url") or "",
        "facebook_url": doc.get("facebook_url") or "",
        "youtube_url": doc.get("youtube_url") or "",
        "instagram_url": doc.get("instagram_url") or "",
        "twitter_url": doc.get("twitter_url") or "",
        "discord_url": doc.get("discord_url") or "",
        "email": doc.get("email") or "",
        "phone": doc.get("phone") or "",
        "website_url": doc.get("website_url") or "",
    }


def _community_popup_defaults(doc: dict) -> dict:
    return {
        "enabled": bool(doc.get("enabled", True)),
        "title": doc.get("title") or "📢 COMMUNAUTÉ OFFICIELLE SPILOVEURE",
        "description": doc.get("description") or (
            "Rejoignez notre communauté officielle pour recevoir les annonces, "
            "suivre les nouvelles formations, découvrir les nouveaux produits digitaux "
            "et ne manquer aucune opportunité."
        ),
        "image_url": doc.get("image_url") or "",
        "telegram_url": doc.get("telegram_url") or "",
        "button_label": doc.get("button_label") or "🚀 REJOINDRE MAINTENANT",
        "auto_close_seconds": int(doc.get("auto_close_seconds") or 5),
    }


def _trading_defaults(doc: dict) -> dict:
    return {
        "enabled": bool(doc.get("enabled", True)),
        "telegram_url": doc.get("telegram_url") or "",
        "title": doc.get("title") or "TRADING",
        "description": doc.get("description") or (
            "Rejoignez notre canal Telegram Trading et retrouvez nos "
            "actualités, analyses et contenus liés au Trading."
        ),
        "button_label": doc.get("button_label") or "Accéder au canal Telegram",
    }


async def _get_withdrawal_settings(db) -> dict:
    doc = await db.app_settings.find_one({"_id": "withdrawal_settings"}, {"_id": 0}) or {}
    return _withdrawal_defaults(doc)


def _compute_withdrawal_fee(amount: float, settings: dict) -> tuple[float, float]:
    """Return (fee, net) given gross withdrawal amount and settings."""
    pct = float(settings.get("fee_percent", 0) or 0) / 100.0
    flat = float(settings.get("fee_flat", 0) or 0)
    fee = round(amount * pct + flat, 2)
    fee = max(0.0, min(fee, amount))
    net = round(amount - fee, 2)
    return fee, net


@api.get("/settings/withdrawal")
async def get_withdrawal_settings(request: Request):
    """Public read of withdrawal fee settings (used by /withdrawal screen)."""
    db = request.app.state.db
    settings = await _get_withdrawal_settings(db)
    try:
        from biztranspay import crypto_payout_status_for_display
        status = await crypto_payout_status_for_display(db)
        settings["crypto_payout_available"] = bool(status["available"])
        if not settings["crypto_payout_available"]:
            user_messages = {
                "provider_disabled": "Les retraits crypto sont désactivés dans les réglages. Aucun montant ne sera débité.",
                "global_switch_disabled": "Les retraits crypto sont désactivés dans les réglages. Aucun montant ne sera débité.",
                "credentials_missing": "La configuration du retrait crypto est incomplète. Aucun montant ne sera débité.",
                "catalog_unreachable": "Le service n’a pas pu vérifier la disponibilité de USDT BEP20. Aucun montant ne sera débité.",
                "catalog_http_error": "Le service n’a pas confirmé USDT BEP20 comme actif de retrait. Aucun montant ne sera débité.",
                "invalid_catalog_response": "La disponibilité de USDT BEP20 n’a pas pu être vérifiée. Aucun montant ne sera débité.",
                "asset_not_available": "USDT BEP20 n’est pas confirmé comme actif dans le catalogue de retrait. Aucun montant ne sera débité.",
                "asset_code_missing": "Le code de retrait USDT BEP20 est incomplet. Aucun montant ne sera débité.",
            }
            settings["crypto_payout_unavailable_reason"] = user_messages.get(
                status.get("reason_code"),
                "La disponibilité du retrait USDT BEP20 n’a pas été confirmée. Aucun montant ne sera débité.",
            )
    except Exception:
        settings["crypto_payout_available"] = False
        settings["crypto_payout_unavailable_reason"] = (
            "La disponibilité du retrait USDT BEP20 n’a pas pu être vérifiée. "
            "Aucun montant ne sera débité."
        )
    if settings["crypto_payout_available"]:
        settings["crypto_payout_unavailable_reason"] = ""
    return settings


@api.get("/settings/support")
async def get_support_links(request: Request):
    """Public read of support/social links (used by /settings screen)."""
    db = request.app.state.db
    doc = await db.app_settings.find_one({"_id": "support_links"}, {"_id": 0}) or {}
    return _support_defaults(doc)


@api.get("/settings/community-popup")
async def get_community_popup(request: Request):
    """Public read of community popup config (shown after login)."""
    db = request.app.state.db
    doc = await db.app_settings.find_one({"_id": "community_popup"}, {"_id": 0}) or {}
    return _community_popup_defaults(doc)


@api.get("/settings/trading")
async def get_trading_settings(request: Request):
    """v26 (2026-02-14) — public read of Trading Telegram channel config.
    Consumed by the Dashboard `TradingCard`. No auth required so the card
    can be shown even before the user is fully hydrated."""
    db = request.app.state.db
    doc = await db.app_settings.find_one({"_id": "trading_settings"}, {"_id": 0}) or {}
    return _trading_defaults(doc)





# ============ ADMIN ============

admin_router = APIRouter(prefix="/admin", dependencies=[Depends(require_admin)])
_register_payment_gateway_routes(admin_router)



@admin_router.get("/outbound-ip")
async def admin_outbound_ip():
    """Return the public outbound IP of the running backend pod.

    Useful to whitelist this IP on third-party payment providers (e.g. Money Fusion)
    that require IP-based access control on their API.
    """
    import httpx
    services = [
        "https://api.ipify.org?format=json",
        "https://ipv4.icanhazip.com",
        "https://ifconfig.me/ip",
    ]
    ips: list[str] = []
    errors: list[str] = []
    async with httpx.AsyncClient(timeout=5.0) as client:
        for url in services:
            try:
                r = await client.get(url)
                text = r.text.strip()
                if url.endswith("json"):
                    import json as _json
                    ip = _json.loads(text).get("ip", "")
                else:
                    ip = text
                if ip:
                    ips.append(ip)
            except Exception as e:
                errors.append(f"{url}: {e.__class__.__name__}")
    unique = sorted(set(ips))
    return {
        "outbound_ip": unique[0] if unique else None,
        "all_detected": unique,
        "checked_services": services,
        "errors": errors,
        "hint": "Whitelist this IP in your Money Fusion application settings.",
    }



@admin_router.get("/stats")
async def admin_stats(request: Request):
    db = request.app.state.db
    USDT_TO_FCFA_RATE = 500  # matches the crypto activation product price
    # Pending activations include BOTH manual/crypto (db.activations) AND
    # automatic payments (db.payments) that are not yet activated.
    # An auto payment is "pending" if status==pending, OR status==paid but
    # activation_done is false (stuck — needs admin attention).
    #
    # These independent reads used to run one after another. The dashboard
    # waits for all of them, so parallelize the round trips without changing
    # any of the existing counts or totals.
    (
        users_total,
        users_active,
        activations_pending_manual,
        activations_pending_auto,
        withdrawals_pending,
        total_activation_amount_agg,
        total_auto_agg,
        total_wd_agg,
    ) = await asyncio.gather(
        db.users.count_documents({"role": "user"}),
        db.users.count_documents({"role": "user", "status": "active"}),
        db.activations.count_documents({"status": "pending"}),
        db.payments.count_documents({
            # Include all active providers, including Biz-transPay; keep
            # historical records from retired providers visible where needed.
            "provider": {"$exists": True, "$nin": ["izichange"]},
            "$or": [
                {"status": "pending"},
                {"status": "paid", "activation_done": {"$ne": True}},
            ],
        }),
        db.withdrawals.count_documents({
            # Include dispatched withdrawals while awaiting gateway confirmation.
            "status": {"$in": ["pending", "dispatched", "processing"]},
        }),
        db.activations.aggregate([
            {"$match": {"status": "validated"}},
            {"$group": {"_id": None, "total": {"$sum": {
                "$cond": [
                    {"$eq": ["$currency", "USDT"]},
                    {"$multiply": ["$amount", USDT_TO_FCFA_RATE]},
                    "$amount",
                ]
            }}}},
        ]).to_list(1),
        db.payments.aggregate([
            {"$match": {
                # Include automatic activations from every active provider.
                "provider": {"$exists": True, "$nin": ["izichange"]},
                "activation_done": True,
            }},
            {"$group": {"_id": None, "total": {"$sum": {"$ifNull": ["$base_amount_xof", "$amount"]}}}},
        ]).to_list(1),
        db.withdrawals.aggregate([
            # Include manual and gateway-confirmed withdrawals.
            {"$match": {"status": {"$in": ["validated", "completed"]}}},
            {"$group": {"_id": None, "total": {"$sum": "$amount"}}},
        ]).to_list(1),
    )
    activations_pending = activations_pending_manual + activations_pending_auto
    # Total validated activation amount includes manual + crypto (db.activations)
    # AND validated automatic payments (db.payments with activation_done=true).
    #
    # ⚠️ Currency conversion — crypto (crypto_auto / crypto_manual) activations
    # are stored with `currency:"USDT"` and `amount:5`. For the FCFA dashboard
    # aggregate we count each USDT activation as its FCFA equivalent using the
    # canonical business rate 1 USDT = 500 FCFA (i.e. 5 USDT = 2 500 FCFA).
    total_activations_manual = total_activation_amount_agg[0]["total"] if total_activation_amount_agg else 0
    # Auto payment gateways store their activation records in `db.payments`.
    # Include both historical and current automatic payments so the
    # dashboard reflects every automatic activation regardless of the
    # provider dispatched to. MoneyFusion freezes the canonical XOF amount
    # alongside the provider's local-currency charge.
    total_activations_auto = total_auto_agg[0]["total"] if total_auto_agg else 0
    total_activations = (total_activations_manual or 0) + (total_activations_auto or 0)
    total_withdrawals = total_wd_agg[0]["total"] if total_wd_agg else 0
    # Mission withdrawals stats (paid missions module — separate collection)
    try:
        mw_pending, mw_validated, mw_rejected, mw_amount_agg = await asyncio.gather(
            db.mission_withdrawals.count_documents({"status": "pending"}),
            db.mission_withdrawals.count_documents({"status": "validated"}),
            db.mission_withdrawals.count_documents({"status": "rejected"}),
            db.mission_withdrawals.aggregate([
                {"$match": {"status": "validated"}},
                {"$group": {"_id": None, "total": {"$sum": "$amount"}, "net": {"$sum": "$net_payout"}}},
            ]).to_list(1),
        )
        mw_total = mw_pending + mw_validated + mw_rejected
        mw_amount = float((mw_amount_agg[0] or {}).get("total") or 0) if mw_amount_agg else 0
        mw_net = float((mw_amount_agg[0] or {}).get("net") or 0) if mw_amount_agg else 0
    except Exception:
        mw_pending = mw_validated = mw_rejected = mw_total = 0
        mw_amount = mw_net = 0
    return {
        "users_total": users_total,
        "users_active": users_active,
        "activations_pending": activations_pending,
        "activations_pending_manual": activations_pending_manual,
        "activations_pending_auto": activations_pending_auto,
        "withdrawals_pending": withdrawals_pending + mw_pending,
        "withdrawals_pending_commissions": withdrawals_pending,
        "withdrawals_pending_missions": mw_pending,
        "total_activations_amount": total_activations,
        "total_withdrawals_amount": total_withdrawals,
        "mission_withdrawals": {
            "total_count": mw_total,
            "pending_count": mw_pending,
            "validated_count": mw_validated,
            "rejected_count": mw_rejected,
            "validated_amount": mw_amount,
            "validated_net": mw_net,
        },
    }


PAID_LEVEL1_ACTIVATION_PROFIT_XOF = 500


@admin_router.get("/financial-statistics")
async def admin_financial_statistics(request: Request):
    """Available source balances and paid first-level activation profit."""
    db = request.app.state.db

    active_user_totals = await db.users.aggregate([
        {"$match": {"role": "user", "status": "active"}},
        {"$group": {
            "_id": None,
            "active_users_count": {"$sum": 1},
            "referral_available": {"$sum": {"$ifNull": ["$balance_tracking_referral", 0]}},
            # Treat accounts that have not gone through per-user tracking
            # initialization as legacy funds, without migrating them during
            # this read-only statistics request.
            "unclassified_available": {"$sum": {"$cond": [
                {"$eq": ["$balance_tracking_version", TRACKING_VERSION]},
                {"$ifNull": ["$balance_tracking_unclassified", 0]},
                {"$ifNull": ["$balance_profit", 0]},
            ]}},
            "task_available": {"$sum": {"$add": [
                {"$ifNull": ["$balance_tracking_tasks", 0]},
                {"$ifNull": ["$balance_youtube", 0]},
                {"$ifNull": ["$balance_tiktok", 0]},
                {"$ifNull": ["$balance_instagram", 0]},
                {"$ifNull": ["$balance_facebook", 0]},
                {"$ifNull": ["$balance_questionnaire", 0]},
            ]}},
        }},
    ]).to_list(1)
    totals = active_user_totals[0] if active_user_totals else {}

    # Africa/Lome is UTC (no daylight-saving offset), so Mongo's UTC date
    # formatting preserves the same calendar-month boundary.
    activation_months = await db.activation_events.aggregate([
        {"$match": {
            "level": 1,
            "requires_payment": True,
            "created_at": {"$type": "date"},
        }},
        {"$group": {
            "_id": {"$dateToString": {
                "format": "%Y-%m",
                "date": "$created_at",
            }},
            "activations": {"$sum": 1},
        }},
        {"$sort": {"_id": -1}},
    ]).to_list(None)

    current_month = datetime.now(ZoneInfo("Africa/Lome")).strftime("%Y-%m")
    activation_count_total = sum(int(row.get("activations") or 0) for row in activation_months)
    activation_count_month = sum(
        int(row.get("activations") or 0)
        for row in activation_months
        if row.get("_id") == current_month
    )
    return {
        "active_users_count": int(totals.get("active_users_count") or 0),
        "referral_available_xof": float(totals.get("referral_available") or 0),
        "task_available_xof": float(totals.get("task_available") or 0),
        "unclassified_available_xof": float(totals.get("unclassified_available") or 0),
        "activation_profit_per_paid_level1_xof": PAID_LEVEL1_ACTIVATION_PROFIT_XOF,
        "current_month": current_month,
        "current_month_activations": activation_count_month,
        "current_month_profit_xof": activation_count_month * PAID_LEVEL1_ACTIVATION_PROFIT_XOF,
        "lifetime_paid_level1_activations": activation_count_total,
        "lifetime_profit_xof": activation_count_total * PAID_LEVEL1_ACTIVATION_PROFIT_XOF,
        "monthly_history": [
            {
                "month": row["_id"],
                "activations": int(row.get("activations") or 0),
                "profit_xof": int(row.get("activations") or 0) * PAID_LEVEL1_ACTIVATION_PROFIT_XOF,
            }
            for row in activation_months
        ],
    }


@admin_router.get("/users/{user_id}/transactions")
async def admin_user_transactions(user_id: str, request: Request):
    """Full transaction history for a given user (admin only).
    Returns the same shape as /transactions for the current user.
    """
    db = request.app.state.db
    u = await db.users.find_one({"id": user_id}, {"_id": 0, "id": 1})
    if not u:
        raise HTTPException(404, "Utilisateur introuvable.")
    return await _build_transaction_history(db, user_id)


@admin_router.get("/users/{user_id}")
async def admin_user_detail(user_id: str, request: Request):
    db = request.app.state.db
    u = await db.users.find_one({"id": user_id}, {"_id": 0, "password_hash": 0})
    if not u:
        raise HTTPException(404, "Utilisateur introuvable.")
    placements, notes, wallet, activations, withdrawals = await asyncio.gather(
        db.matrix_placements.find({"user_id": user_id}, {"_id": 0}).to_list(20),
        db.user_notes.find({"user_id": user_id}, {"_id": 0}).sort("at", -1).to_list(100),
        db.wallets.find_one({"user_id": user_id}, {"_id": 0}),
        db.activations.find({"user_id": user_id}, {"_id": 0}).sort("created_at", -1).to_list(50),
        db.withdrawals.find({"user_id": user_id}, {"_id": 0}).sort("created_at", -1).to_list(50),
    )
    salary_events = list(u.pop("promoter_salary_program_history", []) or [])[-50:][::-1]
    if not salary_events:
        salary_events = await db.promoter_salary_events.find(
            {"user_id": user_id}, {"_id": 0},
        ).sort("changed_at", -1).to_list(50)
    return {
        "user": u,
        "placements": placements,
        "notes": notes,
        "wallet": wallet,
        "activations": activations,
        "withdrawals": withdrawals,
        "salary_events": salary_events,
    }


class AdminPromoterSalaryUpdate(BaseModel):
    enabled: bool


class AdminPromoterSalarySettingsUpdate(BaseModel):
    unit_amount_xof: int = Field(ge=1, le=1_000_000)
    minimum_referrals: int = Field(ge=1, le=100_000)


@admin_router.get("/settings/promoter-salary")
async def admin_get_promoter_salary_settings(request: Request):
    from promoter_salary import get_program_settings
    return await get_program_settings(request.app.state.db)


@admin_router.put(
    "/settings/promoter-salary",
    dependencies=[Depends(require_admin_operation)],
)
async def admin_update_promoter_salary_settings(
    data: AdminPromoterSalarySettingsUpdate,
    request: Request,
    admin=Depends(require_admin),
):
    from promoter_salary import get_program_settings
    db = request.app.state.db
    previous = await get_program_settings(db)
    payload = {
        "unit_amount_xof": data.unit_amount_xof,
        "minimum_referrals": data.minimum_referrals,
        "updated_at": datetime.now(timezone.utc),
        "updated_by": admin.get("username") or "Administrateur",
    }
    await db.app_settings.update_one(
        {"_id": "promoter_salary"},
        {"$set": payload},
        upsert=True,
    )
    await record_admin_operation_change(
        request,
        admin,
        "promoter_salary_settings_updated",
        "promoter_salary",
        before=previous,
        after=payload,
    )
    return {"ok": True, **payload}


@admin_router.put(
    "/users/{user_id}/salary-program",
    dependencies=[Depends(require_admin_operation)],
)
async def admin_set_promoter_salary(
    user_id: str,
    data: AdminPromoterSalaryUpdate,
    request: Request,
    admin=Depends(require_admin),
):
    db = request.app.state.db
    from promoter_salary import set_program_enabled
    result = await set_program_enabled(db, user_id, data.enabled, admin)
    if result.get("changed"):
        after = bool(result["enabled"])
        await db.admin_logs.insert_one({
            "id": str(uuid.uuid4()),
            "admin_id": admin["id"],
            "action": "promoter_salary_enable" if after else "promoter_salary_disable",
            "target_user_id": user_id,
            "at": result.get("changed_at") or datetime.now(timezone.utc),
        })
        await record_admin_operation_change(
            request, admin,
            "promoter_salary_program_enabled" if after else "promoter_salary_program_disabled",
            user_id,
            before={"promoter_salary_enabled": not after},
            after={"promoter_salary_enabled": after},
        )
    return result


@admin_router.put("/users/{user_id}/wallet", dependencies=[Depends(require_admin_operation)])
async def admin_update_user_wallet(
    user_id: str, data: WalletIn, request: Request,
    admin=Depends(require_admin),
):
    """Correct the user's current payout destination without touching withdrawals."""
    db = request.app.state.db
    if not await db.users.find_one({"id": user_id}, {"_id": 0, "id": 1}):
        raise HTTPException(404, "Utilisateur introuvable.")
    previous_wallet = await db.wallets.find_one({"user_id": user_id}, {"_id": 0}) or {}

    method = str(data.method or "mobile").strip().lower()
    country = str(data.country or "").strip().upper()
    full_name = str(data.full_name or "").strip()
    if method not in {"mobile", "crypto"}:
        raise HTTPException(400, "Mode de retrait invalide.")
    if not country or not full_name:
        raise HTTPException(400, "Pays et nom du titulaire requis.")

    from wallet_finance import wallet_profile_catalog
    catalog = await wallet_profile_catalog(request, admin)
    country_codes = {str(item.get("code") or "").upper() for item in catalog["countries"]}
    country_codes.update(str(item.get("code") or "").upper() for item in COUNTRIES)
    if country not in country_codes:
        raise HTTPException(400, "Pays invalide.")

    if method == "mobile":
        phone = str(data.phone or "").strip()
        operator = str(data.operator or "").strip()
        if len(phone) < 8:
            raise HTTPException(400, "Un numéro Mobile Money valide est requis.")
        payout_country = next(
            (item for item in catalog["countries"] if item["code"] == country),
            None,
        )
        if not payout_country or not any(
            str(item.get("code") or "") == operator
            for item in payout_country.get("operators", [])
        ):
            raise HTTPException(400, "Choisissez un opérateur disponible pour ce pays.")
        profile = {
            "country": country, "full_name": full_name, "method": "mobile",
            "operator": operator, "phone": phone, "network": "", "asset_code": "",
            "wallet_address": "",
        }
    else:
        address = str(data.wallet_address or "").strip()
        if not re.fullmatch(r"0x[0-9a-fA-F]{40}", address):
            raise HTTPException(400, "Adresse USDT BEP20 invalide (format 0x de 42 caractères).")
        profile = {
            "country": country, "full_name": full_name, "method": "crypto",
            "operator": "", "phone": "", "network": "USDT.BEP20",
            "asset_code": "USDT.BEP20", "wallet_address": address,
        }

    profile["updated_at"] = datetime.now(timezone.utc)
    await db.wallets.update_one(
        {"user_id": user_id},
        {"$set": {
            **profile,
            "profiles": {method: profile},
            "user_id": user_id,
        }},
        upsert=True,
    )
    await record_admin_operation_change(
        request, admin, "user_payout_wallet_updated", user_id,
        before={key: previous_wallet.get(key) for key in (
            "country", "full_name", "method", "operator", "phone",
            "network", "asset_code", "wallet_address",
        )},
        after=profile,
    )
    return {"ok": True, "wallet": profile}


@admin_router.get("/users/{user_id}/tree")
async def admin_user_tree(user_id: str, request: Request, level: int = 1):
    db = request.app.state.db
    layers = []
    current = [user_id]
    for _depth in range(4):
        layer = []
        for parent in current:
            kids = await db.matrix_placements.find(
                {"level": level, "parent_id": parent}, {"_id": 0}
            ).to_list(20)
            for k in kids:
                cu = await db.users.find_one(
                    {"id": k["user_id"]},
                    {"_id": 0, "username": 1, "max_level": 1, "status": 1, "created_at": 1, "id": 1},
                )
                if cu:
                    k["user"] = cu
                layer.append(k)
        layers.append(layer)
        current = [c["user_id"] for c in layer]
        if not current:
            break
    return {"root_user_id": user_id, "layers": layers, "level": level}


@admin_router.get("/activations/{activation_id}")
async def admin_activation_detail(activation_id: str, request: Request):
    db = request.app.state.db
    act = await db.activations.find_one({"id": activation_id}, {"_id": 0})
    if not act:
        raise HTTPException(404, "Activation introuvable.")
    u = await db.users.find_one({"id": act["user_id"]}, {"_id": 0, "password_hash": 0})
    return {"activation": act, "user": u}


@admin_router.get("/users")
async def admin_list_users(request: Request, q: Optional[str] = None, limit: int = 100):
    db = request.app.state.db
    query = {}
    if q:
        query = {"$or": [
            {"username": {"$regex": q, "$options": "i"}},
            {"email": {"$regex": q, "$options": "i"}},
            {"phone": {"$regex": q, "$options": "i"}},
            {"id": q},
        ]}
    # The list renders only these fields; loading every profile field for up to
    # 100 accounts made the response unnecessarily large.
    projection = {
        "_id": 0, "id": 1, "username": 1, "role": 1, "is_promoter": 1,
        "max_level": 1, "email": 1, "phone": 1, "sponsor_username": 1,
        "country": 1, "created_at": 1, "status": 1, "balance_profit": 1,
        "promoter_salary_enabled": 1,
    }
    items = await db.users.find(query, projection).sort("created_at", -1).to_list(limit)
    return items


@admin_router.get("/admins")
async def admin_list_admins(request: Request, q: Optional[str] = None):
    """List every account with `role='admin'`. Used by the admin panel's
    dedicated 'Administrateurs' tab so admins are easy to audit at a glance.

    Returns username, email, phone, country, status, max_level (access-level
    proxy), created_at, is_promoter, withdrawals_disabled and a small
    activity summary."""
    db = request.app.state.db
    query: dict = {"role": "admin"}
    if q:
        query = {"$and": [query, {"$or": [
            {"username": {"$regex": q, "$options": "i"}},
            {"email": {"$regex": q, "$options": "i"}},
            {"phone": {"$regex": q, "$options": "i"}},
        ]}]}
    items = await db.users.find(
        query,
        {"_id": 0, "password_hash": 0},
    ).sort("created_at", -1).to_list(200)
    # Normalise fields so the frontend never crashes on legacy docs missing
    # some columns.
    for u in items:
        u.setdefault("phone", "")
        u.setdefault("country", "")
        u.setdefault("status", "active")
        u.setdefault("max_level", 12)  # admin bootstrap default
        u.setdefault("is_promoter", False)
        u.setdefault("withdrawals_disabled", False)
    return {"items": items, "total": len(items)}


@admin_router.post("/users/{user_id}/action", dependencies=[Depends(require_admin_operation)])
async def admin_user_action(user_id: str, data: AdminUserActionIn, request: Request, admin=Depends(require_admin)):
    db = request.app.state.db
    target = await db.users.find_one({"id": user_id})
    if not target:
        raise HTTPException(404, "Utilisateur introuvable.")
    audit_fields = (
        "status", "role", "is_promoter", "withdrawals_disabled",
        "balance_profit", "balance_upgrade", "admin_credit_total",
        "max_level", "sponsor_id", "sponsor_username",
    )
    before = {key: target.get(key) for key in audit_fields}
    action = data.action
    updates = {}
    if action == "ban":
        updates["status"] = "banned"
    elif action == "unban":
        updates["status"] = "active" if target.get("max_level", 0) > 0 else "pending"
    elif action == "block":
        updates["status"] = "blocked"
    elif action == "unblock":
        updates["status"] = "active" if target.get("max_level", 0) > 0 else "pending"
    elif action == "delete":
        await db.users.delete_one({"id": user_id})
    elif action == "disable_withdrawals":
        updates["withdrawals_disabled"] = True
    elif action == "enable_withdrawals":
        updates["withdrawals_disabled"] = False
    elif action == "reset_password":
        if not data.new_password:
            raise HTTPException(400, "Nouveau mot de passe requis.")
        updates["password_hash"] = hash_password(data.new_password)
    elif action == "change_sponsor":
        if not data.new_sponsor_username:
            raise HTTPException(400, "Nouveau vendeur requis.")
        sp = await db.users.find_one({"username": data.new_sponsor_username})
        if not sp:
            raise HTTPException(400, "Vendeur introuvable.")
        updates["sponsor_id"] = sp["id"]
        updates["sponsor_username"] = sp["username"]
    elif action == "credit_wallet":
        if not data.amount or data.amount <= 0:
            raise HTTPException(400, "Montant invalide.")
        bucket = data.bucket or "profit"
        if bucket not in ("profit", "upgrade"):
            raise HTTPException(400, "Bucket invalide (profit ou upgrade).")
        field = "balance_profit" if bucket == "profit" else "balance_upgrade"
        # v19 (2026-02-14) — admin credits (profit OR upgrade) MUST also
        # bump `admin_credit_total` so they surface on the user's Profit
        # Total card. Without this, admin adjustments would silently
        # disappear from the cumulative profit display.
        if bucket == "profit":
            await credit_profit_balance(
                db, user_id, int(data.amount), "unclassified",
                extra_increments={"admin_credit_total": int(data.amount)},
            )
        else:
            await db.users.update_one(
                {"id": user_id},
                {"$inc": {field: int(data.amount), "admin_credit_total": int(data.amount)}},
            )
    elif action == "debit_wallet":
        if not data.amount or data.amount <= 0:
            raise HTTPException(400, "Montant invalide.")
        bucket = data.bucket or "profit"
        if bucket not in ("profit", "upgrade"):
            raise HTTPException(400, "Bucket invalide.")
        field = "balance_profit" if bucket == "profit" else "balance_upgrade"
        current = target.get(field, 0)
        if current < int(data.amount):
            raise HTTPException(400, "Solde insuffisant pour ce débit.")
        # Mirror the credit path : debits reduce the cumulative admin bump.
        if bucket == "profit":
            allocation = await debit_profit_balance(
                db, user_id, int(data.amount),
                extra_increments={"admin_credit_total": -int(data.amount)},
            )
            if allocation is None:
                raise HTTPException(400, "Solde insuffisant.")
        else:
            await db.users.update_one(
                {"id": user_id},
                {"$inc": {field: -int(data.amount), "admin_credit_total": -int(data.amount)}},
            )
    elif action == "make_admin":
        updates["role"] = "admin"
    elif action == "remove_admin":
        updates["role"] = "user"
    elif action == "make_promoter":
        updates["is_promoter"] = True
    elif action == "remove_promoter":
        updates["is_promoter"] = False
    elif action == "activate_level":
        if not data.level or data.level < 1 or data.level > 12:
            raise HTTPException(400, "Niveau invalide.")
        from matrix import activate_level as _activate
        try:
            await _activate(db, user_id, int(data.level), source="admin_manual")
        except ValueError as e:
            raise HTTPException(400, str(e))
    elif action == "deactivate_level":
        if not data.level or data.level < 1 or data.level > 12:
            raise HTTPException(400, "Niveau invalide.")
        if target.get("max_level", 0) != int(data.level):
            raise HTTPException(400, "Vous ne pouvez désactiver que le niveau le plus haut.")
        await db.matrix_placements.delete_one({"user_id": user_id, "level": int(data.level)})
        new_max = int(data.level) - 1
        updates["max_level"] = new_max
        if new_max == 0:
            updates["status"] = "pending"
        # Drop the activation timestamp for the level being removed. Leaving
        # it behind made a deactivated account read as "activated but stuck
        # at level 0", and kept it counting towards challenge progress -
        # challenges.py keys off users.level_activated_at.1.
        await db.users.update_one(
            {"id": user_id},
            {"$unset": {"level_activated_at.%d" % int(data.level): ""}},
        )
    elif action == "move_matrix":
        if not data.level or not data.new_parent_username or data.new_leg not in ("left", "right"):
            raise HTTPException(400, "Niveau, parent et jambe (left/right) requis.")
        parent = await db.users.find_one({"username": data.new_parent_username})
        if not parent:
            raise HTTPException(400, "Parent introuvable.")
        # ensure no conflict on (parent, leg, level)
        conflict = await db.matrix_placements.find_one({
            "level": int(data.level), "parent_id": parent["id"], "leg": data.new_leg,
        })
        if conflict and conflict.get("user_id") != user_id:
            raise HTTPException(400, "Cette position est déjà occupée.")
        await db.matrix_placements.update_one(
            {"user_id": user_id, "level": int(data.level)},
            {"$set": {"parent_id": parent["id"], "leg": data.new_leg, "is_spillover": True}},
        )
    elif action == "add_note":
        if not data.note:
            raise HTTPException(400, "Note vide.")
        await db.user_notes.insert_one({
            "id": str(uuid.uuid4()),
            "user_id": user_id,
            "admin_id": admin["id"],
            "admin_username": admin.get("username"),
            "note": data.note,
            "at": datetime.now(timezone.utc),
        })
    else:
        raise HTTPException(400, "Action inconnue.")
    if updates:
        await db.users.update_one({"id": user_id}, {"$set": updates})
    await db.admin_logs.insert_one({
        "id": str(uuid.uuid4()), "admin_id": admin["id"], "action": action,
        "target_user_id": user_id, "at": datetime.now(timezone.utc),
    })
    updated_target = await db.users.find_one(
        {"id": user_id}, {"_id": 0, "password_hash": 0},
    )
    await record_admin_operation_change(
        request, admin, f"user_action:{action}", user_id,
        before=before,
        after={key: updated_target.get(key) for key in audit_fields}
            if updated_target else {"deleted": True},
    )
    return {"ok": True}


@admin_router.get("/activations")
async def admin_list_activations(request: Request, status_filter: Optional[str] = Query(None, alias="status")):
    """Unified list: manual + crypto activations (db.activations) + automatic
    automatic payments (db.payments). Each item exposes a `payment_method`
    field used by the UI to render an AUTO / MANUEL / CRYPTO badge.

    Status mapping for db.payments entries:
        automatic pending                         → "pending"
        automatic paid + activation_done=true     → "validated"
        automatic paid + activation_done=false    → "pending"
        automatic failed                          → "rejected"
    """
    db = request.app.state.db
    # ── Auto-reject sweep (12h timeout) ─────────────────────────────────
    # Any activation pending for more than 12 hours is auto-rejected here.
    # Runs lazily on every admin page load — no cron needed. Users see the
    # rejection in their history and can immediately submit a fresh request.
    cutoff = datetime.now(timezone.utc) - timedelta(hours=12)
    swept = await db.activations.update_many(
        {"status": "pending", "created_at": {"$lt": cutoff}},
        {"$set": {
            "status": "rejected",
            "rejected_at": datetime.now(timezone.utc),
            "rejected_by": "auto:timeout-12h",
            "reject_reason": "Rejeté automatiquement après 12h sans validation.",
        }},
    )
    # Same sweep for automatic payment intents that
    # never landed. Only pending, unactivated activation-kind rows are touched.
    await db.payments.update_many(
        {
            "status": "pending",
            "activation_done": {"$ne": True},
            "kind": {"$in": [None, "activation"]},
            "created_at": {"$lt": cutoff},
        },
        {"$set": {
            "status": "failed",
            "activation_error": "Rejeté automatiquement après 12h sans confirmation.",
            "rejected_at": datetime.now(timezone.utc),
            "rejected_by": "auto:timeout-12h",
            "updated_at": datetime.now(timezone.utc),
        }},
    )
    if swept.modified_count:
        log.info("Auto-rejected %d activations older than 12h", swept.modified_count)

    q = {"status": status_filter} if status_filter else {}
    items = await db.activations.find(q, {"_id": 0}).sort("created_at", -1).to_list(500)
    # Tag legacy activations rows (manual / crypto) so the UI knows for sure
    for it in items:
        it.setdefault("payment_method", "manual")
        it["source"] = "activation"

    # Enrich crypto_auto activations with the matching payment row so the admin
    # sees the deposit_address, tx_hash and gateway status inline.
    crypto_refs = [it.get("reference") for it in items if it.get("payment_method") == "crypto_auto" and it.get("reference")]
    if crypto_refs:
        pay_map = {}
        async for p in db.payments.find({"reference": {"$in": crypto_refs}, "provider": "izichange"}, {"_id": 0}):
            pay_map[p["reference"]] = p
        # Batch-fetch user emails so the admin can trace the account behind
        # each pending EasyChange (IziChange) payment intent without opening
        # a separate tab.
        user_ids = list({it.get("user_id") for it in items if it.get("payment_method") == "crypto_auto" and it.get("user_id")})
        user_map: dict = {}
        if user_ids:
            async for u in db.users.find({"id": {"$in": user_ids}}, {"_id": 0, "id": 1, "email": 1}):
                user_map[u["id"]] = u.get("email")
        for it in items:
            if it.get("payment_method") != "crypto_auto":
                continue
            p = pay_map.get(it.get("reference"))
            if p:
                it["deposit_address"] = p.get("deposit_address")
                it["tx_hash"] = p.get("tx_hash") or it.get("tx_hash")
                it["network"] = p.get("network") or "BEP20"
                it["provider"] = "izichange"
                it["gateway_status"] = p.get("status")
                it["expires_at"] = p.get("expires_at")
                # EasyChange (IziChange) payment-intent id — this is the ID
                # the merchant sees on the EasyChange dashboard when they need
                # to trace a stuck deposit for manual support.
                it["easychange_transaction_id"] = p.get("provider_intent_id")
            # Populate email if it wasn't stored on the activation doc (older rows).
            if not it.get("email") and it.get("user_id"):
                it["email"] = user_map.get(it["user_id"])

    # Merge current and historical automatic payments.
    # All three providers store their payment docs in `db.payments` with the
    # same basic shape, so we can iterate them uniformly.
    #
    # When the caller asks for a specific status we push the equivalent
    # filter into the MongoDB query so `.limit(500)` doesn't silently
    # truncate the result — this was the root cause of the "dashboard
    # says 108 pending, list only shows 4" discrepancy in prod.
    #
    # v27ac (2026-03-04) — biztranspay added so mobile-money AND crypto
    # USDT.BEP20 activations dispatched through BTP land in the admin panel
    # with the same buckets (pending / validated / rejected).
    payment_query: dict = {"provider": {"$exists": True, "$nin": ["izichange"]}}
    if status_filter == "pending":
        payment_query["$or"] = [
            {"status": "pending"},
            {"status": "paid", "activation_done": {"$ne": True}},
        ]
    elif status_filter == "validated":
        payment_query["status"] = "paid"
        payment_query["activation_done"] = True
    elif status_filter == "rejected":
        payment_query["status"] = {"$in": ["failed", "expired"]}
    auto_cursor = db.payments.find(payment_query, {"_id": 0}).sort("created_at", -1).limit(500)
    async for p in auto_cursor:
        raw_status = p.get("status") or "pending"
        if raw_status == "paid":
            mapped_status = "validated" if p.get("activation_done") else "pending"
        elif raw_status in ("failed", "expired"):
            mapped_status = "rejected"
        else:
            mapped_status = "pending"
        if status_filter and mapped_status != status_filter:
            continue
        provider_name = p.get("provider") or "historical"
        merged = {
            "id": p.get("reference"),
            "user_id": p.get("user_id"),
            "username": p.get("username"),
            "email": None,  # not stored on payment doc
            "level": p.get("level"),
            "amount": p.get("amount"),
            "currency": p.get("currency") or "XOF",
            "payment_method": "automatic",
            "operator": p.get("operator") or p.get("service_label"),
            "payment_phone": p.get("phone"),
            "payer_country": p.get("country_code"),
            "status": mapped_status,
            "created_at": p.get("created_at"),
            "updated_at": p.get("updated_at"),
            "validated_at": p.get("updated_at") if mapped_status == "validated" else None,
            "rejected_at": p.get("updated_at") if mapped_status == "rejected" else None,
            "transaction_ref": p.get("transaction_id"),
            "reference": p.get("reference"),
            "activation_done": bool(p.get("activation_done")),
            "activation_error": p.get("activation_error"),
            "source": "payment",
            "provider": provider_name,
            "is_stuck": (raw_status == "paid" and not p.get("activation_done")),
        }
        items.append(merged)

    # Sort the merged list by created_at desc (handle None safely)
    def _ts(x):
        v = x.get("created_at")
        if isinstance(v, datetime):
            return v
        try:
            return datetime.fromisoformat(str(v).replace("Z", "+00:00"))
        except Exception:
            return datetime.min.replace(tzinfo=timezone.utc)
    items.sort(key=_ts, reverse=True)
    return items


@admin_router.post("/activations/{activation_id}/validate", dependencies=[Depends(require_admin_operation)])
async def admin_validate_activation(activation_id: str, request: Request, admin=Depends(require_admin)):
    """Validate a pending activation. Works for BOTH manual/crypto activations
    (db.activations.id) AND automatic payments (db.payments.reference).
    """
    db = request.app.state.db
    act = await db.activations.find_one({"id": activation_id})
    if act:
        if act["status"] != "pending":
            raise HTTPException(400, "Activation déjà traitée.")
        try:
            await activate_level(db, act["user_id"], act["level"], source="admin_validate")
        except ValueError as e:
            raise HTTPException(400, str(e))
        await db.activations.update_one(
            {"id": activation_id},
            {"$set": {"status": "validated", "validated_at": datetime.now(timezone.utc), "validated_by": admin["id"]}},
        )
        await record_admin_operation_change(
            request, admin, "admin_validate_activation", activation_id,
            before={"status": act.get("status"), "level": act.get("level"),
                    "amount": act.get("amount")},
            after={"status": "validated", "level": act.get("level"),
                   "amount": act.get("amount")},
        )
        await db.admin_logs.insert_one({
            "id": str(uuid.uuid4()), "admin_id": admin["id"], "action": "validate_activation",
            "target": activation_id, "at": datetime.now(timezone.utc),
        })
        return {"ok": True}

    # Fallback: look up an automatic payment by reference.
    p = await db.payments.find_one({"reference": activation_id})
    if not p:
        raise HTTPException(404, "Activation introuvable.")
    level = int(p.get("level") or 1)
    if p.get("activation_done"):
        return {"ok": True, "already_activated": True, "level": level}
    # If user is already at-or-above this level, just reconcile the flag
    u_now = await db.users.find_one({"id": p["user_id"]}, {"_id": 0, "max_level": 1}) or {}
    if int(u_now.get("max_level") or 0) >= level:
        await db.payments.update_one(
            {"reference": activation_id},
            {"$set": {"status": "paid", "activation_done": True,
                      "validated_at": datetime.now(timezone.utc), "validated_by": admin["id"],
                      "updated_at": datetime.now(timezone.utc)},
             "$unset": {"activation_error": ""}},
        )
        return {"ok": True, "already_activated": True, "level": level}
    try:
        await activate_level(db, p["user_id"], level, source="admin_validate")
    except ValueError as e:
        raise HTTPException(400, str(e))
    await db.payments.update_one(
        {"reference": activation_id},
        {"$set": {"status": "paid", "activation_done": True,
                  "validated_at": datetime.now(timezone.utc), "validated_by": admin["id"],
                  "updated_at": datetime.now(timezone.utc)},
         "$unset": {"activation_error": ""}},
    )
    await record_admin_operation_change(
        request, admin, "admin_validate_payment", activation_id,
        before={"status": p.get("status"), "activation_done": p.get("activation_done"),
                "level": level, "amount": p.get("amount")},
        after={"status": "paid", "activation_done": True, "level": level,
               "amount": p.get("amount")},
    )
    await db.admin_logs.insert_one({
        "id": str(uuid.uuid4()), "admin_id": admin["id"], "action": "validate_payment",
        "target": activation_id, "at": datetime.now(timezone.utc),
    })
    return {"ok": True, "level": level}


@admin_router.post("/activations/{activation_id}/reject", dependencies=[Depends(require_admin_operation)])
async def admin_reject_activation(activation_id: str, request: Request, admin=Depends(require_admin)):
    """Reject a pending activation. Works for BOTH manual/crypto activations
    (db.activations.id) AND automatic payments (db.payments.reference).
    """
    db = request.app.state.db
    res = await db.activations.update_one(
        {"id": activation_id, "status": "pending"},
        {"$set": {"status": "rejected", "rejected_at": datetime.now(timezone.utc), "rejected_by": admin["id"]}},
    )
    if res.matched_count:
        original = await db.activations.find_one({"id": activation_id}, {"_id": 0})
        await record_admin_operation_change(
            request, admin, "admin_reject_activation", activation_id,
            before={"status": "pending", "level": (original or {}).get("level"),
                    "amount": (original or {}).get("amount")},
            after={"status": "rejected", "level": (original or {}).get("level"),
                   "amount": (original or {}).get("amount")},
        )
        await db.admin_logs.insert_one({
            "id": str(uuid.uuid4()), "admin_id": admin["id"], "action": "reject_activation",
            "target": activation_id, "at": datetime.now(timezone.utc),
        })
        return {"ok": True}

    # Fallback: automatic payment by reference.
    p = await db.payments.find_one({"reference": activation_id})
    if not p:
        raise HTTPException(404, "Activation introuvable.")
    if p.get("activation_done"):
        raise HTTPException(400, "Ce paiement a déjà été activé — impossible de rejeter.")
    await db.payments.update_one(
        {"reference": activation_id},
        {"$set": {"status": "failed",
                  "activation_error": f"Rejeté par l'admin {admin.get('username')}",
                  "rejected_at": datetime.now(timezone.utc), "rejected_by": admin["id"],
                  "updated_at": datetime.now(timezone.utc)}},
    )
    await record_admin_operation_change(
        request, admin, "admin_reject_payment", activation_id,
        before={"status": p.get("status"), "activation_done": p.get("activation_done"),
                "level": p.get("level"), "amount": p.get("amount")},
        after={"status": "failed", "activation_done": False,
               "level": p.get("level"), "amount": p.get("amount")},
    )
    await db.admin_logs.insert_one({
        "id": str(uuid.uuid4()), "admin_id": admin["id"], "action": "reject_payment",
        "target": activation_id, "at": datetime.now(timezone.utc),
    })
    return {"ok": True}


@admin_router.delete("/users/{user_id}", dependencies=[Depends(require_admin_operation)])
async def admin_delete_user(user_id: str, request: Request, admin=Depends(require_admin)):
    """Hard-delete a user and all their related data (payments, activations,
    withdrawals, mission claims). Safety guards:
      • Cannot delete admin accounts.
      • Cannot delete users with matrix positions (max_level > 0) to protect
        the binary matrix integrity. Use the audit script for those cases.
      • Children (users whose sponsor_id points to this user) are re-assigned
        to the admin to avoid orphan references.
    """
    db = request.app.state.db
    u = await db.users.find_one({"id": user_id}, {"_id": 0})
    if not u:
        raise HTTPException(404, "Utilisateur introuvable.")
    if u.get("is_admin") or u.get("email") == os.environ.get("ADMIN_EMAIL"):
        raise HTTPException(400, "Impossible de supprimer un compte administrateur.")
    if int(u.get("max_level") or 0) > 0:
        raise HTTPException(400, f"Impossible de supprimer {u['username']} : niveau {u['max_level']} activé. Utilisez l'audit avant de supprimer.")
    # Re-assign children to the admin to avoid orphan sponsor_id references
    admin_id = admin["id"]
    children_res = await db.users.update_many(
        {"sponsor_id": user_id}, {"$set": {"sponsor_id": admin_id}},
    )
    # Hard delete all related data
    payments_del = await db.payments.delete_many({"user_id": user_id})
    activations_del = await db.activations.delete_many({"user_id": user_id})
    withdrawals_del = await db.withdrawals.delete_many({"user_id": user_id})
    matrix_del = await db.matrix.delete_many({"user_id": user_id})
    # Mission claims (if module enabled)
    try:
        mission_claims_del = await db.mission_claims.delete_many({"user_id": user_id})
        mission_claims_count = mission_claims_del.deleted_count
    except Exception:
        mission_claims_count = 0
    try:
        notifications_del = await db.notifications.delete_many({"user_id": user_id})
        notifications_count = notifications_del.deleted_count
    except Exception:
        notifications_count = 0
    # Finally, the user
    await db.users.delete_one({"id": user_id})
    await db.admin_logs.insert_one({
        "id": str(uuid.uuid4()), "admin_id": admin_id, "action": "delete_user",
        "target": user_id,
        "metadata": {
            "username": u.get("username"), "email": u.get("email"),
            "children_reassigned": children_res.modified_count,
            "payments_deleted": payments_del.deleted_count,
            "activations_deleted": activations_del.deleted_count,
            "withdrawals_deleted": withdrawals_del.deleted_count,
            "matrix_positions_deleted": matrix_del.deleted_count,
            "mission_claims_deleted": mission_claims_count,
            "notifications_deleted": notifications_count,
        },
        "at": datetime.now(timezone.utc),
    })
    await record_admin_operation_change(
        request, admin, "admin_user_deleted", user_id,
        before={key: u.get(key) for key in (
            "status", "role", "balance_profit", "balance_upgrade", "max_level",
            "sponsor_id", "withdrawals_disabled",
        )},
        after={
            "deleted": True,
            "children_reassigned": children_res.modified_count,
            "payments_deleted": payments_del.deleted_count,
            "activations_deleted": activations_del.deleted_count,
            "withdrawals_deleted": withdrawals_del.deleted_count,
            "mission_claims_deleted": mission_claims_count,
            "notifications_deleted": notifications_count,
        },
    )
    return {
        "ok": True,
        "deleted_user": u.get("username"),
        "children_reassigned": children_res.modified_count,
        "payments_deleted": payments_del.deleted_count,
        "activations_deleted": activations_del.deleted_count,
        "withdrawals_deleted": withdrawals_del.deleted_count,
        "matrix_positions_deleted": matrix_del.deleted_count,
    }


@admin_router.get("/withdrawals")
async def admin_list_withdrawals(request: Request, status_filter: Optional[str] = Query(None, alias="status")):
    """Unified withdrawals list: MLM commissions + Paid Missions.
    Each item exposes a `withdrawal_type` ∈ {"commissions", "mission"} so the
    UI can render a distinguishing badge.

    v27ae (2026-03-04) — status_filter is expanded so gateway-lifecycle
    statuses land in the correct admin sub-tab :
        pending   ← pending | dispatched | processing
        validated ← validated | completed
        rejected  ← rejected | failed
    """
    db = request.app.state.db
    if status_filter == "pending":
        q = {"status": {"$in": ["pending", "dispatched", "processing", "unknown"]}}
    elif status_filter == "validated":
        q = {"status": {"$in": ["validated", "completed"]}}
    elif status_filter == "rejected":
        q = {"status": {"$in": ["rejected", "failed"]}}
    elif status_filter:
        q = {"status": status_filter}
    else:
        q = {}
    items = await db.withdrawals.find(q, {"_id": 0}).sort("created_at", -1).to_list(500)
    for it in items:
        it.setdefault("withdrawal_type", "commissions")
        it["source"] = "withdrawals"
    # Merge mission withdrawals
    try:
        async for mw in db.mission_withdrawals.find(q, {"_id": 0}).sort("created_at", -1).limit(500):
            it = {
                "id": mw.get("id"),
                "user_id": mw.get("user_id"),
                "username": mw.get("username"),
                "amount": float(mw.get("amount") or 0),
                "fee": float(mw.get("fee") or 0) if mw.get("fee") is not None else None,
                "fee_percent": mw.get("fee_percent"),
                "net_payout": float(mw.get("net_payout") or 0) if mw.get("net_payout") is not None else None,
                "status": mw.get("status", "pending"),
                "created_at": mw.get("created_at"),
                "decided_at": mw.get("decided_at"),
                "decided_by": mw.get("decided_by"),
                "reject_reason": mw.get("reject_reason"),
                "wallet": mw.get("wallet"),
                # Copied classic-wallet fields so the admin can pay from the
                # same panel without cross-referencing the users collection.
                "method": mw.get("method", ""),
                "operator": mw.get("operator", ""),
                "phone": mw.get("phone", ""),
                "network": mw.get("network", ""),
                "wallet_address": mw.get("wallet_address", ""),
                "full_name": mw.get("full_name", ""),
                "country": mw.get("country", ""),
                "withdrawal_type": "mission",
                "source": "mission_withdrawals",
            }
            items.append(it)
    except Exception:
        pass

    def _ts(x):
        v = x.get("created_at")
        if isinstance(v, datetime):
            return v
        try:
            return datetime.fromisoformat(str(v).replace("Z", "+00:00"))
        except Exception:
            return datetime.min.replace(tzinfo=timezone.utc)
    items.sort(key=_ts, reverse=True)
    return items


def _withdrawal_requires_provider_verification(wd: dict) -> bool:
    """Only gate actions when an automatic provider may actually hold the payout."""
    if wd.get("gateway") not in ("biztranspay", "biztranspay_crypto", "izichange", "moneyfusion"):
        return False
    if wd.get("admin_provider_verified_at"):
        return False
    return bool(
        wd.get("auto_dispatched")
        or wd.get("payout_id")
        or wd.get("btp_submission_claimed")
        or wd.get("gateway_status") in ("submitting", "pending", "unknown", "processing")
        or wd.get("status") in ("dispatched", "processing", "unknown")
    )


@admin_router.post("/withdrawals/{wd_id}/verify", dependencies=[Depends(require_admin_operation)])
async def admin_verify_withdrawal(
    wd_id: str, request: Request, body: dict | None = None,
    admin=Depends(require_admin),
):
    """Poll the original payout, then require an explicit audited attestation if unresolved."""
    db = request.app.state.db
    wd = await db.withdrawals.find_one({"id": wd_id}, {"_id": 0})
    if not wd:
        raise HTTPException(404, "Retrait introuvable.")
    if wd.get("status") in ("completed", "validated", "rejected", "failed"):
        return {"ok": True, "status": wd.get("status"), "already_terminal": True}

    provider_result: dict = {}
    verification_error = ""
    try:
        if wd.get("gateway") == "biztranspay":
            from biztranspay import reconcile_withdrawal
            provider_result = await reconcile_withdrawal(db, wd)
        elif wd.get("gateway") == "moneyfusion":
            from moneyfusion import reconcile_withdrawal
            provider_result = await reconcile_withdrawal(db, wd_id)
        elif wd.get("gateway") == "izichange" and wd.get("method") == "crypto":
            provider_result = await _reconcile_izichange_withdrawal(db, wd)
        elif wd.get("gateway") == "biztranspay_crypto" and wd.get("method") == "crypto":
            provider_result = await _reconcile_biztranspay_crypto_withdrawal(db, wd)
    except HTTPException as exc:
        verification_error = str(exc.detail)[:240]
    except Exception:
        log.exception("Admin withdrawal provider verification failed wd=%s", wd_id)
        verification_error = "Le statut n’a pas pu être récupéré automatiquement."

    current = await db.withdrawals.find_one({"id": wd_id}, {"_id": 0})
    if not current:
        raise HTTPException(404, "Retrait introuvable.")
    if current.get("status") in ("completed", "validated", "rejected", "failed"):
        await db.admin_logs.insert_one({
            "id": str(uuid.uuid4()), "admin_id": admin["id"],
            "action": "verify_withdrawal_provider_terminal", "target": wd_id,
            "gateway": wd.get("gateway"), "status": current.get("status"),
            "at": datetime.now(timezone.utc),
        })
        if (
            current.get("status") != wd.get("status")
            or current.get("gateway_status") != wd.get("gateway_status")
        ):
            await record_admin_operation_change(
                request, admin, "withdrawal_provider_status_reconciled", wd_id,
                before={"status": wd.get("status"), "gateway_status": wd.get("gateway_status"),
                        "amount": wd.get("amount"), "user_id": wd.get("user_id")},
                after={"status": current.get("status"),
                       "gateway_status": current.get("gateway_status"),
                       "amount": current.get("amount"), "user_id": current.get("user_id")},
            )
        return {"ok": True, "status": current.get("status"), "provider_confirmed": True}

    manual_confirmation = bool((body or {}).get("manual_confirmation"))
    if not manual_confirmation:
        message = (
            verification_error
            or provider_result.get("message")
            or "Le prestataire n’a pas encore renvoyé de statut final."
        )
        if (
            current.get("status") != wd.get("status")
            or current.get("gateway_status") != wd.get("gateway_status")
        ):
            await record_admin_operation_change(
                request, admin, "withdrawal_provider_status_reconciled", wd_id,
                before={"status": wd.get("status"), "gateway_status": wd.get("gateway_status"),
                        "amount": wd.get("amount"), "user_id": wd.get("user_id")},
                after={"status": current.get("status"),
                       "gateway_status": current.get("gateway_status"),
                       "amount": current.get("amount"), "user_id": current.get("user_id")},
            )
        return {
            "ok": False, "requires_manual_confirmation": True,
            "message": (
                f"{message} Vérifiez le résultat directement auprès du prestataire. "
                "Confirmez uniquement après cette vérification."
            ),
            "status": current.get("status"),
        }

    now = datetime.now(timezone.utc)
    updated = await db.withdrawals.update_one(
        {"id": wd_id, "status": {"$in": ["pending", "dispatched", "processing", "unknown"]}},
        {"$set": {
            "admin_provider_verified_at": now,
            "admin_provider_verified_by": admin["id"],
            "admin_provider_verified_status": str(
                provider_result.get("status")
                or current.get("gateway_status")
                or "manual_check"
            )[:80],
        }},
    )
    if not updated.modified_count:
        raise HTTPException(409, "Le statut a changé. Actualisez les retraits avant de continuer.")
    await db.admin_logs.insert_one({
        "id": str(uuid.uuid4()), "admin_id": admin["id"],
        "action": "withdrawal_provider_manually_verified", "target": wd_id,
        "gateway": current.get("gateway"),
        "provider_status": provider_result.get("status") or current.get("gateway_status"),
        "at": now,
    })
    await record_admin_operation_change(
        request, admin, "withdrawal_provider_manual_verification_recorded", wd_id,
        before={"status": current.get("status"),
                "admin_provider_verified_at": current.get("admin_provider_verified_at"),
                "gateway_status": current.get("gateway_status"),
                "amount": current.get("amount"), "user_id": current.get("user_id")},
        after={"status": current.get("status"), "admin_provider_verified": True,
               "provider_status": provider_result.get("status")
                   or current.get("gateway_status"),
               "amount": current.get("amount"), "user_id": current.get("user_id")},
    )
    return {
        "ok": True, "manual_confirmation_recorded": True,
        "message": "Vérification enregistrée. Valider ou Rejeter ne renverra pas le retrait au prestataire.",
    }


async def _reconcile_biztranspay_admin_action(db, wd: dict, admin: dict, action: str) -> dict:
    """Verify an already-submitted Biz-transPay transfer before admin actions."""
    from biztranspay import reconcile_withdrawal

    result = await reconcile_withdrawal(db, wd)
    current = await db.withdrawals.find_one({"id": wd["id"]}, {"_id": 0})
    if not current:
        raise HTTPException(404, "Retrait introuvable.")

    status = current.get("status")
    success_statuses = ("completed", "validated")
    expected = success_statuses if action == "validate" else ("rejected", "failed")
    if status in expected:
        await db.admin_logs.insert_one({
            "id": str(uuid.uuid4()), "admin_id": admin["id"],
            "action": f"reconcile_biztranspay_withdrawal_{action}",
            "target": wd["id"], "gateway_status": current.get("gateway_status"),
            "at": datetime.now(timezone.utc),
        })
        return {"ok": True, "auto_reconciled": True, "status": status,
                "gateway_status": current.get("gateway_status")}

    if status in success_statuses and action == "reject":
        raise HTTPException(409, "Biz-transPay confirme que le retrait est payé. Aucun remboursement n’a été effectué.")
    if status in ("rejected", "failed") and action == "validate":
        raise HTTPException(409, "Biz-transPay confirme le rejet du retrait. Actualisez la liste.")

    gateway_status = result.get("gateway_status") or current.get("gateway_status") or "inconnu"
    if not result.get("ok") and result.get("reason"):
        gateway_status = result["reason"]
    raise HTTPException(
        409,
        f"Biz-transPay n’a pas encore confirmé un statut final (statut : {gateway_status}). "
        "Aucune validation ni aucun remboursement manuel n’a été effectué.",
    )


async def _finalize_admin_withdrawal_validation(db, wd: dict) -> int:
    """Apply idempotent local accounting and notification after status claim."""
    wd_id = str(wd.get("id") or "")
    user_id = wd.get("user_id")
    user = await db.users.find_one({"id": user_id}, {"_id": 0, "id": 1})
    if not user:
        raise HTTPException(404, "Compte du bénéficiaire introuvable.")

    marker = {
        "biztranspay": "biztranspay_completed_withdrawals",
        "moneyfusion": "moneyfusion_completed_withdrawals",
    }.get(wd.get("gateway"), "admin_validated_withdrawals")
    amount = float(wd.get("amount") or 0)
    accounted = await db.users.update_one(
        {"id": user_id, marker: {"$ne": wd_id}},
        {"$inc": {"total_withdrawn": amount},
         "$addToSet": {marker: wd_id}},
    )
    now = datetime.now(timezone.utc)
    notification_id = f"withdrawal:{wd_id}:completed"
    title = "Retrait validé"
    body = f"Votre retrait de {int(amount):,} FCFA a été validé.".replace(",", " ")
    try:
        await db.notifications.update_one(
            {"_id": notification_id},
            {"$setOnInsert": {
                "id": notification_id, "user_id": user_id,
                "kind": "withdrawal_status", "title": title, "body": body,
                "meta": {"withdrawal_id": wd_id, "status": "validated",
                         "gateway": wd.get("gateway")},
                "read": False, "created_at": now,
            }},
            upsert=True,
        )
    except Exception:
        log.exception("Manual withdrawal notification persistence failed wd=%s", wd_id)
    if accounted.modified_count:
        try:
            from push_helper import push_to_user
            await push_to_user(
                db, user_id, title=title, body=body,
                link="/(app)/withdrawal",
                data={"kind": "withdrawal_status", "withdrawal_id": wd_id,
                      "status": "validated"},
                tag=notification_id,
            )
        except Exception:
            log.debug("Manual withdrawal push notification failed wd=%s", wd_id)
    return accounted.modified_count


@admin_router.post("/withdrawals/{wd_id}/validate", dependencies=[Depends(require_admin_operation)])
async def admin_validate_withdrawal(wd_id: str, request: Request, admin=Depends(require_admin)):
    db = request.app.state.db
    wd = await db.withdrawals.find_one({"id": wd_id})
    if wd:
        active_statuses = ("pending", "dispatched", "processing", "unknown")
        current_status = wd.get("status") or "pending"
        if current_status in ("validated", "completed"):
            if current_status == "validated" and wd.get("manual_validation_source") == "admin_override":
                await _finalize_admin_withdrawal_validation(db, wd)
            return {"ok": True, "status": current_status, "already_validated": True}
        if current_status in ("rejected", "failed"):
            raise HTTPException(409, "Ce retrait est déjà rejeté et ne peut pas être validé.")
        if current_status not in active_statuses:
            raise HTTPException(400, "Statut du retrait non pris en charge.")
        if _withdrawal_requires_provider_verification(wd):
            raise HTTPException(
                409,
                "Ce retrait a peut-être déjà été envoyé. Cliquez sur « Vérifier » "
                "et confirmez le résultat auprès du prestataire avant de le valider.",
            )

        if wd.get("method") == "crypto":
            outcome = await _settle_crypto_withdrawal(
                db, wd, "validated",
                str(wd.get("gateway_status") or "admin_verified"),
                source="admin",
            )
            if not outcome.get("ok"):
                raise HTTPException(409, "Le retrait crypto n’a pas pu être validé.")
            await record_admin_operation_change(
                request, admin, "admin_validate_crypto_withdrawal", wd_id,
                before={"status": current_status, "amount": wd.get("amount"),
                        "user_id": wd.get("user_id")},
                after={"status": outcome.get("status"), "amount": wd.get("amount"),
                       "user_id": wd.get("user_id")},
            )
            await db.admin_logs.insert_one({
                "id": str(uuid.uuid4()), "admin_id": admin["id"],
                "action": "validate_crypto_withdrawal_status_only", "target": wd_id,
                "gateway": wd.get("gateway"), "previous_status": current_status,
                "provider_submission_present": bool(wd.get("payout_id") or wd.get("auto_dispatched")),
                "at": datetime.now(timezone.utc),
            })
            return {"ok": True, "status": outcome["status"], "provider_request_sent": False}

        user = await db.users.find_one({"id": wd.get("user_id")}, {"_id": 0, "id": 1})
        if not user:
            raise HTTPException(404, "Compte du bénéficiaire introuvable.")

        now = datetime.now(timezone.utc)
        claimed = await db.withdrawals.update_one(
            {"id": wd_id, "status": {"$in": active_statuses}},
            {"$set": {
                "status": "validated",
                "validated_at": now,
                "validated_by": admin["id"],
                "manual_validation_source": "admin_override",
            }},
        )
        if not claimed.modified_count:
            current = await db.withdrawals.find_one({"id": wd_id}, {"_id": 0})
            if current and current.get("status") in ("validated", "completed"):
                if current.get("status") == "validated" and current.get("manual_validation_source") == "admin_override":
                    await _finalize_admin_withdrawal_validation(db, current)
                return {"ok": True, "status": current["status"], "already_validated": True}
            raise HTTPException(409, "Le statut du retrait a changé. Actualisez avant de continuer.")

        await _finalize_admin_withdrawal_validation(db, wd)

        await record_admin_operation_change(
            request, admin, "admin_validate_withdrawal", wd_id,
            before={"status": current_status, "amount": wd.get("amount"),
                    "user_id": wd.get("user_id")},
            after={"status": "validated", "amount": wd.get("amount"),
                   "user_id": wd.get("user_id")},
        )
        await db.admin_logs.insert_one({
            "id": str(uuid.uuid4()), "admin_id": admin["id"],
            "action": "validate_withdrawal_status_only", "target": wd_id,
            "gateway": wd.get("gateway"), "previous_status": current_status,
            "provider_submission_present": bool(
                wd.get("payout_id") or wd.get("auto_dispatched")
                or wd.get("btp_submission_claimed")
            ),
            "at": now,
        })
        return {"ok": True, "status": "validated", "provider_request_sent": False}
    # Fallback: mission withdrawal (delegate to the missions module's logic)
    mw = await db.mission_withdrawals.find_one({"id": wd_id})
    if not mw:
        raise HTTPException(404, "Retrait introuvable.")
    if mw["status"] != "pending":
        raise HTTPException(400, "Déjà traité.")
    await db.mission_withdrawals.update_one(
        {"id": wd_id},
        {"$set": {"status": "validated", "decided_at": datetime.now(timezone.utc), "decided_by": admin.get("username")}},
    )
    await record_admin_operation_change(
        request, admin, "admin_validate_mission_withdrawal", wd_id,
        before={"status": mw.get("status"), "amount": mw.get("amount"),
                "user_id": mw.get("user_id")},
        after={"status": "validated", "amount": mw.get("amount"),
               "user_id": mw.get("user_id")},
    )
    await db.admin_logs.insert_one({
        "id": str(uuid.uuid4()), "admin_id": admin["id"], "action": "validate_mission_withdrawal",
        "target": wd_id, "at": datetime.now(timezone.utc),
    })
    return {"ok": True}


@admin_router.post("/withdrawals/{wd_id}/reject", dependencies=[Depends(require_admin_operation)])
async def admin_reject_withdrawal(wd_id: str, request: Request, admin=Depends(require_admin), body: dict | None = None):
    db = request.app.state.db
    reason = ((body or {}) if isinstance(body, dict) else {}).get("reason") or ""
    wd = await db.withdrawals.find_one({"id": wd_id})
    if wd:
        if _withdrawal_requires_provider_verification(wd):
            raise HTTPException(
                409,
                "Ce retrait a peut-être déjà été envoyé. Cliquez sur « Vérifier » "
                "et confirmez auprès du prestataire que le transfert n’a pas été payé avant de le rejeter.",
            )
        if wd.get("method") == "crypto":
            if wd.get("status") not in ("pending", "dispatched", "processing", "unknown"):
                raise HTTPException(400, "Déjà traité.")
            outcome = await _settle_crypto_withdrawal(
                db, wd, "rejected",
                str(wd.get("gateway_status") or "admin_rejected"),
                source="admin",
            )
            if not outcome.get("ok"):
                raise HTTPException(409, "Le retrait crypto n’a pas pu être remboursé.")
            await record_admin_operation_change(
                request, admin, "admin_reject_crypto_withdrawal", wd_id,
                before={"status": wd.get("status"), "amount": wd.get("amount"),
                        "user_id": wd.get("user_id")},
                after={"status": outcome.get("status"), "amount": wd.get("amount"),
                       "user_id": wd.get("user_id"), "refunded": True},
            )
            await db.admin_logs.insert_one({
                "id": str(uuid.uuid4()), "admin_id": admin["id"],
                "action": "reject_crypto_withdrawal_refund", "target": wd_id,
                "gateway": wd.get("gateway"), "reason": reason[:300],
                "at": datetime.now(timezone.utc),
            })
            return {"ok": True, "status": outcome["status"], "refunded": True}
        btp_submitted = (
            wd.get("gateway") == "biztranspay"
            and wd.get("gateway_status") != "not_submitted"
            and (
                bool(wd.get("payout_id"))
                or bool(wd.get("auto_dispatched"))
                or bool(wd.get("btp_submission_claimed"))
            )
        )
        if btp_submitted and not wd.get("admin_provider_verified_at"):
            return await _reconcile_biztranspay_admin_action(db, wd, admin, "reject")
        if wd.get("gateway") == "moneyfusion" and not wd.get("admin_provider_verified_at"):
            from moneyfusion import manual_withdrawal_action_allowed
            if not await manual_withdrawal_action_allowed(db, wd_id):
                raise HTTPException(409, "Impossible de rembourser un transfert MoneyFusion en cours ou au résultat inconnu. Vérifiez d’abord son statut dans les réglages MoneyFusion.")
        # v27ag (2026-03-04) — accept reject on gateway-lifecycle statuses
        # too (dispatched / processing), not just pending. Otherwise stuck
        # auto-retraits are unrejectable from the admin panel.
        if wd["status"] not in ("pending", "dispatched", "processing", "unknown"):
            raise HTTPException(400, "Déjà traité.")
        # Claim before refunding. MoneyFusion may have reserved the transfer
        # after this handler read it; never refund a concurrently sent payout.
        claimed = await db.withdrawals.update_one(
            {"id": wd_id, "status": wd["status"], "$or": [
                {"gateway": {"$ne": "moneyfusion"}},
                {"gateway_status": "refused"},
                {"admin_provider_verified_at": {"$exists": True}},
            ]},
            {"$set": {"status": "rejected", "rejected_at": datetime.now(timezone.utc), "rejected_by": admin["id"], "reject_reason": reason}},
        )
        if not claimed.modified_count:
            raise HTTPException(409, "Le statut du retrait a changé. Actualisez avant de continuer.")
        await restore_profit_balance(
            db, wd["user_id"], float(wd.get("amount") or 0), wd.get("tracking_allocation"),
            extra_filter={"admin_rejected_withdrawals": {"$ne": wd_id}},
            extra_add_to_set={"admin_rejected_withdrawals": wd_id},
        )
        await record_admin_operation_change(
            request, admin, "admin_reject_withdrawal", wd_id,
            before={"status": wd.get("status"), "amount": wd.get("amount"),
                    "user_id": wd.get("user_id")},
            after={"status": "rejected", "amount": wd.get("amount"),
                   "user_id": wd.get("user_id"), "refunded": True},
        )
        now = datetime.now(timezone.utc)
        notification_id = f"withdrawal:{wd_id}:rejected"
        try:
            await db.notifications.update_one(
                {"_id": notification_id},
                {"$setOnInsert": {
                    "id": notification_id, "user_id": wd["user_id"],
                    "kind": "withdrawal_status", "title": "Retrait rejeté",
                    "body": f"Votre retrait de {int(float(wd.get('amount') or 0)):,} FCFA a été rejeté et remboursé.".replace(",", " "),
                    "meta": {"withdrawal_id": wd_id, "status": "rejected",
                             "gateway": wd.get("gateway")},
                    "read": False, "created_at": now,
                }},
                upsert=True,
            )
            from push_helper import push_to_user
            await push_to_user(
                db, wd["user_id"], title="Retrait rejeté",
                body=f"Votre retrait de {int(float(wd.get('amount') or 0)):,} FCFA a été rejeté et remboursé.".replace(",", " "),
                link="/(app)/withdrawal",
                data={"kind": "withdrawal_status", "withdrawal_id": wd_id, "status": "rejected"},
                tag=notification_id,
            )
        except Exception:
            log.exception("Admin withdrawal rejection notification failed wd=%s", wd_id)
        await db.admin_logs.insert_one({
            "id": str(uuid.uuid4()), "admin_id": admin["id"], "action": "reject_withdrawal",
            "target": wd_id, "at": datetime.now(timezone.utc),
        })
        return {"ok": True}
    # Fallback: mission withdrawal
    mw = await db.mission_withdrawals.find_one({"id": wd_id})
    if not mw:
        raise HTTPException(404, "Retrait introuvable.")
    if mw["status"] != "pending":
        raise HTTPException(400, "Déjà traité.")
    # Refund the mission wallet
    try:
        from missions import BALANCE_FIELD as _MBF
        bal_field = _MBF.get(mw.get("wallet"))
    except Exception:
        bal_field = None
    if bal_field:
        await db.users.update_one({"id": mw["user_id"]}, {"$inc": {bal_field: float(mw.get("amount") or 0)}})
    await db.mission_withdrawals.update_one(
        {"id": wd_id},
        {"$set": {"status": "rejected", "decided_at": datetime.now(timezone.utc), "decided_by": admin.get("username"), "reject_reason": reason}},
    )
    await record_admin_operation_change(
        request, admin, "admin_reject_mission_withdrawal", wd_id,
        before={"status": mw.get("status"), "amount": mw.get("amount"),
                "user_id": mw.get("user_id")},
        after={"status": "rejected", "amount": mw.get("amount"),
                   "user_id": mw.get("user_id"), "reason_provided": bool(reason)},
    )
    await db.admin_logs.insert_one({
        "id": str(uuid.uuid4()), "admin_id": admin["id"], "action": "reject_mission_withdrawal",
        "target": wd_id, "at": datetime.now(timezone.utc),
    })
    return {"ok": True}


@admin_router.get("/announcements")
async def admin_list_announcements(request: Request):
    db = request.app.state.db
    return await db.announcements.find({}, {"_id": 0}).sort("created_at", -1).to_list(200)


@admin_router.post("/announcements")
async def admin_create_announcement(data: AnnouncementIn, request: Request):
    db = request.app.state.db
    doc = data.model_dump()
    doc["id"] = str(uuid.uuid4())
    doc["created_at"] = datetime.now(timezone.utc)
    await db.announcements.insert_one(doc)
    doc.pop("_id", None)
    if doc.get("active", True):
        try:
            from official_news_notifications import notify_visible_announcement
            await notify_visible_announcement(db, doc["id"])
        except Exception:
            log.exception("Could not notify users about announcement %s", doc["id"])
    return doc


@admin_router.delete("/announcements/{aid}")
async def admin_delete_announcement(aid: str, request: Request):
    db = request.app.state.db
    await db.announcements.delete_one({"id": aid})
    return {"ok": True}


@admin_router.post("/announcements/{aid}/toggle")
async def admin_toggle_announcement(aid: str, request: Request):
    db = request.app.state.db
    a = await db.announcements.find_one({"id": aid})
    if not a:
        raise HTTPException(404, "Introuvable.")
    becoming_visible = not a.get("active", True)
    await db.announcements.update_one({"id": aid}, {"$set": {"active": becoming_visible}})
    if becoming_visible:
        try:
            from official_news_notifications import notify_visible_announcement
            await notify_visible_announcement(db, aid)
        except Exception:
            log.exception("Could not notify users about announcement %s", aid)
    return {"ok": True}


@admin_router.get("/channels")
async def admin_list_channels(request: Request):
    db = request.app.state.db
    return await db.channels.find({}, {"_id": 0}).to_list(200)


@admin_router.post("/channels")
async def admin_create_channel(data: ChannelIn, request: Request):
    db = request.app.state.db
    doc = data.model_dump()
    doc["id"] = str(uuid.uuid4())
    doc["created_at"] = datetime.now(timezone.utc)
    await db.channels.insert_one(doc)
    doc.pop("_id", None)
    return doc


@admin_router.delete("/channels/{cid}")
async def admin_delete_channel(cid: str, request: Request):
    db = request.app.state.db
    await db.channels.delete_one({"id": cid})
    return {"ok": True}


@admin_router.get("/logs")
async def admin_logs_list(request: Request):
    db = request.app.state.db
    return await db.admin_logs.find({}, {"_id": 0}).sort("at", -1).to_list(200)


@admin_router.post("/withdrawals/{wd_id}/reconcile", dependencies=[Depends(require_admin_operation)])
async def admin_reconcile_withdrawal(wd_id: str, request: Request, admin=Depends(require_admin)):
    """Force-poll the original provider for a stuck auto-dispatched withdrawal."""
    db = request.app.state.db
    wd = await db.withdrawals.find_one({"id": wd_id}, {"_id": 0})
    if not wd:
        raise HTTPException(404, "Retrait introuvable.")
    if wd.get("gateway") == "biztranspay":
        from biztranspay import reconcile_withdrawal as _btp_recon
        result = await _btp_recon(db, wd)
    elif wd.get("gateway") == "moneyfusion":
        from moneyfusion import reconcile_withdrawal as _mf_recon
        result = await _mf_recon(db, wd_id)
    elif wd.get("gateway") == "izichange" and wd.get("method") == "crypto":
        result = await _reconcile_izichange_withdrawal(db, wd)
    elif wd.get("gateway") == "biztranspay_crypto" and wd.get("method") == "crypto":
        result = await _reconcile_biztranspay_crypto_withdrawal(db, wd)
    else:
        raise HTTPException(400, f"Vérification non prise en charge pour la passerelle '{wd.get('gateway')}'.")
    latest = await db.withdrawals.find_one({"id": wd_id}, {"_id": 0, "status": 1})
    await record_admin_operation_change(
        request, admin, "admin_withdrawal_reconciled", wd_id,
        before={"status": wd.get("status"), "amount": wd.get("amount"),
                "user_id": wd.get("user_id")},
        after={"status": (latest or {}).get("status"), "result": result},
    )
    return result


@admin_router.post("/withdrawals/reconcile-all", dependencies=[Depends(require_admin_operation)])
async def admin_reconcile_all_withdrawals(request: Request, admin=Depends(require_admin)):
    """One-shot sweep of eligible, in-flight Mobile Money provider withdrawals."""
    db = request.app.state.db
    from biztranspay import reconcile_all_dispatched as _btp_recon_all
    from moneyfusion import reconcile_all_dispatched as _mf_recon_all
    btp_result, mf_result = await asyncio.gather(
        _btp_recon_all(db, max_docs=100),
        _mf_recon_all(db, max_docs=50),
    )
    result = {
        "ok": True,
        "updated": int(btp_result.get("updated") or 0) + int(mf_result.get("updated") or 0),
        "biztranspay": btp_result,
        "moneyfusion": mf_result,
    }
    await record_admin_operation_change(
        request, admin, "admin_withdrawals_reconciled", "all-eligible-withdrawals",
        before={},
        after={"updated": result["updated"],
               "biztranspay": btp_result, "moneyfusion": mf_result},
    )
    return result


@admin_router.get("/stats/timeseries")
async def admin_timeseries(request: Request, days: int = 14):
    db = request.app.state.db
    start = datetime.now(timezone.utc) - timedelta(days=days)

    async def series(collection: str, match: dict | None = None):
        pipeline = []
        match_q = {"created_at": {"$gte": start}}
        if match:
            match_q.update(match)
        pipeline.append({"$match": match_q})
        pipeline.append({"$group": {
            "_id": {"$dateToString": {"format": "%Y-%m-%d", "date": "$created_at"}},
            "count": {"$sum": 1},
        }})
        pipeline.append({"$sort": {"_id": 1}})
        return await db[collection].aggregate(pipeline).to_list(60)

    return {
        "registrations": await series("users"),
        "activations": await series("activations", {"status": "validated"}),
        "withdrawals": await series("withdrawals", {"status": "validated"}),
    }


@admin_router.get("/settings/manual-payment")
async def admin_get_manual_payment(request: Request):
    db = request.app.state.db
    doc = await db.app_settings.find_one({"_id": "manual_payment"}, {"_id": 0}) or {}
    return {
        "enabled": bool(doc.get("enabled", False)),
        "payment_url": doc.get("payment_url") or "",
        "title": doc.get("title") or "Paiement manuel",
        "instructions": doc.get("instructions") or "",
        "phone_to_pay": doc.get("phone_to_pay") or "",
        "operator_name": doc.get("operator_name") or "",
        "allowed_countries": doc.get("allowed_countries") or [],
        "updated_at": doc.get("updated_at"),
        "updated_by": doc.get("updated_by"),
    }


@admin_router.put("/settings/manual-payment", dependencies=[Depends(require_admin_operation)])
async def admin_update_manual_payment(
    data: ManualPaymentSettings, request: Request, admin=Depends(require_admin),
):
    db = request.app.state.db
    previous = await db.app_settings.find_one({"_id": "manual_payment"}, {"_id": 0}) or {}
    payload = {
        "enabled": data.enabled,
        "payment_url": (data.payment_url or "").strip(),
        "title": (data.title or "Paiement manuel").strip(),
        "instructions": (data.instructions or "").strip(),
        "phone_to_pay": (data.phone_to_pay or "").strip(),
        "operator_name": (data.operator_name or "").strip(),
        "allowed_countries": [c.strip().upper() for c in (data.allowed_countries or []) if c and c.strip()],
        "updated_at": datetime.now(timezone.utc),
        "updated_by": admin.get("username"),
    }
    await db.app_settings.update_one(
        {"_id": "manual_payment"}, {"$set": payload}, upsert=True,
    )
    await record_admin_operation_change(
        request, admin, "manual_payment_settings_updated", "manual_payment",
        before=previous,
        after=payload,
    )
    return {"ok": True, "settings": payload}



# --- Withdrawal settings ---

@admin_router.get("/webhook-logs")
async def admin_webhook_logs(request: Request, limit: int = 50):
    """Return the most recent webhook hits for debugging."""
    db = request.app.state.db
    cursor = db.webhook_logs.find({}, {"_id": 0}).sort("received_at", -1).limit(min(max(1, limit), 200))
    out = []
    async for d in cursor:
        if isinstance(d.get("received_at"), datetime):
            d["received_at"] = d["received_at"].isoformat()
        out.append(d)
    return {"items": out, "count": len(out)}


@admin_router.get("/settings/crypto-payment")
async def admin_get_crypto_payment(request: Request):
    db = request.app.state.db
    doc = await db.app_settings.find_one({"_id": "crypto_payment"}, {"_id": 0}) or {}
    return {
        "enabled": bool(doc.get("enabled", False)),
        "network": doc.get("network") or "USDT BEP20",
        "wallet_address": doc.get("wallet_address") or "",
        "amount_usdt": doc.get("amount_usdt") or 5.0,
        "instructions": doc.get("instructions") or "",
        "updated_at": doc.get("updated_at"),
        "updated_by": doc.get("updated_by"),
    }


@admin_router.put("/settings/crypto-payment", dependencies=[Depends(require_admin_operation)])
async def admin_update_crypto_payment(
    data: CryptoPaymentSettings, request: Request, admin=Depends(require_admin),
):
    db = request.app.state.db
    previous = await db.app_settings.find_one({"_id": "crypto_payment"}, {"_id": 0}) or {}
    payload = {
        "enabled": bool(data.enabled),
        "network": (data.network or "USDT BEP20").strip(),
        "wallet_address": (data.wallet_address or "").strip(),
        "amount_usdt": float(data.amount_usdt or 5.0),
        "instructions": (data.instructions or "").strip(),
        "updated_at": datetime.now(timezone.utc),
        "updated_by": admin.get("username"),
    }
    await db.app_settings.update_one(
        {"_id": "crypto_payment"}, {"$set": payload}, upsert=True,
    )
    await record_admin_operation_change(
        request, admin, "crypto_payment_settings_updated", "crypto_payment",
        before=previous,
        after=payload,
    )
    return {"ok": True, "settings": payload}


@admin_router.get("/settings/commissions")
async def admin_get_commissions(request: Request):
    from referral_commissions import POOL_FCFA, get_commission_amounts
    amounts = await get_commission_amounts(request.app.state.db)
    return {**{f"level{level}": amount for level, amount in amounts.items()}, "pool": POOL_FCFA}


@admin_router.put("/settings/commissions", dependencies=[Depends(require_admin_operation)])
async def admin_update_commissions(request: Request, data: dict, admin=Depends(require_admin)):
    from referral_commissions import SETTINGS_KEY, get_commission_amounts, validate_amounts
    db = request.app.state.db
    try:
        value = validate_amounts(data)
    except ValueError as exc:
        raise HTTPException(400, str(exc))
    previous = {f"level{k}": v for k, v in (await get_commission_amounts(db)).items()}
    await db.app_settings.update_one(
        {"key": SETTINGS_KEY},
        {"$set": {"value": value, "updated_at": datetime.now(timezone.utc),
                  "updated_by": admin.get("username")}},
        upsert=True,
    )
    await record_admin_operation_change(
        request, admin, "referral_commissions_updated", SETTINGS_KEY,
        before=previous, after=value,
    )
    return value


@admin_router.get("/settings/withdrawal")
async def admin_get_withdrawal_settings(request: Request):
    db = request.app.state.db
    settings = await _get_withdrawal_settings(db)
    raw = await db.app_settings.find_one({"_id": "withdrawal_settings"}, {"_id": 0}) or {}
    settings["updated_at"] = raw.get("updated_at")
    settings["updated_by"] = raw.get("updated_by")
    return settings


@admin_router.put("/settings/withdrawal", dependencies=[Depends(require_admin_operation)])
async def admin_update_withdrawal_settings(
    data: WithdrawalSettings, request: Request, admin=Depends(require_admin),
):
    db = request.app.state.db
    previous = await db.app_settings.find_one({"_id": "withdrawal_settings"}, {"_id": 0}) or {}
    payload = {
        "fee_percent": float(data.fee_percent),
        "fee_flat": float(data.fee_flat),
        "min_amount": float(data.min_amount),
        "max_amount": float(data.max_amount) if data.max_amount is not None else None,
        "crypto_fee_percent": float(data.crypto_fee_percent),
        "crypto_fee_flat": float(data.crypto_fee_flat),
        "crypto_min_amount": float(data.crypto_min_amount),
        "enabled": bool(data.enabled),
        "allowed_days": sorted({int(d) for d in (data.allowed_days or []) if 0 <= int(d) <= 6}),
        "open_time": data.open_time or "07:00",
        "close_time": data.close_time or "20:00",
        "timezone": data.timezone or "Africa/Lome",
        "updated_at": datetime.now(timezone.utc),
        "updated_by": admin.get("username"),
    }
    await db.app_settings.update_one(
        {"_id": "withdrawal_settings"}, {"$set": payload}, upsert=True,
    )
    await record_admin_operation_change(
        request, admin, "withdrawal_settings_updated", "withdrawal_settings",
        before=previous,
        after=payload,
    )
    return {"ok": True, "settings": payload}


# --- Support / Social links ---

@admin_router.get("/settings/support")
async def admin_get_support_links(request: Request):
    db = request.app.state.db
    doc = await db.app_settings.find_one({"_id": "support_links"}, {"_id": 0}) or {}
    out = _support_defaults(doc)
    out["updated_at"] = doc.get("updated_at")
    out["updated_by"] = doc.get("updated_by")
    return out


@admin_router.put("/settings/support")
async def admin_update_support_links(
    data: SupportLinks, request: Request, admin=Depends(require_admin),
):
    db = request.app.state.db
    payload = {
        "telegram_url": (data.telegram_url or "").strip(),
        "whatsapp_url": (data.whatsapp_url or "").strip(),
        "facebook_url": (data.facebook_url or "").strip(),
        "youtube_url": (data.youtube_url or "").strip(),
        "instagram_url": (data.instagram_url or "").strip(),
        "twitter_url": (data.twitter_url or "").strip(),
        "discord_url": (data.discord_url or "").strip(),
        "email": (data.email or "").strip(),
        "phone": (data.phone or "").strip(),
        "website_url": (data.website_url or "").strip(),
        "updated_at": datetime.now(timezone.utc),
        "updated_by": admin.get("username"),
    }
    await db.app_settings.update_one(
        {"_id": "support_links"}, {"$set": payload}, upsert=True,
    )
    return {"ok": True, "settings": payload}


# --- Community Popup ---

@admin_router.get("/settings/community-popup")
async def admin_get_community_popup(request: Request):
    db = request.app.state.db
    doc = await db.app_settings.find_one({"_id": "community_popup"}, {"_id": 0}) or {}
    out = _community_popup_defaults(doc)
    out["updated_at"] = doc.get("updated_at")
    out["updated_by"] = doc.get("updated_by")
    return out


@admin_router.put("/settings/community-popup")
async def admin_update_community_popup(
    data: CommunityPopupSettings, request: Request, admin=Depends(require_admin),
):
    db = request.app.state.db
    payload = {
        "enabled": bool(data.enabled),
        "title": (data.title or "").strip(),
        "description": (data.description or "").strip(),
        "image_url": (data.image_url or "").strip(),
        "telegram_url": (data.telegram_url or "").strip(),
        "button_label": (data.button_label or "🚀 REJOINDRE MAINTENANT").strip(),
        "auto_close_seconds": int(data.auto_close_seconds or 0),
        "updated_at": datetime.now(timezone.utc),
        "updated_by": admin.get("username"),
    }
    await db.app_settings.update_one(
        {"_id": "community_popup"}, {"$set": payload}, upsert=True,
    )
    return {"ok": True, "settings": payload}


# --- Trading Telegram channel (v26) ---

@admin_router.get("/settings/trading")
async def admin_get_trading_settings(request: Request):
    db = request.app.state.db
    doc = await db.app_settings.find_one({"_id": "trading_settings"}, {"_id": 0}) or {}
    out = _trading_defaults(doc)
    out["updated_at"] = doc.get("updated_at")
    out["updated_by"] = doc.get("updated_by")
    return out


@admin_router.put("/settings/trading")
async def admin_update_trading_settings(
    data: TradingSettings, request: Request, admin=Depends(require_admin),
):
    db = request.app.state.db
    url = (data.telegram_url or "").strip()
    if url and not (url.startswith("http://") or url.startswith("https://")):
        raise HTTPException(400, "L'URL Telegram doit commencer par http:// ou https://.")
    payload = {
        "enabled": bool(data.enabled),
        "telegram_url": url,
        "title": (data.title or "TRADING").strip(),
        "description": (data.description or "").strip(),
        "button_label": (data.button_label or "Accéder au canal Telegram").strip(),
        "updated_at": datetime.now(timezone.utc),
        "updated_by": admin.get("username"),
    }
    await db.app_settings.update_one(
        {"_id": "trading_settings"}, {"$set": payload}, upsert=True,
    )
    return {"ok": True, "settings": payload}


# --- Withdrawal settings ---

@admin_router.get("/payments/stuck")
async def admin_stuck_payments(request: Request, limit: int = 50):
    """List payments that are paid but failed to activate the user level.
    Used by the admin dashboard to surface and re-process bug-stranded
    transactions in one click."""
    db = request.app.state.db
    cursor = db.payments.find(
        {"status": "paid", "activation_done": {"$ne": True}},
        {
            "_id": 0,
            "reference": 1, "provider": 1, "user_id": 1, "username": 1,
            "level": 1, "amount": 1, "currency": 1, "phone": 1,
            "country_code": 1, "created_at": 1, "activation_error": 1,
        },
    ).sort("created_at", -1).limit(min(max(1, limit), 200))
    items = []
    async for d in cursor:
        if isinstance(d.get("created_at"), datetime):
            d["created_at"] = d["created_at"].isoformat()
        items.append(d)
    return {"items": items, "count": len(items)}


@admin_router.get("/payments")
async def admin_list_payments(
    request: Request,
    status_filter: Optional[str] = Query(None, alias="status",
        description="Filter by status: pending, paid, failed"),
    stuck_only: bool = Query(False, description="Show only paid+not-activated"),
    q: Optional[str] = Query(None, description="Search reference/username/transaction_id"),
    limit: int = 100,
):
    """List all payments (SendavaPay) with optional filters for the admin UI."""
    db = request.app.state.db
    flt: dict = {}
    if stuck_only:
        flt["status"] = "paid"
        flt["activation_done"] = {"$ne": True}
    elif status_filter:
        flt["status"] = status_filter
    if q:
        flt["$or"] = [
            {"reference": {"$regex": q, "$options": "i"}},
            {"username": {"$regex": q, "$options": "i"}},
            {"transaction_id": {"$regex": q, "$options": "i"}},
        ]

    cursor = db.payments.find(flt, {
        "_id": 0, "reference": 1, "provider": 1, "user_id": 1, "username": 1,
        "level": 1, "amount": 1, "currency": 1, "phone": 1, "country_code": 1,
        "status": 1, "activation_done": 1, "activation_error": 1,
        "transaction_id": 1, "payment_url": 1, "created_at": 1, "updated_at": 1,
    }).sort("created_at", -1).limit(min(max(1, limit), 500))
    items = []
    async for d in cursor:
        for k in ("created_at", "updated_at"):
            if isinstance(d.get(k), datetime):
                d[k] = d[k].isoformat()
        items.append(d)
    # Aggregate counts for the badge UI
    counts = {
        "total": await db.payments.count_documents({}),
        "pending": await db.payments.count_documents({"status": "pending"}),
        "paid": await db.payments.count_documents({"status": "paid"}),
        "failed": await db.payments.count_documents({"status": "failed"}),
        "stuck": await db.payments.count_documents({"status": "paid", "activation_done": {"$ne": True}}),
    }
    return {"items": items, "count": len(items), "counts": counts}


@admin_router.post("/payments/{reference}/reprocess", dependencies=[Depends(require_admin_operation)])
async def admin_reprocess_payment(reference: str, request: Request, admin=Depends(require_admin)):
    """Force-activate a paid payment whose activation step failed.

    Useful when the webhook arrived (status=paid) but `activate_level`
    raised an exception — see `activation_error` field on the payment.
    """
    db = request.app.state.db
    p = await db.payments.find_one({"reference": reference}, {"_id": 0})
    if not p:
        raise HTTPException(404, "Paiement introuvable")
    if p.get("status") != "paid":
        raise HTTPException(400, f"Le paiement n'est pas en statut paid (actuel: {p.get('status')})")
    level = int(p.get("level") or 1)
    if p.get("activation_done"):
        return {"ok": True, "already_activated": True, "level": level}
    # If the underlying user is already at-or-above this level, just mark the
    # payment as activated without calling activate_level again (which would
    # raise "Vous devez activer les niveaux dans l'ordre"). This handles the
    # case where a previous activation succeeded but the activation_done flag
    # was not set due to a downstream error.
    u = await db.users.find_one({"id": p["user_id"]}, {"_id": 0, "max_level": 1}) or {}
    if int(u.get("max_level") or 0) >= level:
        await db.payments.update_one(
            {"reference": reference},
            {"$set": {"activation_done": True}, "$unset": {"activation_error": ""}},
        )
        return {"ok": True, "already_activated": True, "level": level, "reconciled": True}
    try:
        await activate_level(db, p["user_id"], level, source="manual_reprocess")
        await db.payments.update_one(
            {"reference": reference},
            {"$set": {"activation_done": True}, "$unset": {"activation_error": ""}},
        )
        return {"ok": True, "level": level, "user_id": p["user_id"]}
    except Exception as exc:
        await db.payments.update_one(
            {"reference": reference},
            {"$set": {"activation_error": str(exc)}},
        )
        raise HTTPException(500, f"Activation échouée: {exc}")


# ─── Ghost-activation repair ────────────────────────────────────────────
# Bug 2026-09-07 v4 : some users ended up with `status="active"` while their
# `max_level` remained at 0. Root cause: an earlier version of
# `_apply_payment_success` pre-flipped the user's status BEFORE calling
# `activate_level`; when `activate_level` then raised, the status stayed
# stuck as "active" but no matrix placement / max_level bump happened.
# This endpoint scans for such ghost states and either:
#   • re-runs `activate_level` when a paid payment for L1 exists (idempotent
#     safe path via source="admin_validate"), or
#   • rolls the user back to `status="pending"` so the guard forces them
#     through the payment flow again.
@admin_router.get("/repair/ghost-activations")
async def admin_scan_ghost_activations(request: Request, _admin=Depends(require_admin)):
    """List users stuck with status=active + max_level=0 for admin review."""
    db = request.app.state.db
    items = []
    async for u in db.users.find(
        {"status": "active", "max_level": {"$lte": 0}, "role": "user"},
        {"_id": 0, "id": 1, "username": 1, "email": 1, "phone": 1, "country": 1,
         "sponsor_id": 1, "created_at": 1},
    ).sort("created_at", -1).limit(500):
        # attach the latest payment for context
        p = await db.payments.find_one(
            {"user_id": u["id"], "level": 1},
            {"_id": 0, "reference": 1, "status": 1, "amount": 1, "currency": 1,
             "activation_error": 1, "activation_done": 1, "gateway": 1,
             "provider": 1, "created_at": 1},
            sort=[("created_at", -1)],
        )
        if isinstance(u.get("created_at"), datetime):
            u["created_at"] = u["created_at"].isoformat()
        if p and isinstance(p.get("created_at"), datetime):
            p["created_at"] = p["created_at"].isoformat()
        u["latest_payment"] = p
        items.append(u)
    return {"count": len(items), "items": items}


@admin_router.post("/repair/ghost-activations", dependencies=[Depends(require_admin_operation)])
async def admin_repair_ghost_activations(request: Request, _admin=Depends(require_admin)):
    """Repair every user with the ACTIVE-but-lvl-0 ghost state.

    Strategy per user:
      1. If a paid or validated L1 payment exists → re-run activate_level
         via source='admin_validate' (idempotent, sets max_level=1).
      2. Otherwise → roll status back to 'pending' so the layout guard
         forces the user through the payment flow again.
    """
    db = request.app.state.db
    repaired: list[dict] = []
    rolled_back: list[dict] = []
    failed: list[dict] = []
    async for u in db.users.find(
        {"status": "active", "max_level": {"$lte": 0}, "role": "user"},
        {"_id": 0, "id": 1, "username": 1, "email": 1},
    ):
        uid = u["id"]
        p = await db.payments.find_one(
            {"user_id": uid, "level": 1,
             "status": {"$in": ["paid", "validated"]}},
            {"_id": 0, "reference": 1},
            sort=[("created_at", -1)],
        )
        if p:
            try:
                await activate_level(db, uid, 1, source="admin_validate")
                await db.payments.update_one(
                    {"reference": p["reference"]},
                    {"$set": {"activation_done": True, "status": "validated"},
                     "$unset": {"activation_error": ""}},
                )
                repaired.append({"user_id": uid, "username": u.get("username"),
                                 "reference": p["reference"]})
            except Exception as exc:
                failed.append({"user_id": uid, "username": u.get("username"),
                               "error": str(exc)[:200]})
        else:
            await db.users.update_one(
                {"id": uid},
                {"$set": {"status": "pending", "ghost_rolled_back_at":
                          datetime.now(timezone.utc)}},
            )
            rolled_back.append({"user_id": uid, "username": u.get("username")})
    return {"repaired": repaired, "rolled_back": rolled_back, "failed": failed,
            "totals": {"repaired": len(repaired), "rolled_back": len(rolled_back),
                       "failed": len(failed)}}


async def _verify_ashtec_payment(p: dict, order_id: str, request: Request) -> dict:
    db = request.app.state.db
    from ashtec_activation import _get_api_key as _ash_get_key  # type: ignore
    api_key = await _ash_get_key(db)
    if not api_key:
        return {"status": "pending", "message": "Clé AshtecPay non configurée — contactez l'admin."}
    txid = p.get("transaction_id")
    if not txid:
        return {"status": "pending", "message": "En attente du téléphone…"}
    resp = await ashtecpay.verify_payment(api_key=api_key, transaction_id=txid)
    sp_status = resp.get("status") or ""
    new_status = ashtecpay.normalize_status(sp_status)
    log.info("ashtecpay status poll ref=%s sp_status=%r success=%r → %s",
             order_id, sp_status, resp.get("success"), new_status)

    if new_status == "paid" and not p.get("activation_done"):
        level = int(p.get("level") or 1)
        u_now = await db.users.find_one({"id": p["user_id"]}, {"_id": 0, "max_level": 1, "status": 1}) or {}
        if int(u_now.get("max_level") or 0) >= level:
            if u_now.get("status") != "active":
                await db.users.update_one({"id": p["user_id"]}, {"$set": {"status": "active"}})
            await db.payments.update_one(
                {"reference": order_id},
                {"$set": {"status": "paid", "activation_done": True,
                          "ashtecpay_status": sp_status,
                          "updated_at": datetime.now(timezone.utc)},
                 "$unset": {"activation_error": ""}},
            )
            return {"status": "paid", "activation_done": True, "level": level, "reconciled": True}
        try:
            await activate_level(db, p["user_id"], level, source="ashtecpay")
            await db.users.update_one(
                {"id": p["user_id"], "status": {"$ne": "active"}},
                {"$set": {"status": "active"}},
            )
            await db.payments.update_one(
                {"reference": order_id},
                {"$set": {"status": "paid", "activation_done": True,
                          "ashtecpay_status": sp_status,
                          "updated_at": datetime.now(timezone.utc)},
                 "$unset": {"activation_error": ""}},
            )
            return {"status": "paid", "activation_done": True, "level": level}
        except Exception as exc:
            log.exception("ashtecpay activate_level failed for ref=%s: %s", order_id, exc)
            await db.payments.update_one(
                {"reference": order_id},
                {"$set": {"status": "paid", "activation_error": str(exc),
                          "ashtecpay_status": sp_status,
                          "updated_at": datetime.now(timezone.utc)}},
            )
            return {"status": "paid", "activation_done": False, "error": str(exc)}

    if new_status == "failed":
        await db.payments.update_one(
            {"reference": order_id},
            {"$set": {"status": "failed",
                      "activation_error": resp.get("message") or "Paiement refusé",
                      "ashtecpay_status": sp_status,
                      "updated_at": datetime.now(timezone.utc)}},
        )
        return {"status": "failed", "error": resp.get("message")}

    return {"status": "pending", "ashtecpay_status": sp_status,
            "message": "Confirmation en attente sur le téléphone du client…"}


api.include_router(admin_router)
api.include_router(admin_two_factor_router)
app.include_router(api)
from promoter_salary import router as promoter_salary_router  # noqa: E402
app.include_router(promoter_salary_router)

# Digital content (formations, ebooks, premium apps, trading) — registered separately
# with their own /api prefixes (public_router) and /api/admin prefix (admin_router).
from digital_content import (  # noqa: E402
    public_router as dc_public_router,
    admin_router as dc_admin_router,
)
app.include_router(dc_public_router)
app.include_router(dc_admin_router)

# Paid Missions module — isolated wallets, no impact on MLM commissions.
from missions import public as missions_public, admin as missions_admin  # noqa: E402
app.include_router(missions_public)
app.include_router(missions_admin)

# Lottery Jackpot module (isolated from MLM commissions)
from lottery import public as lottery_public, admin as lottery_admin  # noqa: E402
app.include_router(lottery_public)
app.include_router(lottery_admin)

# Challenge (100 invites) module — no auto-payout, admin-managed.
from challenges import public as challenges_public, admin as challenges_admin  # noqa: E402
app.include_router(challenges_public)
app.include_router(challenges_admin)

# Ads module — video advertisements campaign (users publish, admin approves).
from ads import public as ads_public, admin as ads_admin  # noqa: E402
app.include_router(ads_public)
app.include_router(ads_admin)

# Special Tasks — paid micro-tasks (admin approval before pending-user credit).
from special_tasks import public as st_public, admin as st_admin  # noqa: E402
app.include_router(st_public)
app.include_router(st_admin)

# Groupe d'accompagnement — per-leader group link shown to direct referrals.
from support_group import public as sg_public  # noqa: E402
app.include_router(sg_public)

# Marketplace — free listings, admin review, WhatsApp contact.
from marketplace import public as mk_public, admin as mk_admin  # noqa: E402
app.include_router(mk_public)
app.include_router(mk_admin)

# In-app notifications API — read / mark-read / unread-count.
from notifications_api import router as notifications_router  # noqa: E402
app.include_router(notifications_router)

# v27aj (2026-03-04) — minimalist app version management (publish-only, no APK).
from app_versions import (  # noqa: E402
    public_router as av_public,
    admin_router as av_admin,
    release_router as av_release,
)
app.include_router(av_public)
app.include_router(av_admin)
app.include_router(av_release)

# v27ap (2026-03-04) — Activity stats endpoints for the Dashboard.
# Registered right after app_versions so the module exists before any
# downstream router references it. See /app/backend/activity_stats.py.
try:
    from activity_stats import register as _register_activity_stats  # noqa: E402
    _register_activity_stats(app)
    log.info("activity_stats registered")
except Exception as _e:  # pragma: no cover
    log.warning("activity_stats register failed: %s", _e)

# Feature Flags — central on/off switches for every recent module.
from feature_flags import (  # noqa: E402
    public as ff_public,
    admin as ff_admin,
    ensure_default_flags,
)
app.include_router(ff_public)
# Enforce admin auth on the whole /api/admin/feature-flags subtree at
# include-time — mutating router.dependencies after decoration is a no-op.
app.include_router(ff_admin, dependencies=[Depends(require_admin)])

# IziChangePay — direct crypto integration (deposits + payouts).
from izichange import api as izi_api, webhook as izi_webhook  # noqa: E402
app.include_router(izi_api)
app.include_router(izi_webhook)

# AshtecPay AUTO-ACTIVATION — dedicated 2500 FCFA flow with 10-min countdown.
from ashtec_activation import (api as ashtec_api, webhook as ashtec_webhook,  # noqa: E402
                                admin as ashtec_admin)
app.include_router(ashtec_api)
app.include_router(ashtec_webhook)
app.include_router(ashtec_admin)

# Activation Videos — admin uploads guide videos shown on the payment page.
from activation_videos import public as av_public, admin as av_admin  # noqa: E402
app.include_router(av_public)
app.include_router(av_admin)
app.include_router(ashtec_webhook)
app.include_router(ashtec_admin)

# Biz-transPay (SoftPay) — TG-only PayIn/PayOut, admin-managed under the
# unified "Prestataires de paiement" tab. See /app/backend/biztranspay.py.
from biztranspay import api as btp_api, webhook as btp_webhook  # noqa: E402
app.include_router(btp_api)
app.include_router(btp_webhook)

# BizTransPay integration removed 2026-09-02 — crypto activation is now
# handled by IziChangePay (routes in izichange.py), mobile activation by
# Supported automatic gateways (dedicated payment modules).

# Live chat — user ↔ admin support (Phase 1: text + photos + polling + read receipts).
from chat import api as chat_api, admin_router as chat_admin  # noqa: E402
app.include_router(chat_api)
app.include_router(chat_admin)
from messenger import api as messenger_api  # noqa: E402
app.include_router(messenger_api)

# Support desk (Phase 3a) — dedicated agent workflow + admin authorization.
from support import public as support_public, admin_router as support_admin  # noqa: E402
app.include_router(support_public)
app.include_router(support_admin)

# Recharge / Top-up module
from recharge import public as recharge_public, admin as recharge_admin  # noqa: E402
app.include_router(recharge_public)
app.include_router(recharge_admin)

# One-shot upgrade reserve audit (admin-only, no UI).
from upgrade_audit import router as upgrade_audit_router  # noqa: E402
app.include_router(upgrade_audit_router)

# Integrity audit — detects fraudulent activations & orphan commissions (admin-only).
from integrity_audit import router as integrity_audit_router  # noqa: E402
app.include_router(integrity_audit_router)

# Jobs (Emploi) — admin publishes job offers, users browse them for free.
from jobs import (  # noqa: E402
    public_router as jobs_public,
    admin_router as jobs_admin,
)
app.include_router(jobs_public)
app.include_router(jobs_admin)

# Firebase Cloud Messaging — web push notifications (register token + admin send).
from push_notifications import router as push_router  # noqa: E402
app.include_router(push_router)

from identity import router as identity_router  # noqa: E402
app.include_router(identity_router)
from android_releases import router as android_releases_router  # noqa: E402
app.include_router(android_releases_router)

# MoneyFusion Mobile Money — hosted pay-in and automatic payout.
from moneyfusion import api as moneyfusion_api, webhooks as moneyfusion_webhooks, admin as moneyfusion_admin  # noqa: E402
app.include_router(moneyfusion_api)
app.include_router(moneyfusion_webhooks)
app.include_router(moneyfusion_admin)

# Shared checkout for ads, special tasks, and direct Jackpot tickets.
from payment_purchases import router as purchase_payment_router  # noqa: E402
app.include_router(purchase_payment_router)

# Telegram group publication moderation. The bot token is read from server
# environment; callbacks are verified using a token-derived webhook secret.
from telegram_moderation import admin as telegram_moderation_admin, webhook as telegram_moderation_webhook  # noqa: E402
app.include_router(telegram_moderation_admin)
app.include_router(telegram_moderation_webhook)

# Wallet pay-in/pay-out screens and provider-specific percentage fee schedules.
from wallet_finance import router as wallet_finance_router  # noqa: E402
app.include_router(wallet_finance_router)
