"""Host checks for the dedicated administrator web console."""
from __future__ import annotations

from urllib.parse import urlsplit

from fastapi import Request

ADMIN_CONSOLE_HOSTNAME = "adminbiz.spiloveure.org"
ADMIN_CONSOLE_ORIGIN = f"https://{ADMIN_CONSOLE_HOSTNAME}"
# Shown to anyone trying an administrator account elsewhere: never name the
# console address here.
ADMIN_CONSOLE_ONLY_MESSAGE = "Connexion ici."
_LOCAL_TEST_HOSTS = {"testserver", "localhost", "127.0.0.1"}


def request_host(request: Request) -> str:
    try:
        return (urlsplit(f"//{request.headers.get('host', '')}").hostname or "").lower().rstrip(".")
    except ValueError:
        return ""


def is_admin_console_request(request: Request, *, require_origin: bool = False) -> bool:
    host = request_host(request)
    origin = request.headers.get("origin", "").strip().lower()

    if origin:
        return host == ADMIN_CONSOLE_HOSTNAME and origin == ADMIN_CONSOLE_ORIGIN

    if require_origin:
        # Browser logins must carry the exact admin-origin Origin header.
        # Local API test clients omit Origin and are handled explicitly.
        return host in _LOCAL_TEST_HOSTS
    return host == ADMIN_CONSOLE_HOSTNAME or host in _LOCAL_TEST_HOSTS
