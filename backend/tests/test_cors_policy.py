import pytest
from fastapi import HTTPException
from starlette.requests import Request

from cors_policy import (
    DEFAULT_CORS_ORIGIN,
    cors_origins,
    is_user_app_origin,
    user_app_origins,
)
from identity_core import check_origin


def test_cors_origins_defaults_to_the_public_site(monkeypatch):
    monkeypatch.delenv("CORS_ORIGINS", raising=False)
    assert cors_origins() == [DEFAULT_CORS_ORIGIN]


def test_cors_origins_accepts_only_explicit_origins():
    assert cors_origins(
        "https://spiloveure.org, https://test.spiloveure.org, https://adminbiz.spiloveure.org"
    ) == [
        "https://spiloveure.org",
        "https://test.spiloveure.org",
        "https://adminbiz.spiloveure.org",
    ]
    assert cors_origins("https://spiloveure.org:443/") == ["https://spiloveure.org"]


def test_user_origins_include_chat_and_withdrawal_but_exclude_admin():
    configured = (
        "https://spiloveure.org,https://adminbiz.spiloveure.org,"
        "https://chat.spiloveure.org,https://retrait.spiloveure.org"
    )
    assert user_app_origins(configured) == [
        "https://spiloveure.org",
        "https://chat.spiloveure.org",
        "https://retrait.spiloveure.org",
    ]
    assert is_user_app_origin("https://chat.spiloveure.org", configured)
    assert is_user_app_origin("https://retrait.spiloveure.org", configured)
    assert not is_user_app_origin("https://adminbiz.spiloveure.org", configured)
    assert not is_user_app_origin("https://chat.spiloveure.org.attacker.test", configured)
    assert not is_user_app_origin("https://chat.spiloveure.org/path", configured)


def _origin_request(origin: str, host: str, fetch_site: str = "same-site") -> Request:
    headers = [
        (b"host", host.encode()),
        (b"origin", origin.encode()),
        (b"sec-fetch-site", fetch_site.encode()),
    ]
    return Request({
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "https",
        "path": "/api/identity/chat/open",
        "raw_path": b"/api/identity/chat/open",
        "query_string": b"",
        "headers": headers,
        "server": (host, 443),
        "client": ("127.0.0.1", 50000),
    })


def test_cookie_mutations_accept_user_subdomains_but_reject_admin_as_cross_origin(monkeypatch):
    monkeypatch.setenv(
        "CORS_ORIGINS",
        "https://spiloveure.org,https://adminbiz.spiloveure.org,"
        "https://chat.spiloveure.org,https://retrait.spiloveure.org",
    )
    check_origin(_origin_request("https://chat.spiloveure.org", "spiloveure.org"))
    check_origin(_origin_request("https://retrait.spiloveure.org", "spiloveure.org"))
    with pytest.raises(HTTPException) as exc:
        check_origin(_origin_request("https://adminbiz.spiloveure.org", "spiloveure.org"))
    assert exc.value.status_code == 403
    with pytest.raises(HTTPException):
        check_origin(_origin_request("https://chat.spiloveure.org", "spiloveure.org", "cross-site"))


@pytest.mark.parametrize(
    "value",
    [
        "*",
        "https://*.spiloveure.org",
        "https://spiloveure.org/api",
        "https://user:password@spiloveure.org",
        "javascript://spiloveure.org",
    ],
)
def test_cors_origins_rejects_wildcards_and_non_origins(value):
    with pytest.raises(ValueError):
        cors_origins(value)
