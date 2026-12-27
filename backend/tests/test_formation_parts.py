import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from mongomock_motor import AsyncMongoMockClient

import auth
import digital_content
import formation_video
from auth import get_current_user, require_admin


@pytest.fixture
def app(monkeypatch, tmp_path):
    for module in (auth, formation_video):
        monkeypatch.setattr(module, "JWT_SECRET", "test-video-ticket-secret-32-bytes-long")
    monkeypatch.setattr(digital_content, "UPLOADS_DIR", tmp_path)
    (tmp_path / "one.mp4").write_bytes(b"first-part")
    (tmp_path / "three.mp4").write_bytes(b"third-part")
    app = FastAPI()
    app.state.db = AsyncMongoMockClient().parts
    app.include_router(digital_content.public_router)
    app.include_router(digital_content.admin_router)
    for dependency in (get_current_user, require_admin):
        app.dependency_overrides[dependency] = lambda: {"id": "u1", "username": "admin"}
    return TestClient(app)


COURSE = {
    "title": "Cours", "image_url": "/api/uploads/cover.webp", "multi_part": True,
    "parts": [{"video_url": "/api/uploads/one.mp4"}, {}, {"video_url": "/api/uploads/three.mp4"}],
}


def test_members_see_available_parts_and_play_each_one(app):
    course_id = app.post("/api/admin/formations", json=COURSE).json()["id"]
    course = app.get("/api/formations").json()[0]
    assert [p["number"] for p in course["parts"]] == [1, 3]
    assert all(p["server_video"] and p["video_url"] == "" for p in course["parts"])

    for part, body in ((1, b"first-part"), (3, b"third-part")):
        ticket = app.get(f"/api/formations/{course_id}/video-ticket?part={part}").json()
        assert app.get(ticket["url"]).content == body
    for query in ("", "?part=2", "?part=4", "?part=0"):
        assert app.get(f"/api/formations/{course_id}/video-ticket{query}").status_code == 404


def test_old_clients_keep_the_parts_and_single_courses_are_unchanged(app):
    course_id = app.post("/api/admin/formations", json=COURSE).json()["id"]
    updated = app.put(f"/api/admin/formations/{course_id}", json={"title": "Nouveau"}).json()
    assert updated["multi_part"] is True and len(updated["parts"]) == 3

    single = app.post("/api/admin/formations", json={"title": "Simple", "video_url": "/api/uploads/one.mp4"}).json()
    ticket = app.get(f"/api/formations/{single['id']}/video-ticket").json()
    assert app.get(ticket["url"]).content == b"first-part"
    assert app.get(f"/api/formations/{single['id']}/video-ticket?part=1").status_code == 404
