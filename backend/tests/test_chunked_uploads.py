from __future__ import annotations

from pathlib import Path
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
import formation_video
import upload_sessions
from auth import get_current_user, require_admin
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
