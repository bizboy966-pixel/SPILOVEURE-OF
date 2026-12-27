from fastapi import FastAPI
from fastapi.testclient import TestClient
from mongomock_motor import AsyncMongoMockClient

import admin_handoff
import auth
from account_login import login_account
from models import LoginIn

MAIN = {"host": "spiloveure.org", "origin": "https://spiloveure.org"}
CONSOLE = {"host": "adminbiz.spiloveure.org", "origin": "https://adminbiz.spiloveure.org"}


def make_app(monkeypatch):
    monkeypatch.setattr(auth, "JWT_SECRET", "test-admin-handoff-secret-32-bytes-long")
    app = FastAPI()
    app.state.db = AsyncMongoMockClient().handoff

    @app.post("/api/auth/login")
    async def login(data: LoginIn, request: __import__("fastapi").Request):
        return await login_account(data, request)

    app.add_api_route("/api/auth/admin-handoff", admin_handoff.finish_handoff, methods=["POST"])
    return app


def test_admin_starts_on_main_site_and_finishes_once_on_console(monkeypatch):
    app = make_app(monkeypatch)
    import asyncio
    asyncio.run(app.state.db.users.insert_one({
        "id": "a", "username": "chef", "email": "chef@test.tg", "phone": "90000000", "role": "admin",
        "status": "active", "password_hash": auth.hash_password("secret-pass"),
    }))
    client = TestClient(app, base_url="https://spiloveure.org")
    body = {"identifier": "chef", "password": "secret-pass"}

    wrong = client.post("/api/auth/login", json={**body, "password": "bad"}, headers=MAIN)
    assert wrong.status_code == 401 and "set-cookie" not in wrong.headers

    elsewhere = client.post("/api/auth/login", json=body, headers={"host": "example.org", "origin": "https://example.org"})
    assert elsewhere.status_code == 403

    started = client.post("/api/auth/login", json=body, headers=MAIN)
    assert started.json() == {"admin_redirect": "https://adminbiz.spiloveure.org/admin-entry"}
    cookie = started.headers["set-cookie"]
    for flag in ("HttpOnly", "Secure", "Max-Age=60", "Domain=spiloveure.org", "SameSite=strict"):
        assert flag in cookie
    code = cookie.split("spv_admin_handoff=")[1].split(";")[0]
    sent = {"cookie": f"spv_admin_handoff={code}"}

    # Only the console may exchange it, and only once.
    assert client.post("/api/auth/admin-handoff", headers={**MAIN, **sent}).status_code == 404
    done = client.post("/api/auth/admin-handoff", headers={**CONSOLE, **sent})
    assert done.status_code == 200 and done.json()["access_token"] and done.json()["user"]["role"] == "admin"
    assert "password_hash" not in done.json()["user"]
    assert client.post("/api/auth/admin-handoff", headers={**CONSOLE, **sent}).status_code == 401
