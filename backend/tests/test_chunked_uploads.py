from __future__ import annotations

from pathlib import Path
import errno
import sys
from types import SimpleNamespace
from urllib.parse import urlsplit

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_DIR))

import auth
import digital_content
import marketplace
import formation_video
import upload_sessions
from auth import get_current_user, require_active_user, require_admin
from formation_video import serve_video_range


class MemoryCollection:
    def __init__(self):
        self.rows: list[dict] = []

    async def update_one(self, query, update, upsert=False):
        for row in self.rows:
            if all(row.get(key) == value for key, value in query.items()):
                return
        if upsert:
            self.rows.append(dict(update.get("$setOnInsert", {})))

    async def find_one(self, query, _projection=None):
        for row in self.rows:
            if all(row.get(key) == value for key, value in query.items()):
                return dict(row)
        return None


def test_upload_session_resumes_and_finalizes_private_video(tmp_path, monkeypatch):
    monkeypatch.setattr(upload_sessions, "CHUNK_SIZE_BYTES", 4)
    monkeypatch.delenv("MAX_CONTENT_UPLOAD_BYTES", raising=False)
    monkeypatch.setenv("UPLOADS_MIN_FREE_BYTES", "0")
    root = tmp_path / "uploads"
    content = b"0123456789"
    args = {
        "root": root,
        "admin_id": "admin-1",
        "filename": "course.mp4",
        "size": len(content),
        "last_modified": 1234,
        "kind": "video",
        "protected_video": True,
    }

    started = upload_sessions.begin_upload(**args)
    assert started["chunk_count"] == 3
    upload_sessions.write_upload_chunk(
        root=root, session_id=started["id"], admin_id="admin-1", index=1, data=content[4:8]
    )
    resumed = upload_sessions.begin_upload(**args)
    assert resumed["id"] == started["id"]
    assert resumed["uploaded_chunks"] == [1]

    for index in (2, 0, 0):
        start = index * 4
        upload_sessions.write_upload_chunk(
            root=root,
            session_id=started["id"],
            admin_id="admin-1",
            index=index,
            data=content[start : min(start + 4, len(content))],
        )
    completed = upload_sessions.complete_upload(
        root=root, session_id=started["id"], admin_id="admin-1"
    )
    stored = root / upload_sessions.PROTECTED_VIDEO_DIR_NAME / completed["stored_as"]
    assert stored.read_bytes() == content
    assert completed["protected_video"] is True
    assert completed["url"] == ""
    assert upload_sessions.begin_upload(**args)["completed"] is True
    assert upload_sessions.complete_upload(
        root=root, session_id=started["id"], admin_id="admin-1"
    ) == completed


def test_training_upload_accepts_over_two_gib_without_allocating_full_file(tmp_path, monkeypatch):
    monkeypatch.setattr(upload_sessions, "CHUNK_SIZE_BYTES", 4)
    monkeypatch.delenv("MAX_CONTENT_UPLOAD_BYTES", raising=False)
    monkeypatch.setenv("UPLOADS_MIN_FREE_BYTES", "0")
    monkeypatch.setattr(
        upload_sessions.shutil,
        "disk_usage",
        lambda _root: SimpleNamespace(free=4 * 1024 * 1024 * 1024),
    )
    root = tmp_path / "training-uploads"
    size = 2 * 1024 * 1024 * 1024 + 9
    args = {
        "root": root,
        "admin_id": "admin-1",
        "filename": "large-training.mp4",
        "size": size,
        "last_modified": 1234,
        "fingerprint": "ab" * 32,
        "kind": "video",
        "protected_video": True,
    }

    started = upload_sessions.begin_upload(**args)
    assert started["chunk_count"] == (size + 3) // 4
    part = root / upload_sessions.SESSION_DIR_NAME / started["id"] / "upload.part"
    assert part.stat().st_size == size
    upload_sessions.write_upload_chunk(
        root=root,
        session_id=started["id"],
        admin_id="admin-1",
        index=0,
        data=b"abcd",
    )

    resumed = upload_sessions.begin_upload(**args)
    assert resumed["id"] == started["id"]
    assert resumed["uploaded_chunks"] == [0]
    assert part.stat().st_blocks * 512 < 1024 * 1024


def test_training_upload_capacity_limit_and_disk_space_are_explicit(tmp_path, monkeypatch):
    monkeypatch.setenv("UPLOADS_MIN_FREE_BYTES", "0")
    monkeypatch.setattr(
        upload_sessions.shutil,
        "disk_usage",
        lambda _root: SimpleNamespace(free=16 * 1024),
    )
    args = {
        "root": tmp_path / "uploads",
        "admin_id": "admin-1",
        "filename": "training.mp4",
        "size": 2 * 1024,
        "kind": "video",
        "protected_video": True,
    }
    monkeypatch.delenv("MAX_CONTENT_UPLOAD_BYTES", raising=False)
    upload_sessions.begin_upload(**args)
    monkeypatch.setenv("MAX_CONTENT_UPLOAD_BYTES", "1024")
    with pytest.raises(upload_sessions.UploadCapacityError, match="limite configurée"):
        upload_sessions.begin_upload(**args)

    monkeypatch.delenv("MAX_CONTENT_UPLOAD_BYTES")
    monkeypatch.setattr(
        upload_sessions.shutil,
        "disk_usage",
        lambda _root: SimpleNamespace(free=1024),
    )
    args["filename"] = "another-training.mp4"
    with pytest.raises(upload_sessions.UploadCapacityError, match="espace libre"):
        upload_sessions.begin_upload(**args)


def test_upload_session_rejects_missing_chunks_and_wrong_owner(tmp_path, monkeypatch):
    monkeypatch.setattr(upload_sessions, "CHUNK_SIZE_BYTES", 4)
    monkeypatch.setenv("UPLOADS_MIN_FREE_BYTES", "0")
    session = upload_sessions.begin_upload(
        root=tmp_path,
        admin_id="admin-1",
        filename="cover.jpg",
        size=5,
        kind="image",
    )
    with pytest.raises(PermissionError):
        upload_sessions.write_upload_chunk(
            root=tmp_path, session_id=session["id"], admin_id="admin-2", index=0, data=b"1234"
        )
    with pytest.raises(ValueError, match="taille attendue"):
        upload_sessions.write_upload_chunk(
            root=tmp_path, session_id=session["id"], admin_id="admin-1", index=0, data=b"12"
        )
    with pytest.raises(ValueError, match="transfert n’est pas complet"):
        upload_sessions.complete_upload(
            root=tmp_path, session_id=session["id"], admin_id="admin-1"
        )


def test_chunked_upload_routes_ticket_and_range_stream(tmp_path, monkeypatch):
    monkeypatch.setattr(digital_content, "UPLOADS_DIR", tmp_path)
    monkeypatch.setenv("UPLOADS_MIN_FREE_BYTES", "0")
    monkeypatch.setattr(auth, "JWT_SECRET", "test-video-ticket-secret-32-bytes-long")
    monkeypatch.setattr(formation_video, "JWT_SECRET", "test-video-ticket-secret-32-bytes-long")
    db = SimpleNamespace(
        media_uploads=MemoryCollection(),
        formations=MemoryCollection(),
    )
    app = FastAPI()
    app.state.db = db
    app.include_router(digital_content.admin_router)
    app.include_router(digital_content.public_router)
    app.dependency_overrides[require_admin] = lambda: {"id": "admin-1", "username": "admin"}
    app.dependency_overrides[get_current_user] = lambda: {"id": "user-1"}
    client = TestClient(app)

    payload = b"0123456789"
    started = client.post(
        "/api/admin/uploads/sessions",
        json={
            "filename": "training.mp4",
            "size": len(payload),
            "last_modified": 12,
            "kind": "video",
            "protected_video": True,
        },
    )
    assert started.status_code == 200
    session_id = started.json()["id"]
    chunk = client.put(
        f"/api/admin/uploads/sessions/{session_id}/chunks/0",
        content=payload,
        headers={"content-type": "application/octet-stream"},
    )
    assert chunk.status_code == 200
    complete = client.post(f"/api/admin/uploads/sessions/{session_id}/complete")
    assert complete.status_code == 200
    assert complete.json()["url"] == ""
    assert complete.json()["asset_id"] == session_id

    db.formations.rows.append({
        "id": "formation-1",
        "enabled": True,
        "title": "Formation test",
        "video_asset_id": session_id,
        "video_url": "",
    })
    ticket = client.get("/api/formations/formation-1/video-ticket")
    assert ticket.status_code == 200
    stream_path = urlsplit(ticket.json()["url"]).path
    stream_query = urlsplit(ticket.json()["url"]).query
    response = client.get(
        f"{stream_path}?{stream_query}",
        headers={"Range": "bytes=2-5"},
    )
    assert response.status_code == 206
    assert response.content == payload[2:6]
    assert response.headers["content-range"] == f"bytes 2-5/{len(payload)}"
    assert response.headers["accept-ranges"] == "bytes"
    assert response.headers["cache-control"] == "private, no-store"


def test_training_chunk_disk_full_is_reported_as_capacity_error(tmp_path, monkeypatch):
    monkeypatch.setattr(digital_content, "UPLOADS_DIR", tmp_path)
    monkeypatch.setenv("UPLOADS_MIN_FREE_BYTES", "0")
    monkeypatch.setattr(upload_sessions, "CHUNK_SIZE_BYTES", 4)
    session = upload_sessions.begin_upload(
        root=tmp_path,
        admin_id="admin-1",
        filename="training.mp4",
        size=4,
        kind="video",
        protected_video=True,
    )
    monkeypatch.setattr(
        digital_content,
        "write_upload_chunk",
        lambda **_kwargs: (_ for _ in ()).throw(OSError(errno.ENOSPC, "disk full")),
    )
    app = FastAPI()
    app.include_router(digital_content.admin_router)
    app.dependency_overrides[require_admin] = lambda: {"id": "admin-1", "username": "admin"}
    response = TestClient(app).put(
        f"/api/admin/uploads/sessions/{session['id']}/chunks/0",
        content=b"data",
        headers={"content-type": "application/octet-stream"},
    )
    assert response.status_code == 507
    assert "espace disque" in response.json()["detail"]


def test_training_chunked_request_without_content_length_stays_within_chunk_limit(tmp_path, monkeypatch):
    monkeypatch.setattr(digital_content, "UPLOADS_DIR", tmp_path)
    monkeypatch.setattr(digital_content, "CHUNK_SIZE_BYTES", 4)
    monkeypatch.setattr(upload_sessions, "CHUNK_SIZE_BYTES", 4)
    monkeypatch.setenv("UPLOADS_MIN_FREE_BYTES", "0")
    session = upload_sessions.begin_upload(
        root=tmp_path,
        admin_id="admin-1",
        filename="training.mp4",
        size=4,
        kind="video",
        protected_video=True,
    )
    app = FastAPI()
    app.include_router(digital_content.admin_router)
    app.dependency_overrides[require_admin] = lambda: {"id": "admin-1", "username": "admin"}
    response = TestClient(app).put(
        f"/api/admin/uploads/sessions/{session['id']}/chunks/0",
        content=iter((b"1234", b"5")),
        headers={"content-type": "application/octet-stream"},
    )
    assert response.status_code == 413
    assert response.json()["detail"] == "Bloc trop volumineux."


def test_range_stream_rejects_invalid_range(tmp_path):
    video = tmp_path / "clip.mp4"
    video.write_bytes(b"video-data")
    app = FastAPI()

    @app.get("/stream")
    async def stream(request: Request):
        return serve_video_range(video, request, "video/mp4")

    response = TestClient(app).get("/stream", headers={"Range": "bytes=100-200"})
    assert response.status_code == 416
    assert response.headers["content-range"] == "bytes */10"


def marketplace_upload_client(tmp_path, monkeypatch):
    uploads_root = tmp_path / "marketplace-uploads"
    monkeypatch.setattr(marketplace, "UPLOADS_DIR", uploads_root)
    monkeypatch.setenv("UPLOADS_MIN_FREE_BYTES", "0")
    monkeypatch.delenv("MAX_CONTENT_UPLOAD_BYTES", raising=False)
    app = FastAPI()
    app.include_router(marketplace.public)
    app.dependency_overrides[require_active_user] = lambda: {"id": "seller-1"}
    return TestClient(app), uploads_root, app


def test_marketplace_video_allows_simulated_two_gib_and_rejects_over_limit(tmp_path, monkeypatch):
    client, uploads_root, _ = marketplace_upload_client(tmp_path, monkeypatch)
    monkeypatch.setattr(
        upload_sessions.shutil,
        "disk_usage",
        lambda _root: SimpleNamespace(free=4 * 1024 * 1024 * 1024),
    )
    two_gib = 2 * 1024 * 1024 * 1024
    started = client.post(
        "/api/marketplace/uploads/sessions",
        json={
            "filename": "large.mp4",
            "size": two_gib,
            "last_modified": 44,
            "mime_type": "video/mp4",
        },
    )
    assert started.status_code == 200, started.text
    assert started.json()["chunk_count"] == (two_gib + upload_sessions.CHUNK_SIZE_BYTES - 1) // upload_sessions.CHUNK_SIZE_BYTES
    assert (uploads_root / upload_sessions.SESSION_DIR_NAME / started.json()["id"] / "upload.part").stat().st_size == two_gib

    too_large = client.post(
        "/api/marketplace/uploads/sessions",
        json={"filename": "too-large.mp4", "size": two_gib + 1},
    )
    assert too_large.status_code == 413


def test_marketplace_video_resumes_checks_owner_and_finalizes_once(tmp_path, monkeypatch):
    client, uploads_root, app = marketplace_upload_client(tmp_path, monkeypatch)
    monkeypatch.setattr(upload_sessions, "CHUNK_SIZE_BYTES", 4)
    monkeypatch.setattr(
        upload_sessions.shutil,
        "disk_usage",
        lambda _root: SimpleNamespace(free=1024 * 1024 * 1024),
    )
    content = b"\x00\x00\x00\x18ftypisom"
    body = {
        "filename": "market.mp4",
        "size": len(content),
        "last_modified": 101,
        "fingerprint": "ab" * 32,
        "mime_type": "video/mp4",
    }
    started = client.post("/api/marketplace/uploads/sessions", json=body)
    assert started.status_code == 200, started.text
    session_id = started.json()["id"]

    first = client.put(
        f"/api/marketplace/uploads/sessions/{session_id}/chunks/0",
        content=content[:4],
        headers={"content-type": "application/octet-stream"},
    )
    assert first.status_code == 200
    resumed = client.post("/api/marketplace/uploads/sessions", json=body)
    assert resumed.status_code == 200
    assert resumed.json()["id"] == session_id
    assert resumed.json()["uploaded_chunks"] == [0]

    app.dependency_overrides[require_active_user] = lambda: {"id": "seller-2"}
    forbidden = client.put(
        f"/api/marketplace/uploads/sessions/{session_id}/chunks/1",
        content=content[4:8],
        headers={"content-type": "application/octet-stream"},
    )
    assert forbidden.status_code == 403
    app.dependency_overrides[require_active_user] = lambda: {"id": "seller-1"}

    for index in (1, 2):
        chunk = content[index * 4 : (index + 1) * 4]
        response = client.put(
            f"/api/marketplace/uploads/sessions/{session_id}/chunks/{index}",
            content=chunk,
            headers={"content-type": "application/octet-stream"},
        )
        assert response.status_code == 200, response.text
    complete = client.post(f"/api/marketplace/uploads/sessions/{session_id}/complete")
    assert complete.status_code == 200, complete.text
    result = complete.json()
    assert result["url"] == f"/api/uploads/{result['stored_as']}"
    assert (uploads_root / result["stored_as"]).read_bytes() == content
    assert client.post(f"/api/marketplace/uploads/sessions/{session_id}/complete").json() == result
    restarted_client, restarted_root, _ = marketplace_upload_client(tmp_path, monkeypatch)
    persisted = restarted_client.post("/api/marketplace/uploads/sessions", json=body)
    assert persisted.status_code == 200
    assert persisted.json()["completed"] is True
    assert persisted.json()["result"]["url"] == result["url"]
    assert (restarted_root / result["stored_as"]).read_bytes() == content


def test_marketplace_upload_rejects_wrong_mime_invalid_video_and_low_disk(tmp_path, monkeypatch):
    client, _, _ = marketplace_upload_client(tmp_path, monkeypatch)
    wrong_mime = client.post(
        "/api/marketplace/uploads/sessions",
        json={"filename": "clip.mp4", "size": 12, "mime_type": "image/jpeg"},
    )
    assert wrong_mime.status_code == 415
    wrong_extension = client.post(
        "/api/marketplace/uploads/sessions",
        json={"filename": "clip.txt", "size": 12, "mime_type": "video/mp4"},
    )
    assert wrong_extension.status_code == 415

    monkeypatch.setattr(upload_sessions, "CHUNK_SIZE_BYTES", 12)
    monkeypatch.setattr(
        upload_sessions.shutil,
        "disk_usage",
        lambda _root: SimpleNamespace(free=10),
    )
    no_space = client.post(
        "/api/marketplace/uploads/sessions",
        json={"filename": "clip.mp4", "size": 12, "mime_type": "video/mp4"},
    )
    assert no_space.status_code == 507

    monkeypatch.setattr(
        upload_sessions.shutil,
        "disk_usage",
        lambda _root: SimpleNamespace(free=1024 * 1024 * 1024),
    )
    invalid = client.post(
        "/api/marketplace/uploads/sessions",
        json={
            "filename": "broken.mp4",
            "size": 12,
            "last_modified": 9,
            "mime_type": "video/mp4",
        },
    )
    session_id = invalid.json()["id"]
    client.put(
        f"/api/marketplace/uploads/sessions/{session_id}/chunks/0",
        content=b"not a video!",
        headers={"content-type": "application/octet-stream"},
    )
    rejected = client.post(f"/api/marketplace/uploads/sessions/{session_id}/complete")
    assert rejected.status_code == 415
