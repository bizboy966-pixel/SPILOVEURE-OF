"""Strict CORS origin parsing for the public API."""
from __future__ import annotations

import os
from urllib.parse import urlsplit

DEFAULT_CORS_ORIGIN = "https://spiloveure.org"
ADMIN_CONSOLE_ORIGIN_HOST = "adminbiz.spiloveure.org"


def cors_origins(raw: str | None = None) -> list[str]:
    """Return exact HTTP(S) origins; never enable wildcard credentialed CORS."""
    value = os.environ.get("CORS_ORIGINS", DEFAULT_CORS_ORIGIN) if raw is None else raw
    if not value.strip():
        value = DEFAULT_CORS_ORIGIN

    origins: list[str] = []
    for entry in value.split(","):
        entry = entry.strip()
        if not entry:
            continue
        try:
            parsed = urlsplit(entry)
            port = parsed.port  # Force validation of malformed ports.
        except ValueError as exc:
            raise ValueError(f"Invalid CORS origin: {entry!r}") from exc
        if (
            parsed.scheme.lower() not in ("http", "https")
            or not parsed.netloc
            or parsed.username
            or parsed.password
            or parsed.path not in ("", "/")
            or parsed.query
            or parsed.fragment
            or "*" in parsed.netloc
        ):
            raise ValueError(f"CORS_ORIGINS must contain exact HTTP(S) origins, not {entry!r}")
        host = parsed.hostname.lower() if parsed.hostname else ""
        if ":" in host:
            host = f"[{host}]"
        default_port = (parsed.scheme.lower() == "https" and port == 443) or (
            parsed.scheme.lower() == "http" and port == 80
        )
        normalized_netloc = f"{host}:{port}" if port and not default_port else host
        origins.append(f"{parsed.scheme.lower()}://{normalized_netloc}")

    if not origins:
        return [DEFAULT_CORS_ORIGIN]
    return list(dict.fromkeys(origins))


def user_app_origins(raw: str | None = None) -> list[str]:
    """Return configured user-facing origins, excluding the isolated admin host."""
    return [
        origin for origin in cors_origins(raw)
        if (urlsplit(origin).hostname or "").lower() != ADMIN_CONSOLE_ORIGIN_HOST
    ]


def is_user_app_origin(origin: str, raw: str | None = None) -> bool:
    """Validate one exact origin for same-site user cookie and Chat requests."""
    if not isinstance(origin, str) or not origin.strip() or "," in origin:
        return False
    try:
        normalized = cors_origins(origin)
    except ValueError:
        return False
    return len(normalized) == 1 and normalized[0] in user_app_origins(raw)
