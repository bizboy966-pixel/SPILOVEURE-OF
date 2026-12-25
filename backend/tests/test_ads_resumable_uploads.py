from __future__ import annotations

from pathlib import Path
import sys
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_DIR))

import ads
import upload_sessions
from auth import get_current_user


def _client(tmp_path, monkeypatch):
    monkeypatch.setattr(ads, "UPLOADS_DIR", tmp_path)
    app = FastAPI()
    app.include_router(ads.public)
    app.dependency_overrides[get_current_user] = lambda: {"id": "user-1"}
    return TestClient(app), app


def test_campaign_uploads_accept_more_than_100_mib_when_the_server_has_room(tmp_path, monkeypatch):
    client, _ = _client(tmp_path, monkeypatch)
    monkeypatch.setenv("MAX_CONTENT_UPLOAD_BYTES", "64")
    monkeypatch.setenv("UPLOADS_MIN_FREE_BYTES", "0")
    monkeypatch.setattr(
        upload_sessions.shutil,
        "disk_usage",
        lambda _root: SimpleNamespace(free=2 * 1024 * 1024 * 1024),
    )
    size = 101 * 1024 * 1024

    response = client.post(
        "/api/user/uploads/sessions",
        json={
            "filename": "campaign.mp4",
            "size": size,
            "last_modified": 10,
            "fingerprint": "ab" * 32,
            "kind": "video",
        },
    )

    assert response.status_code == 200, response.text
    assert response.json()["chunk_count"] == (size + upload_sessions.CHUNK_SIZE_BYTES - 1) // upload_sessions.CHUNK_SIZE_BYTES
    part = tmp_path / upload_sessions.SESSION_DIR_NAME / response.json()["id"] / "upload.part"
    assert part.stat().st_size == size


def test_campaign_chunks_resume_security_and_finalization(tmp_path, monkeypatch):
    client, app = _client(tmp_path, monkeypatch)
    monkeypatch.setenv("MAX_CONTENT_UPLOAD_BYTES", "4")
    monkeypatch.setenv("UPLOADS_MIN_FREE_BYTES", "0")
    monkeypatch.setattr(upload_sessions, "CHUNK_SIZE_BYTES", 4)
    monkeypatch.setattr(ads, "CHUNK_SIZE_BYTES", 4)
    payload = b"abcdefghij"
    body = {
        "filename": "cover.jpg",
        "size": len(payload),
        "last_modified": 12,
        "fingerprint": "cd" * 32,
        "kind": "image",
    }

    started = client.post("/api/user/uploads/sessions", json=body)
    assert started.status_code == 200, started.text
    session_id = started.json()["id"]
    assert started.json()["chunk_count"] == 3

    middle = client.put(
        f"/api/user/uploads/sessions/{session_id}/chunks/1",
        content=payload[4:8],
        headers={"content-type": "application/octet-stream"},
    )
    assert middle.status_code == 200, middle.text
    resumed = client.post("/api/user/uploads/sessions", json=body)
    assert resumed.status_code == 200
    assert resumed.json()["id"] == session_id
    assert resumed.json()["uploaded_chunks"] == [1]

    app.dependency_overrides[get_current_user] = lambda: {"id": "user-2"}
    denied = client.put(
        f"/api/user/uploads/sessions/{session_id}/chunks/0",
        content=payload[:4],
        headers={"content-type": "application/octet-stream"},
    )
    assert denied.status_code == 403

    app.dependency_overrides[get_current_user] = lambda: {"id": "user-1"}
    for index in (0, 2):
        start = index * 4
        chunk = payload[start:min(start + 4, len(payload))]
        response = client.put(
            f"/api/user/uploads/sessions/{session_id}/chunks/{index}",
            content=chunk,
            headers={"content-type": "application/octet-stream"},
        )
        assert response.status_code == 200, response.text

    complete = client.post(f"/api/user/uploads/sessions/{session_id}/complete")
    assert complete.status_code == 200, complete.text
    result = complete.json()
    assert result["size"] == len(payload)
    assert result["url"] == f"/api/uploads/{result['filename']}"
    assert (tmp_path / result["filename"]).read_bytes() == payload
    assert client.post(f"/api/user/uploads/sessions/{session_id}/complete").json() == result


def test_legacy_direct_upload_is_not_limited_by_a_fixed_file_size(tmp_path, monkeypatch):
    client, _ = _client(tmp_path, monkeypatch)
    response = client.post(
        "/api/user/uploads",
        files={"file": ("image.jpg", b"12345", "image/jpeg")},
    )

    assert response.status_code == 200, response.text
    assert response.json()["size"] == 5
    assert (tmp_path / response.json()["filename"]).read_bytes() == b"12345"
