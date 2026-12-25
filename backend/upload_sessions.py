"""Resumable, disk-backed upload sessions for large media files."""
from __future__ import annotations

import hashlib
import json
import math
import mimetypes
import os
import shutil
import threading
import time
import uuid
from pathlib import Path

CHUNK_SIZE_BYTES = 8 * 1024 * 1024
SESSION_TTL_SECONDS = 24 * 60 * 60
DEFAULT_MIN_FREE_BYTES = 128 * 1024 * 1024
SESSION_DIR_NAME = ".upload-sessions"
PROTECTED_VIDEO_DIR_NAME = ".protected-training"

IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".svg"}
VIDEO_EXTENSIONS = {".mp4", ".mov", ".webm", ".m4v"}

_locks_guard = threading.Lock()
_session_locks: dict[str, threading.Lock] = {}


class UploadCapacityError(Exception):
    """The requested file would consume the reserved free space."""


def _session_lock(session_id: str) -> threading.Lock:
    with _locks_guard:
        return _session_locks.setdefault(session_id, threading.Lock())


def _safe_filename(filename: str) -> str:
    value = str(filename or "upload").replace("\\", "/").rsplit("/", 1)[-1].strip()
    if not value or "\x00" in value or value in {".", ".."}:
        raise ValueError("Nom de fichier invalide.")
    return value


def _session_dir(root: Path, session_id: str) -> Path:
    try:
        normalized = uuid.UUID(hex=session_id).hex
    except (ValueError, AttributeError):
        raise FileNotFoundError("Session d’envoi introuvable.") from None
    return root / SESSION_DIR_NAME / normalized


def _read_meta(directory: Path) -> dict:
    try:
        meta = json.loads((directory / "session.json").read_text("utf-8"))
    except (OSError, ValueError):
        raise FileNotFoundError("Session d’envoi introuvable ou expirée.") from None
    if not isinstance(meta, dict) or meta.get("version") != 1:
        raise FileNotFoundError("Session d’envoi introuvable ou expirée.")
    return meta


def _save_meta(directory: Path, meta: dict) -> None:
    temporary = directory / ".session.tmp"
    with temporary.open("w", encoding="utf-8") as stream:
        json.dump(meta, stream, ensure_ascii=True, separators=(",", ":"))
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(temporary, directory / "session.json")


def _clean_expired_sessions(root: Path, now: float) -> None:
    sessions = root / SESSION_DIR_NAME
    if not sessions.is_dir():
        return
    for directory in sessions.iterdir():
        if not directory.is_dir():
            continue
        try:
            if now - directory.stat().st_mtime > SESSION_TTL_SECONDS:
                shutil.rmtree(directory, ignore_errors=True)
                with _locks_guard:
                    _session_locks.pop(directory.name, None)
        except OSError:
            continue


def _reserved_bytes(root: Path, now: float) -> int:
    sessions = root / SESSION_DIR_NAME
    if not sessions.is_dir():
        return 0
    reserved = 0
    for directory in sessions.iterdir():
        if not directory.is_dir():
            continue
        try:
            if now - directory.stat().st_mtime > SESSION_TTL_SECONDS:
                continue
            meta = _read_meta(directory)
            if not meta.get("completed"):
                reserved += max(0, int(meta.get("size") or 0))
        except (OSError, ValueError, TypeError):
            continue
    return reserved


def _response(meta: dict) -> dict:
    uploaded = sorted(int(index) for index in meta.get("chunks", {}).keys())
    return {
        "id": meta["id"],
        "chunk_size": CHUNK_SIZE_BYTES,
        "chunk_count": math.ceil(meta["size"] / CHUNK_SIZE_BYTES),
        "uploaded_chunks": uploaded,
        "completed": bool(meta.get("completed")),
        "result": meta.get("completed"),
    }


def begin_upload(
    *,
    root: Path,
    admin_id: str = "",
    owner_id: str | None = None,
    filename: str,
    size: int,
    last_modified: int = 0,
    fingerprint: str = "",
    kind: str,
    protected_video: bool = False,
    max_size_bytes: int | None = None,
    enforce_configured_max: bool = True,
) -> dict:
    root = Path(root)
    root.mkdir(parents=True, exist_ok=True)
    owner_id = str(owner_id or admin_id or "")
    if not owner_id or kind not in {"image", "video"}:
        raise ValueError("Paramètres d’envoi invalides.")
    filename = _safe_filename(filename)
    extension = Path(filename).suffix.lower()
    allowed = IMAGE_EXTENSIONS if kind == "image" else VIDEO_EXTENSIONS
    if extension not in allowed:
        raise ValueError("Format de fichier non autorisé.")
    if protected_video and kind != "video":
        raise ValueError("Seules les vidéos peuvent être protégées.")
    try:
        size = int(size)
        last_modified = max(0, int(last_modified))
    except (TypeError, ValueError):
        raise ValueError("Taille ou date du fichier invalide.") from None
    if size < 1:
        raise ValueError("Le fichier est vide.")

    max_bytes = (
        max(0, int(os.environ.get("MAX_CONTENT_UPLOAD_BYTES", "0") or 0))
        if enforce_configured_max else 0
    )
    if max_size_bytes is not None:
        max_bytes = min(max_bytes, max_size_bytes) if max_bytes else max_size_bytes
    if max_bytes and size > max_bytes:
        limit_mib = max_bytes / (1024 * 1024)
        limit_label = f"{limit_mib:g} Mo" if max_bytes >= 1024 * 1024 else f"{max_bytes} octets"
        raise UploadCapacityError(
            f"Le fichier dépasse la limite configurée de {limit_label}."
        )

    sessions_root = root / SESSION_DIR_NAME
    sessions_root.mkdir(mode=0o700, parents=True, exist_ok=True)
    now = time.time()
    _clean_expired_sessions(root, now)

    # Reuse the same owner's unfinished upload when the same local file is
    # selected again after a connection drop or page refresh.
    for directory in sessions_root.iterdir():
        if not directory.is_dir():
            continue
        try:
            meta = _read_meta(directory)
        except FileNotFoundError:
            continue
        if (
            meta.get("owner_id", meta.get("admin_id")) == owner_id
            and meta.get("filename") == filename
            and meta.get("size") == size
            and meta.get("last_modified") == last_modified
            and meta.get("fingerprint", "") == fingerprint
            and meta.get("kind") == kind
            and meta.get("protected_video") is bool(protected_video)
        ):
            return _response(meta)

    try:
        free_bytes = shutil.disk_usage(root).free
    except OSError as error:
        raise UploadCapacityError("L’espace de stockage du serveur est inaccessible.") from error
    reserve_bytes = max(
        0,
        int(os.environ.get("UPLOADS_MIN_FREE_BYTES", str(DEFAULT_MIN_FREE_BYTES)) or 0),
    )
    if size + _reserved_bytes(root, now) + reserve_bytes > free_bytes:
        raise UploadCapacityError(
            "L’espace libre du serveur ne permet pas de recevoir ce fichier sans risque."
        )

    session_id = uuid.uuid4().hex
    directory = sessions_root / session_id
    directory.mkdir(mode=0o700)
    part = directory / "upload.part"
    with part.open("wb") as stream:
        stream.truncate(size)
        stream.flush()
        os.fsync(stream.fileno())
    meta = {
        "version": 1,
        "id": session_id,
        "admin_id": admin_id,
        "owner_id": owner_id,
        "filename": filename,
        "extension": extension,
        "content_type": mimetypes.guess_type(filename)[0] or "application/octet-stream",
        "size": size,
        "last_modified": last_modified,
        "fingerprint": fingerprint,
        "kind": kind,
        "protected_video": bool(protected_video),
        "chunks": {},
        "created_at": now,
    }
    _save_meta(directory, meta)
    return _response(meta)


def verify_upload_owner(*, root: Path, session_id: str, owner_id: str) -> None:
    """Reject access to a session before the request body is read."""
    directory = _session_dir(Path(root), session_id)
    meta = _read_meta(directory)
    if meta.get("owner_id", meta.get("admin_id")) != str(owner_id or ""):
        raise PermissionError("Cette session d’envoi ne vous appartient pas.")


def write_upload_chunk(
    *,
    root: Path,
    session_id: str,
    admin_id: str = "",
    owner_id: str | None = None,
    index: int,
    data: bytes,
) -> dict:
    directory = _session_dir(Path(root), session_id)
    with _session_lock(session_id):
        meta = _read_meta(directory)
        if meta.get("owner_id", meta.get("admin_id")) != str(owner_id or admin_id or ""):
            raise PermissionError("Cette session d’envoi ne vous appartient pas.")
        if meta.get("completed"):
            return _response(meta)
        chunk_count = math.ceil(meta["size"] / CHUNK_SIZE_BYTES)
        if index < 0 or index >= chunk_count:
            raise ValueError("Index de bloc invalide.")
        offset = index * CHUNK_SIZE_BYTES
        expected_size = min(CHUNK_SIZE_BYTES, meta["size"] - offset)
        if len(data) != expected_size:
            raise ValueError("Le bloc reçu n’a pas la taille attendue.")
        digest = hashlib.sha256(data).hexdigest()
        key = str(index)
        if meta.get("chunks", {}).get(key) == digest:
            return _response(meta)

        part = directory / "upload.part"
        with part.open("r+b") as stream:
            stream.seek(offset)
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        meta.setdefault("chunks", {})[key] = digest
        _save_meta(directory, meta)
        os.utime(directory, None)
        return _response(meta)


def complete_upload(
    *,
    root: Path,
    session_id: str,
    admin_id: str = "",
    owner_id: str | None = None,
    require_video_signature: bool = False,
) -> dict:
    root = Path(root)
    directory = _session_dir(root, session_id)
    with _session_lock(session_id):
        meta = _read_meta(directory)
        if meta.get("owner_id", meta.get("admin_id")) != str(owner_id or admin_id or ""):
            raise PermissionError("Cette session d’envoi ne vous appartient pas.")
        if meta.get("completed"):
            return dict(meta["completed"])
        chunk_count = math.ceil(meta["size"] / CHUNK_SIZE_BYTES)
        uploaded = meta.get("chunks", {})
        if any(str(index) not in uploaded for index in range(chunk_count)):
            raise ValueError("Le transfert n’est pas complet; sélectionnez de nouveau le même fichier pour le reprendre.")
        part = directory / "upload.part"
        if not part.is_file() or part.stat().st_size != meta["size"]:
            raise ValueError("Le fichier reçu est incomplet.")
        if require_video_signature and meta.get("kind") == "video":
            with part.open("rb") as stream:
                signature = stream.read(12)
            is_mp4_family = len(signature) >= 8 and signature[4:8] == b"ftyp"
            is_webm = signature.startswith(b"\x1a\x45\xdf\xa3")
            if not (is_mp4_family or is_webm):
                raise ValueError("Le contenu reçu n’est pas une vidéo MP4, MOV, M4V ou WebM valide.")

        stored_name = f"media-{meta['id']}{meta['extension']}"
        if meta["protected_video"]:
            destination_dir = root / PROTECTED_VIDEO_DIR_NAME
            destination_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
        else:
            destination_dir = root
        destination = destination_dir / stored_name
        try:
            os.link(part, destination)
        except FileExistsError:
            # A previous request may have linked the file before its session
            # metadata was durably saved. Continue only for that same inode.
            if not os.path.samefile(part, destination):
                raise

        result = {
            "id": meta["id"],
            "filename": meta["filename"],
            "stored_as": stored_name,
            "size": meta["size"],
            "content_type": meta["content_type"],
            "protected_video": meta["protected_video"],
            "kind": meta["kind"],
            "url": "" if meta["protected_video"] else f"/api/uploads/{stored_name}",
        }
        meta["completed"] = result
        _save_meta(directory, meta)
        part.unlink(missing_ok=True)
        os.utime(directory, None)
        return result


def cancel_upload(root: Path, session_id: str, admin_id: str) -> None:
    directory = _session_dir(Path(root), session_id)
    with _session_lock(session_id):
        meta = _read_meta(directory)
        if meta.get("admin_id") != admin_id:
            raise PermissionError("Cette session d’envoi ne vous appartient pas.")
        if meta.get("completed"):
            raise ValueError("Le fichier est déjà enregistré.")
        shutil.rmtree(directory, ignore_errors=True)

