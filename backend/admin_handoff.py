"""Start an administrator sign-in on the main site and finish it on the console.

The main site never receives a session for an administrator. After the password
is verified, it gets a single-use code in an HttpOnly cookie, valid one minute,
which only the console can exchange. Nothing travels in an address, and the
console still asks for its second factor.
"""
from __future__ import annotations

import secrets
from datetime import timedelta

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse

from admin_console import ADMIN_CONSOLE_ORIGIN, is_admin_console_request, request_host
from auth import create_access_token
from identity_core import digest, now
from models import TokenOut

COOKIE = "spv_admin_handoff"
COOKIE_PATH = "/api/auth"
TTL_SECONDS = 60
_MAIN_HOSTS = {"spiloveure.org", "www.spiloveure.org"}


def _cookie_domain() -> str:
    return "spiloveure.org"


def from_main_site(request: Request) -> bool:
    origin = request.headers.get("origin", "").strip().lower()
    return request_host(request) in _MAIN_HOSTS and origin in {f"https://{h}" for h in _MAIN_HOSTS}


async def start_handoff(db, user: dict) -> JSONResponse:
    code = secrets.token_urlsafe(32)
    await db.admin_handoffs.insert_one({
        "_id": digest(code),
        "user_id": user["id"],
        "auth_version": user.get("auth_version", 0),
        "expires_at": now() + timedelta(seconds=TTL_SECONDS),
    })
    response = JSONResponse(
        {"admin_redirect": f"{ADMIN_CONSOLE_ORIGIN}/admin-entry"},
        headers={"Cache-Control": "no-store"},
    )
    response.set_cookie(
        COOKIE, code, max_age=TTL_SECONDS, path=COOKIE_PATH, domain=_cookie_domain(),
        secure=True, httponly=True, samesite="strict",
    )
    return response


async def finish_handoff(request: Request) -> JSONResponse:
    if not is_admin_console_request(request, require_origin=True):
        raise HTTPException(404, "Introuvable.")
    refused = HTTPException(401, "Connexion nécessaire.")
    code = request.cookies.get(COOKIE)
    if not code:
        raise refused
    db = request.app.state.db
    # Deleting while reading makes the code usable once, even under a race.
    row = await db.admin_handoffs.find_one_and_delete(
        {"_id": digest(code), "expires_at": {"$gt": now()}},
    )
    if not row:
        raise refused
    user = await db.users.find_one({"id": row["user_id"]}, {"_id": 0, "password_hash": 0})
    if (not user or user.get("role") != "admin" or user.get("status") == "banned"
            or user.get("auth_version", 0) != row.get("auth_version", 0)):
        raise refused
    token = create_access_token(user["id"], "admin", auth_version=user.get("auth_version", 0))
    user["session_scope"] = "main"
    body = TokenOut(access_token=token, user=user).model_dump(mode="json")
    response = JSONResponse(body, headers={"Cache-Control": "no-store"})
    response.delete_cookie(COOKIE, path=COOKIE_PATH, domain=_cookie_domain(), secure=True, httponly=True, samesite="strict")
    return response
