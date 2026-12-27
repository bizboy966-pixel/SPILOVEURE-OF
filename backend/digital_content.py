"""Digital content modules: formations, e-books, premium apps, trading link.

All admin endpoints require admin role. Public endpoints filter to enabled
items only. Storage is URL-based (external CDN / Google Drive / etc.) — admins
can also upload files directly via POST /api/admin/uploads which returns a
relative URL like /api/uploads/<uuid>.<ext> served by FastAPI StaticFiles.
"""
from __future__ import annotations
import asyncio
import errno
import logging
import uuid
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal, Optional, List
from urllib.parse import quote, unquote, urlparse

from fastapi import APIRouter, Depends, HTTPException, Request, UploadFile, File
from pydantic import BaseModel, Field

from auth import get_current_user, require_admin
from apk_validation import InvalidApk, validate_apk, upload_content_type
from formation_video import (
    VIDEO_TICKET_TTL_SECONDS,
    create_video_ticket,
    read_video_ticket,
    serve_video_range,
)
from upload_paths import STORAGE_FULL_MESSAGE, UPLOADS_DIR, write_upload_stream
from upload_sessions import (
    CHUNK_SIZE_BYTES,
    PROTECTED_VIDEO_DIR_NAME,
    UploadCapacityError,
    begin_upload,
    complete_upload,
    verify_upload_owner,
    write_upload_chunk,
)

log = logging.getLogger("digital_content")


ALLOWED_IMAGE_EXT = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".svg"}
ALLOWED_VIDEO_EXT = {".mp4", ".mov", ".webm", ".m4v"}
ALLOWED_AUDIO_EXT = {".mp3", ".wav", ".m4a", ".ogg", ".aac"}
ALLOWED_DOC_EXT = {".pdf"}
ALLOWED_APP_EXT = {".apk"}
ALLOWED_UPLOAD_EXT = (
    ALLOWED_IMAGE_EXT | ALLOWED_VIDEO_EXT | ALLOWED_AUDIO_EXT
    | ALLOWED_DOC_EXT | ALLOWED_APP_EXT
)
public_router = APIRouter(prefix="/api", tags=["digital_content"])
admin_router = APIRouter(prefix="/api/admin", tags=["digital_content_admin"])


@admin_router.post("/uploads")
async def admin_upload_file(
    request: Request,
    file: UploadFile = File(...),
    admin=Depends(require_admin),
):
    """Receive a single file from the admin and persist it on disk.

    Returns `{"url": "/api/uploads/<uuid>.<ext>", "filename", "size", "content_type"}`.
    The frontend then stores this URL inside the relevant content field
    (image_url, video_url, pdf_url, audio_url, apk_url, …).
    """
    raw_name = file.filename or "upload"
    _, ext = os.path.splitext(raw_name.lower())
    if not ext or ext not in ALLOWED_UPLOAD_EXT:
        raise HTTPException(
            status_code=415,
            detail=(
                "Extension non autorisée. Formats acceptés : "
                + ", ".join(sorted(ALLOWED_UPLOAD_EXT))
            ),
        )

    out_name = f"{uuid.uuid4().hex}{ext}"
    is_apk = ext == ".apk"
    total = int(file.size or 0)
    await file.seek(0)
    if total <= 0:
        file.file.seek(0, os.SEEK_END)
        total = file.file.tell()
    await file.seek(0)
    if total <= 0:
        raise HTTPException(400, "Le fichier est vide.")
    if is_apk:
        try:
            validate_apk(file.file)
        except InvalidApk as e:
            raise HTTPException(status_code=415, detail=str(e)) from None
    content_type = upload_content_type(raw_name, file.content_type)

    # Stream to durable storage; real free space is the only size boundary.
    local_storage_ok = False
    local_storage_error = None
    object_storage_error = None
    try:
        await file.seek(0)
        _, total = await asyncio.to_thread(
            write_upload_stream, out_name, file.file, UPLOADS_DIR, expected_size=total,
        )
        local_storage_ok = True
    except Exception as e:
        local_storage_error = e
        log.warning("configured upload storage write failed for %s: %s", out_name, e)

    object_storage_ok = False
    try:
        import object_storage as _os_mod
        if _os_mod.is_enabled():
            await file.seek(0)
            await asyncio.to_thread(
                _os_mod.put_upload_stream, out_name, file.file, content_type,
            )
            object_storage_ok = True
    except Exception as e:
        object_storage_error = e
        log.warning(f"object storage upload failed for {out_name}: {e}")
    if not local_storage_ok and not object_storage_ok:
        response = getattr(object_storage_error, "response", None)
        local_full = isinstance(local_storage_error, OSError) and local_storage_error.errno in {
            errno.ENOSPC, getattr(errno, "EDQUOT", -1),
        }
        remote_full = response is not None and response.status_code in {413, 507}
        if local_full or remote_full:
            raise HTTPException(507, STORAGE_FULL_MESSAGE) from None
        raise HTTPException(
            503,
            "Le fichier n’a pas pu être enregistré dans un stockage durable. Réessayez plus tard.",
        )

    # Persist a thin row in MongoDB so admins can audit uploads
    db = request.app.state.db
    record = {
        "id": str(uuid.uuid4()),
        "filename": raw_name,
        "stored_as": out_name,
        "url": f"/api/uploads/{out_name}",
        "size": total,
        "content_type": content_type,
        "apk_validated": is_apk,
        "uploaded_by": admin.get("username"),
        "uploaded_at": datetime.now(timezone.utc),
    }
    try:
        await db.media_uploads.insert_one(dict(record))
    except Exception:
        pass

    return {
        "url": record["url"],
        "filename": raw_name,
        "size": total,
        "content_type": record["content_type"],
        "apk_validated": is_apk,
        "storage_ok": local_storage_ok or object_storage_ok,
        "local_storage_ok": local_storage_ok,
        "object_storage_ok": object_storage_ok,
    }


@admin_router.post("/uploads/sessions")
async def admin_begin_upload_session(
    data: ResumableUploadIn,
    admin=Depends(require_admin),
):
    admin_id = str(admin.get("id") or admin.get("_id") or admin.get("username") or "")
    try:
        return await asyncio.to_thread(
            begin_upload,
            root=UPLOADS_DIR,
            admin_id=admin_id,
            filename=data.filename,
            size=data.size,
            last_modified=data.last_modified,
            fingerprint=data.fingerprint,
            kind=data.kind,
            protected_video=data.protected_video,
        )
    except UploadCapacityError as error:
        raise HTTPException(507, str(error)) from None
    except ValueError as error:
        raise HTTPException(400, str(error)) from None
    except OSError as error:
        log.exception("could not create admin media upload session")
        if error.errno in {errno.ENOSPC, getattr(errno, "EDQUOT", -1)}:
            raise HTTPException(507, STORAGE_FULL_MESSAGE) from None
        raise HTTPException(503, "Impossible de préparer le stockage du fichier.") from None


@admin_router.put("/uploads/sessions/{session_id}/chunks/{index}")
async def admin_upload_session_chunk(
    session_id: str,
    index: int,
    request: Request,
    admin=Depends(require_admin),
):
    declared_size = request.headers.get("content-length")
    if declared_size:
        try:
            if int(declared_size) > CHUNK_SIZE_BYTES:
                raise HTTPException(413, "Bloc trop volumineux.")
        except ValueError:
            raise HTTPException(400, "Taille de bloc invalide.") from None
    admin_id = str(admin.get("id") or admin.get("_id") or admin.get("username") or "")
    try:
        await asyncio.to_thread(
            verify_upload_owner,
            root=UPLOADS_DIR,
            session_id=session_id,
            owner_id=admin_id,
        )
    except FileNotFoundError:
        raise HTTPException(404, "Session d’envoi introuvable ou expirée.") from None
    except PermissionError:
        raise HTTPException(403, "Cette session d’envoi ne vous appartient pas.") from None

    # Keep memory bounded even when the proxy/client omits Content-Length and
    # uses a streamed request body. Only one 8 MiB chunk may be buffered.
    chunk_data = bytearray()
    async for body_part in request.stream():
        if len(chunk_data) + len(body_part) > CHUNK_SIZE_BYTES:
            raise HTTPException(413, "Bloc trop volumineux.")
        chunk_data.extend(body_part)
    try:
        return await asyncio.to_thread(
            write_upload_chunk,
            root=UPLOADS_DIR,
            session_id=session_id,
            admin_id=admin_id,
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
        log.exception("could not write admin media upload chunk")
        if error.errno in {errno.ENOSPC, getattr(errno, "EDQUOT", -1)}:
            raise HTTPException(507, STORAGE_FULL_MESSAGE) from None
        raise HTTPException(503, "Échec de l’écriture du bloc sur le serveur.") from None


@admin_router.post("/uploads/sessions/{session_id}/complete")
async def admin_complete_upload_session(
    session_id: str,
    request: Request,
    admin=Depends(require_admin),
):
    admin_id = str(admin.get("id") or admin.get("_id") or admin.get("username") or "")
    try:
        result = await asyncio.to_thread(
            complete_upload,
            root=UPLOADS_DIR,
            session_id=session_id,
            admin_id=admin_id,
        )
    except FileNotFoundError:
        raise HTTPException(404, "Session d’envoi introuvable ou expirée.") from None
    except PermissionError:
        raise HTTPException(403, "Cette session d’envoi ne vous appartient pas.") from None
    except ValueError as error:
        raise HTTPException(400, str(error)) from None
    except OSError as error:
        log.exception("could not finalize admin media upload")
        if error.errno in {errno.ENOSPC, getattr(errno, "EDQUOT", -1)}:
            raise HTTPException(507, STORAGE_FULL_MESSAGE) from None
        raise HTTPException(503, "Le fichier n’a pas pu être finalisé sur le serveur.") from None

    record = {
        "id": result["id"],
        "filename": result["filename"],
        "stored_as": result["stored_as"],
        "url": result["url"],
        "size": result["size"],
        "content_type": result["content_type"],
        "protected_video": result["protected_video"],
        "storage_backend": "vps_volume",
        "uploaded_by": admin.get("username"),
        "uploaded_at": datetime.now(timezone.utc),
    }
    try:
        await request.app.state.db.media_uploads.update_one(
            {"id": result["id"]},
            {"$setOnInsert": record},
            upsert=True,
        )
    except Exception:
        log.exception("could not record completed admin media upload")
        raise HTTPException(
            503,
            "Le fichier est transféré, mais son enregistrement n’a pas été confirmé. Réessayez sans fermer la page.",
        ) from None
    return {
        "url": result["url"],
        "filename": result["filename"],
        "size": result["size"],
        "content_type": result["content_type"],
        "asset_id": result["id"] if result["protected_video"] else "",
        "server_video": result["protected_video"],
        "storage_ok": True,
    }


@admin_router.get("/uploads/diagnostic")
async def uploads_diagnostic(request: Request, _=Depends(require_admin)):
    """Scan all Digital Content collections and report which files are missing.

    For every entry that references an /api/uploads/<filename> URL, check
    whether the file is retrievable from object storage or local disk.
    Broken items must be re-uploaded by the admin.
    """
    db = request.app.state.db
    import object_storage as _obj
    from pathlib import Path
    from server import UPLOADS_DIR  # type: ignore

    def _file_ok(url: str) -> bool:
        if not url or not url.startswith("/api/uploads/"):
            return True  # external URL, not our concern
        filename = url.rsplit("/", 1)[-1]
        if _obj.is_enabled() and _obj.exists(filename):
            return True
        return (
            (Path(UPLOADS_DIR) / filename).is_file()
            or (Path(__file__).resolve().parent / "uploads" / filename).is_file()
        )

    broken = []
    fields_per_coll = {
        "digital_formations": ["image_url", "video_url", "pdf_url", "audio_url"],
        "digital_ebooks": ["image_url", "pdf_url"],
        "digital_premium_apps": ["image_url", "apk_url", "download_url"],
    }
    for coll, fields in fields_per_coll.items():
        async for d in db[coll].find({}, {"_id": 0}):
            missing = [f for f in fields if d.get(f) and not _file_ok(d.get(f))]
            if missing:
                broken.append({
                    "collection": coll,
                    "id": d.get("id"),
                    "name": d.get("name") or d.get("title"),
                    "missing_fields": missing,
                    "missing_urls": [d.get(f) for f in missing],
                    "enabled": d.get("enabled"),
                })
    return {
        "broken_count": len(broken),
        "broken": broken,
        "object_storage_enabled": _obj.is_enabled(),
    }


# ---------------------------------------------------------------------------
# Models
# ---------------------------------------------------------------------------
class FormationPartIn(BaseModel):
    video_url: Optional[str] = ""
    video_asset_id: Optional[str] = ""


class FormationIn(BaseModel):
    title: str
    description: Optional[str] = ""
    image_url: Optional[str] = ""
    video_url: Optional[str] = ""
    video_asset_id: Optional[str] = ""
    pdf_url: Optional[str] = ""
    audio_url: Optional[str] = ""
    category: Optional[str] = ""
    # Multi-part course: one cover, one video per part, in order.
    multi_part: bool = False
    parts: List[FormationPartIn] = Field(default_factory=list, max_length=100)
    enabled: bool = True
    order: int = 0


class EbookIn(BaseModel):
    title: str
    description: Optional[str] = ""
    image_url: Optional[str] = ""
    pdf_url: Optional[str] = ""
    enabled: bool = True
    order: int = 0


class PremiumAppIn(BaseModel):
    name: str
    description: Optional[str] = ""
    image_url: Optional[str] = ""
    apk_url: Optional[str] = ""
    download_url: Optional[str] = ""
    version: Optional[str] = ""
    enabled: bool = True
    order: int = 0


class TradingSettingsIn(BaseModel):
    telegram_url: Optional[str] = ""
    enabled: bool = True
    label: Optional[str] = "Trading"
    description: Optional[str] = ""


class AvatarIn(BaseModel):
    avatar_url: str


class ResumableUploadIn(BaseModel):
    filename: str
    size: int = Field(gt=0)
    last_modified: int = Field(default=0, ge=0)
    fingerprint: str = Field(default="", max_length=64, pattern="^[a-f0-9]*$")
    kind: Literal["image", "video"]
    protected_video: bool = False


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
def _serialize(doc: dict) -> dict:
    doc = dict(doc)
    doc.pop("_id", None)
    for k in ("created_at", "updated_at"):
        if isinstance(doc.get(k), datetime):
            doc[k] = doc[k].isoformat()
    return doc


async def _list(db, coll: str, only_enabled: bool) -> List[dict]:
    q = {"enabled": True} if only_enabled else {}
    docs = await db[coll].find(q, {"_id": 0}).sort([("order", 1), ("created_at", -1)]).to_list(500)
    return [_serialize(d) for d in docs]


def _managed_video_filename(url: str | None) -> str:
    if not url:
        return ""
    path = unquote(urlparse(url).path)
    prefix = "/api/uploads/"
    if not path.startswith(prefix):
        return ""
    filename = path[len(prefix):]
    if not filename or Path(filename).name != filename:
        return ""
    return filename


def _safe_training_filename(filename: str) -> bool:
    return (
        Path(filename).name == filename
        and len(filename) <= 80
        and Path(filename).suffix.lower() in ALLOWED_VIDEO_EXT
    )


def _video_source(formation: dict, part: int | None) -> dict:
    """The video fields to play: the course itself, or one numbered part."""
    if not formation.get("multi_part"):
        if part is not None:
            raise HTTPException(404, "Cette formation n’a pas de parties.")
        return formation
    parts = formation.get("parts") or []
    if part is None or not 1 <= part <= len(parts):
        raise HTTPException(404, "Partie de formation introuvable.")
    return parts[part - 1]


def _public_video(source: dict) -> dict:
    """What a member sees of a video: never the address of a server file."""
    server = bool(source.get("video_asset_id") or _managed_video_filename(source.get("video_url")))
    return {"server_video": server, "video_url": "" if server else (source.get("video_url") or "")}


async def _crud_create(db, coll: str, payload: dict, admin: dict) -> dict:
    doc = {
        "id": str(uuid.uuid4()),
        **payload,
        "created_at": datetime.now(timezone.utc),
        "updated_at": datetime.now(timezone.utc),
        "created_by": admin.get("username"),
    }
    await db[coll].insert_one(doc)
    return _serialize(doc)


async def _crud_update(db, coll: str, item_id: str, payload: dict) -> dict:
    payload["updated_at"] = datetime.now(timezone.utc)
    res = await db[coll].update_one({"id": item_id}, {"$set": payload})
    if res.matched_count == 0:
        raise HTTPException(404, "Élément introuvable")
    doc = await db[coll].find_one({"id": item_id}, {"_id": 0})
    return _serialize(doc) if doc else {}


async def _crud_delete(db, coll: str, item_id: str) -> dict:
    res = await db[coll].delete_one({"id": item_id})
    if res.deleted_count == 0:
        raise HTTPException(404, "Élément introuvable")
    return {"ok": True, "deleted_id": item_id}


# ---------------------------------------------------------------------------
# PUBLIC user endpoints — return only enabled items
# ---------------------------------------------------------------------------
@public_router.get("/formations")
async def list_formations(request: Request, user=Depends(get_current_user)):  # noqa: ARG001 — auth-gated
    rows = await _list(request.app.state.db, "formations", only_enabled=True)
    for row in rows:
        parts = row.pop("parts", None) or []
        if row.get("multi_part"):
            # Only parts that already have a video are listed; numbers are kept.
            available = [{"number": number, **_public_video(part)}
                         for number, part in enumerate(parts, start=1)]
            row["parts"] = [p for p in available if p["server_video"] or p["video_url"]]
            row.update(server_video=False, video_url="")
        else:
            row.update(_public_video(row))
        row.pop("video_asset_id", None)
    return rows


@public_router.get("/formations/{item_id}/video-ticket")
async def get_formation_video_ticket(
    item_id: str,
    request: Request,
    user=Depends(get_current_user),
    part: Optional[int] = None,
):
    db = request.app.state.db
    formation = await db.formations.find_one(
        {"id": item_id, "enabled": True},
        {"_id": 0},
    )
    if not formation:
        raise HTTPException(404, "Formation introuvable ou indisponible.")

    source = _video_source(formation, part)
    asset_id = str(source.get("video_asset_id") or "")
    filename = ""
    if asset_id:
        media = await db.media_uploads.find_one(
            {"id": asset_id, "protected_video": True, "storage_backend": "vps_volume"},
            {"_id": 0},
        )
        if not media or not _safe_training_filename(str(media.get("stored_as") or "")):
            raise HTTPException(404, "Vidéo de formation introuvable.")
    else:
        filename = _managed_video_filename(source.get("video_url"))
        if not filename or not _safe_training_filename(filename):
            raise HTTPException(404, "Cette formation ne contient pas de vidéo importée sur le serveur.")

    token = create_video_ticket(
        formation_id=item_id,
        user_id=str(user.get("id") or ""),
        asset_id=asset_id,
        filename=filename,
        part=part,
    )
    return {
        "url": (
            f"/api/formations/{quote(item_id, safe='')}/video-stream"
            f"?token={quote(token, safe='')}"
        ),
        "expires_in": VIDEO_TICKET_TTL_SECONDS,
    }


@public_router.get("/formations/{item_id}/video-stream")
async def stream_formation_video(
    item_id: str,
    request: Request,
    token: str,
):
    claims = read_video_ticket(token, item_id)
    db = request.app.state.db
    formation = await db.formations.find_one(
        {"id": item_id, "enabled": True},
        {"_id": 0},
    )
    if not formation:
        raise HTTPException(404, "Formation introuvable ou indisponible.")

    source = _video_source(formation, claims.get("part"))
    asset_id = str(claims.get("asset_id") or "")
    if asset_id:
        if str(source.get("video_asset_id") or "") != asset_id:
            raise HTTPException(403, "La vidéo de cette formation a changé.")
        media = await db.media_uploads.find_one(
            {"id": asset_id, "protected_video": True, "storage_backend": "vps_volume"},
            {"_id": 0},
        )
        if not media:
            raise HTTPException(404, "Vidéo de formation introuvable.")
        filename = str(media.get("stored_as") or "")
        if not _safe_training_filename(filename):
            raise HTTPException(404, "Vidéo de formation introuvable.")
        video_path = Path(UPLOADS_DIR) / PROTECTED_VIDEO_DIR_NAME / filename
        content_type = media.get("content_type")
    else:
        filename = str(claims.get("filename") or "")
        if (
            not _safe_training_filename(filename)
            or _managed_video_filename(source.get("video_url")) != filename
        ):
            raise HTTPException(403, "La vidéo de cette formation a changé.")
        candidates = (
            Path(UPLOADS_DIR) / filename,
            Path(__file__).resolve().parent / "uploads" / filename,
        )
        video_path = next((candidate for candidate in candidates if candidate.is_file()), candidates[0])
        content_type = None

    return serve_video_range(video_path, request, content_type)


@public_router.get("/ebooks")
async def list_ebooks(request: Request, user=Depends(get_current_user)):  # noqa: ARG001
    return await _list(request.app.state.db, "ebooks", only_enabled=True)


@public_router.get("/premium-apps")
async def list_premium_apps(request: Request, user=Depends(get_current_user)):  # noqa: ARG001
    return await _list(request.app.state.db, "premium_apps", only_enabled=True)


@public_router.get("/settings/trading")
async def get_trading_settings(request: Request, user=Depends(get_current_user)):  # noqa: ARG001
    db = request.app.state.db
    doc = await db.app_settings.find_one({"_id": "trading"}, {"_id": 0}) or {}
    return {
        "enabled": bool(doc.get("enabled", False)),
        "telegram_url": doc.get("telegram_url") or "",
        "label": doc.get("label") or "Trading",
        "description": doc.get("description") or "",
    }


# ---------------------------------------------------------------------------
# Avatar update (user self-service)
# ---------------------------------------------------------------------------
@public_router.put("/users/me/avatar")
async def update_my_avatar(
    payload: AvatarIn, request: Request, user=Depends(get_current_user),
):
    db = request.app.state.db
    url = (payload.avatar_url or "").strip()
    await db.users.update_one(
        {"id": user["id"]},
        {"$set": {"avatar_url": url, "updated_at": datetime.now(timezone.utc)}},
    )
    return {"ok": True, "avatar_url": url}


# ---------------------------------------------------------------------------
# ADMIN endpoints
# ---------------------------------------------------------------------------
# Formations
@admin_router.get("/formations")
async def admin_list_formations(request: Request, admin=Depends(require_admin)):  # noqa: ARG001
    return await _list(request.app.state.db, "formations", only_enabled=False)


@admin_router.post("/formations")
async def admin_create_formation(
    data: FormationIn, request: Request, admin=Depends(require_admin),
):
    return await _crud_create(request.app.state.db, "formations", data.model_dump(), admin)


@admin_router.put("/formations/{item_id}")
async def admin_update_formation(
    item_id: str, data: FormationIn, request: Request, admin=Depends(require_admin),  # noqa: ARG001
):
    payload = data.model_dump()
    # A client unaware of parts must not erase them.
    for field in ("multi_part", "parts"):
        if field not in data.model_fields_set:
            payload.pop(field)
    return await _crud_update(request.app.state.db, "formations", item_id, payload)


@admin_router.delete("/formations/{item_id}")
async def admin_delete_formation(
    item_id: str, request: Request, admin=Depends(require_admin),  # noqa: ARG001
):
    return await _crud_delete(request.app.state.db, "formations", item_id)


# E-books
@admin_router.get("/ebooks")
async def admin_list_ebooks(request: Request, admin=Depends(require_admin)):  # noqa: ARG001
    return await _list(request.app.state.db, "ebooks", only_enabled=False)


@admin_router.post("/ebooks")
async def admin_create_ebook(
    data: EbookIn, request: Request, admin=Depends(require_admin),
):
    return await _crud_create(request.app.state.db, "ebooks", data.model_dump(), admin)


@admin_router.put("/ebooks/{item_id}")
async def admin_update_ebook(
    item_id: str, data: EbookIn, request: Request, admin=Depends(require_admin),  # noqa: ARG001
):
    return await _crud_update(request.app.state.db, "ebooks", item_id, data.model_dump())


@admin_router.delete("/ebooks/{item_id}")
async def admin_delete_ebook(
    item_id: str, request: Request, admin=Depends(require_admin),  # noqa: ARG001
):
    return await _crud_delete(request.app.state.db, "ebooks", item_id)


# Premium apps
@admin_router.get("/premium-apps")
async def admin_list_premium_apps(request: Request, admin=Depends(require_admin)):  # noqa: ARG001
    return await _list(request.app.state.db, "premium_apps", only_enabled=False)


@admin_router.post("/premium-apps")
async def admin_create_premium_app(
    data: PremiumAppIn, request: Request, admin=Depends(require_admin),
):
    return await _crud_create(request.app.state.db, "premium_apps", data.model_dump(), admin)


@admin_router.put("/premium-apps/{item_id}")
async def admin_update_premium_app(
    item_id: str, data: PremiumAppIn, request: Request, admin=Depends(require_admin),  # noqa: ARG001
):
    return await _crud_update(request.app.state.db, "premium_apps", item_id, data.model_dump())


@admin_router.delete("/premium-apps/{item_id}")
async def admin_delete_premium_app(
    item_id: str, request: Request, admin=Depends(require_admin),  # noqa: ARG001
):
    return await _crud_delete(request.app.state.db, "premium_apps", item_id)


# Trading settings (single document)
@admin_router.get("/settings/trading")
async def admin_get_trading(request: Request, admin=Depends(require_admin)):  # noqa: ARG001
    db = request.app.state.db
    doc = await db.app_settings.find_one({"_id": "trading"}, {"_id": 0}) or {}
    return {
        "enabled": bool(doc.get("enabled", False)),
        "telegram_url": doc.get("telegram_url") or "",
        "label": doc.get("label") or "Trading",
        "description": doc.get("description") or "",
        "updated_at": doc.get("updated_at"),
        "updated_by": doc.get("updated_by"),
    }


@admin_router.put("/settings/trading")
async def admin_update_trading(
    data: TradingSettingsIn, request: Request, admin=Depends(require_admin),
):
    db = request.app.state.db
    payload = {
        "enabled": bool(data.enabled),
        "telegram_url": (data.telegram_url or "").strip(),
        "label": (data.label or "Trading").strip(),
        "description": (data.description or "").strip(),
        "updated_at": datetime.now(timezone.utc),
        "updated_by": admin.get("username"),
    }
    await db.app_settings.update_one(
        {"_id": "trading"}, {"$set": payload}, upsert=True,
    )
    return {"ok": True, "settings": payload}
