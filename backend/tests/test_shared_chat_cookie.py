from types import SimpleNamespace

from fastapi import Response

from identity_core import COOKIE, drop_chat_cookie, set_chat_cookie


def request(host):
    return SimpleNamespace(headers={"host": host}, url=SimpleNamespace(scheme="https", hostname=host))


def cookies(response):
    return response.headers.getlist("set-cookie")


def test_user_addresses_share_the_chat_cookie():
    for host in ("spiloveure.org", "chat.spiloveure.org", "retrait.spiloveure.org"):
        response = Response()
        set_chat_cookie(request(host), response, COOKIE, "secret", 60)
        host_only_removal, shared = cookies(response)
        assert "Max-Age=0" in host_only_removal and "Domain=" not in host_only_removal
        assert "Domain=spiloveure.org" in shared and "HttpOnly" in shared

        response = Response()
        drop_chat_cookie(request(host), response, COOKIE)
        assert len(cookies(response)) == 2


def test_admin_and_unknown_hosts_stay_host_only():
    for host in ("adminbiz.spiloveure.org", "spiloveure.org.attacker.test", "testserver"):
        response = Response()
        set_chat_cookie(request(host), response, COOKIE, "secret", 60)
        assert len(cookies(response)) == 1 and "Domain=" not in cookies(response)[0]
