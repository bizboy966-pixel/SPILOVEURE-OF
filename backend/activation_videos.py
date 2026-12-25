"""Activation Videos module — admin uploads guide videos shown to new users
on the payment/activation page.

Storage strategy: write to the configured upload root (the persistent Docker
volume on Hostinger), then optionally mirror to Emergent Object Storage.
- Served via the existing `/api/uploads/{filename}` route on server.py.

Order: DB documents carry a `position: int` field. GET endpoints sort by
`position ASC, created_at ASC` — the first uploaded video is #1 and so on.
Delete does not compact positions (kept simple; future re-ordering endpoint
can renumber if needed).
"""
from __future__ import annotations
import asyncio
import errno
import logging
import os
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from pydantic import BaseModel, Field

from auth import get_current_user, require_admin  # type: ignore
from object_storage import is_enabled as _obj_enabled, put_upload_stream as _obj_put_stream
from upload_paths import STORAGE_FULL_MESSAGE, UPLOADS_DIR, write_upload_stream

log = logging.getLogger("activation_videos")

ALLOWED_VIDEO_EXT = {".mp4", ".mov", ".webm", ".m4v"}
public = APIRouter(prefix="/api", tags=["activation-videos"])
admin = APIRouter(
    prefix="/api/admin",
    tags=["activation-videos-admin"],
    dependencies=[Depends(require_admin)],
)


def _serialize(doc: dict) -> dict:
    """Strip Mongo _id and serialize timestamps for JSON output."""
    if not doc:
        return {}
    out = {k: v for k, v in doc.items() if k != "_id"}
    for k in ("created_at", "updated_at"):
        v = out.get(k)
        if isinstance(v, datetime):
            out[k] = v.isoformat()
    return out


# ─── PUBLIC ────────────────────────────────────────────────────────────
@public.get("/settings/activation-videos")
async def list_activation_videos_public(request: Request):
    """Listed on the payment page for users to watch BEFORE activating.
    Only returns videos with `active: True` (admin can hide without deleting).
    Ordered by `position` ascending, then upload date.
    """
    db = request.app.state.db
    cur = db.activation_videos.find(
        {"active": {"$ne": False}},
        {"_id": 0},
    ).sort([("position", 1), ("created_at", 1)])
    items = [_serialize(d) async for d in cur]
    return {"items": items}


# ─── ADMIN CRUD ────────────────────────────────────────────────────────
@admin.get("/activation-videos")
async def list_activation_videos_admin(request: Request):
    """Full admin list — includes inactive videos and internal metadata."""
    db = request.app.state.db
    cur = db.activation_videos.find({}).sort([("position", 1), ("created_at", 1)])
    items = [_serialize(d) async for d in cur]
    return {"items": items, "count": len(items)}


@admin.post("/activation-videos")
async def upload_activation_video(
    request: Request,
    title: str = Form(...),
    description: str = Form(""),
    file: UploadFile = File(...),
    admin_user=Depends(require_admin),
):
    """Upload a new activation video.

    Multipart form:
      - title       (required)
      - description (optional)
      - file        (mp4/mov/webm/m4v; size limited only by available storage)
    """
    title_clean = (title or "").strip()
    if not title_clean:
        raise HTTPException(400, "Le titre est obligatoire.")

    raw_name = file.filename or "video"
    ext = os.path.splitext(raw_name.lower())[1]
    if ext not in ALLOWED_VIDEO_EXT:
        raise HTTPException(
            415,
            f"Format non autorisé. Formats acceptés : {sorted(ALLOWED_VIDEO_EXT)}",
        )

    out_name = f"activation-video-{uuid.uuid4().hex}{ext}"
    content_type = file.content_type or "video/mp4"
    total = int(file.size or 0)
    await file.seek(0)
    if total <= 0:
        file.file.seek(0, os.SEEK_END)
        total = file.file.tell()
    await file.seek(0)
    if total <= 0:
        raise HTTPException(400, "Le fichier est vide.")

    # Persist on the configured Docker volume and optionally mirror remotely.
    local_storage_ok = False
    local_storage_error = None
    object_storage_error = None
    try:
        _, total = await asyncio.to_thread(
            write_upload_stream, out_name, file.file, UPLOADS_DIR, expected_size=total,
        )
        local_storage_ok = True
    except Exception as error:
        local_storage_error = error
        log.warning("configured activation-video storage write failed for %s: %s", out_name, error)
    object_storage_ok = False
    if _obj_enabled():
        try:
            await file.seek(0)
            await asyncio.to_thread(_obj_put_stream, out_name, file.file, content_type)
            object_storage_ok = True
        except Exception as e:
            object_storage_error = e
            log.warning("activation video object_storage put failed: %s", e)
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
            "La vidéo n’a pas pu être enregistrée dans un stockage durable. Réessayez plus tard.",
        )

    db = request.app.state.db
    # Auto-assign next position = current max + 1 (so first upload = 1).
    last = await db.activation_videos.find_one(
        {}, {"_id": 0, "position": 1},
        sort=[("position", -1)],
    )
    next_pos = int((last or {}).get("position") or 0) + 1

    doc = {
        "id": str(uuid.uuid4()),
        "title": title_clean,
        "description": (description or "").strip(),
        "filename": out_name,
        "url": f"/api/uploads/{out_name}",
        "content_type": content_type,
        "size_bytes": total,
        "position": next_pos,
        "active": True,
        "created_at": datetime.now(timezone.utc),
        "updated_at": datetime.now(timezone.utc),
        "created_by": admin_user.get("username"),
    }
    await db.activation_videos.insert_one(doc)
    return _serialize(doc)


class VideoUpdate(BaseModel):
    title: Optional[str] = Field(None, min_length=1, max_length=200)
    description: Optional[str] = Field(None, max_length=2000)
    active: Optional[bool] = None
    position: Optional[int] = Field(None, ge=1)


@admin.put("/activation-videos/{video_id}")
async def update_activation_video(
    video_id: str,
    data: VideoUpdate,
    request: Request,
):
    """Edit metadata — file cannot be changed here; upload a new video and
    delete the old one for a real replacement."""
    db = request.app.state.db
    updates: dict = {"updated_at": datetime.now(timezone.utc)}
    if data.title is not None:
        title_clean = data.title.strip()
        if not title_clean:
            raise HTTPException(400, "Le titre est obligatoire.")
        updates["title"] = title_clean
    if data.description is not None:
        updates["description"] = data.description.strip()
    if data.active is not None:
        updates["active"] = bool(data.active)
    if data.position is not None:
        updates["position"] = int(data.position)
    r = await db.activation_videos.update_one({"id": video_id}, {"$set": updates})
    if r.matched_count == 0:
        raise HTTPException(404, "Vidéo introuvable.")
    doc = await db.activation_videos.find_one({"id": video_id}, {"_id": 0})
    return _serialize(doc)


@admin.delete("/activation-videos/{video_id}")
async def delete_activation_video(video_id: str, request: Request):
    """Delete the DB row AND the file from disk + object storage."""
    db = request.app.state.db
    doc = await db.activation_videos.find_one({"id": video_id}, {"_id": 0})
    if not doc:
        raise HTTPException(404, "Vidéo introuvable.")
    filename = doc.get("filename")
    # Best-effort cleanup — never block delete if storage cleanup errors.
    if filename:
        local = UPLOADS_DIR / filename
        try:
            if local.is_file():
                local.unlink()
        except Exception as e:
            log.warning("activation video local unlink failed for %s: %s", filename, e)
        if _obj_enabled():
            try:
                # object_storage has no delete API in the current SDK — we
                # simply leave the object as tombstone. The DB row is what
                # controls visibility.
                pass
            except Exception:
                pass
    await db.activation_videos.delete_one({"id": video_id})
    return {"ok": True, "deleted_id": video_id}
