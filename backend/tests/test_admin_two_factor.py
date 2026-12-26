import asyncio
from pathlib import Path
import sys
import time
from types import SimpleNamespace

import pytest
from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request
from fastapi.testclient import TestClient
from fastapi.routing import APIRoute
from mongomock_motor import AsyncMongoMockClient

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import auth as auth_module
import admin_two_factor as mfa
from auth import require_admin


def test_totp_matches_rfc6238_sha1_vector():
    # RFC 6238 Appendix B, SHA-1, 8-digit vector truncated to six digits.
    secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"
    assert mfa._totp_at(secret, 59) == "287082"
    assert mfa.verify_totp(secret, "287082", timestamp=59)
    assert not mfa.verify_totp(secret, "287083", timestamp=59)


def test_totp_accepts_only_the_current_30_second_window_and_adjacent_window():
    secret = mfa.generate_totp_secret()
    code = mfa._totp_at(secret, 1_700_000_000)
    assert mfa.verify_totp(secret, code, timestamp=1_700_000_000)
    assert mfa.verify_totp(secret, code, timestamp=1_700_000_029)
    assert not mfa.verify_totp(secret, "１２３４５６", timestamp=1_700_000_000)


def test_totp_secret_is_encrypted_and_requires_a_strong_signing_secret(monkeypatch):
    monkeypatch.setattr(mfa, "JWT_SECRET", "unit-test-signing-secret-that-is-long-enough-123")
    secret = mfa.generate_totp_secret()
    encrypted = mfa.encrypt_totp_secret(secret)
    assert secret not in encrypted
    assert mfa.decrypt_totp_secret(encrypted) == secret
    monkeypatch.setattr(mfa, "JWT_SECRET", "dev-secret")
    with pytest.raises(RuntimeError):
        mfa.encrypt_totp_secret(secret)


def test_backup_codes_are_random_hashed_and_single_use_candidates(monkeypatch):
    monkeypatch.setattr(mfa, "JWT_SECRET", "unit-test-signing-secret-that-is-long-enough-123")
    codes, hashes = mfa.generate_backup_codes()
    assert len(codes) == len(hashes) == 10
    assert len(set(codes)) == 10
    assert codes[0] not in hashes
    assert mfa._backup_digest(codes[0]) == hashes[0]
    assert mfa._backup_digest("code invalide") == ""


def test_step_up_token_is_bound_to_admin_and_expires(monkeypatch):
    monkeypatch.setattr(mfa, "JWT_SECRET", "unit-test-signing-secret-that-is-long-enough-123")
    monkeypatch.setattr(mfa, "JWT_ALGORITHM", "HS256")
    user = {"id": "admin-1", "auth_version": 3}
    token = mfa.create_step_up_token(user["id"], user["auth_version"])
    assert mfa.validate_step_up_token(token, user)
    assert not mfa.validate_step_up_token(token, {**user, "auth_version": 4})
    monkeypatch.setattr(mfa, "STEP_UP_SECONDS", -1)
    expired = mfa.create_step_up_token(user["id"], user["auth_version"])
    assert not mfa.validate_step_up_token(expired, user)


class _MfaCollection:
    async def find_one(self, *_args, **_kwargs):
        return {"totp_enabled": True}


def _request():
    db = SimpleNamespace(admin_mfa=_MfaCollection())
    app = SimpleNamespace(state=SimpleNamespace(db=db))
    return SimpleNamespace(app=app)


def test_admin_api_requires_mfa_enrollment_and_a_matching_step_up_token(monkeypatch):
    monkeypatch.setattr(mfa, "JWT_SECRET", "unit-test-signing-secret-that-is-long-enough-123")
    monkeypatch.setattr(mfa, "JWT_ALGORITHM", "HS256")
    monkeypatch.setattr(auth_module, "JWT_SECRET", "unit-test-signing-secret-that-is-long-enough-123")
    monkeypatch.setattr(auth_module, "JWT_ALGORITHM", "HS256")
    user = {"id": "admin-1", "role": "admin", "auth_version": 4}
    token = mfa.create_step_up_token(user["id"], user["auth_version"])
    assert asyncio.run(require_admin(_request(), user, token)) == user

    with pytest.raises(HTTPException) as missing:
        asyncio.run(require_admin(_request(), user, None))
    assert missing.value.status_code == 403
    assert missing.value.detail == "ADMIN_2FA_REQUIRED"

    other = mfa.create_step_up_token("admin-2", user["auth_version"])
    with pytest.raises(HTTPException) as mismatch:
        asyncio.run(require_admin(_request(), user, other))
    assert mismatch.value.detail == "ADMIN_2FA_REQUIRED"


def test_non_admin_never_passes_admin_gate():
    user = {"id": "user-1", "role": "user"}
    with pytest.raises(HTTPException) as denied:
        asyncio.run(require_admin(_request(), user, "anything"))
    assert denied.value.status_code == 403
    assert denied.value.detail == "Accès réservé à l’administrateur."


def test_router_exposes_authenticated_admin_two_factor_endpoints():
    app = FastAPI()
    app.include_router(mfa.router, prefix="/api")
    paths = {route.path for route in app.routes}
    assert {
        "/api/auth/admin-2fa/status",
        "/api/auth/admin-2fa/setup",
        "/api/auth/admin-2fa/confirm",
        "/api/auth/admin-2fa/verify",
    }.issubset(paths)


def test_full_enrollment_step_up_and_single_use_backup_flow(monkeypatch):
    strong_secret = "unit-test-signing-secret-that-is-long-enough-123"
    monkeypatch.setattr(mfa, "JWT_SECRET", strong_secret)
    monkeypatch.setattr(mfa, "JWT_ALGORITHM", "HS256")
    monkeypatch.setattr(auth_module, "JWT_SECRET", strong_secret)
    monkeypatch.setattr(auth_module, "JWT_ALGORITHM", "HS256")

    async def flow():
        db = AsyncMongoMockClient().test_admin_mfa
        request = SimpleNamespace(
            app=SimpleNamespace(state=SimpleNamespace(db=db)),
            client=SimpleNamespace(host="127.0.0.1"),
        )
        user = {
            "id": "admin-flow",
            "username": "admin",
            "role": "admin",
            "auth_version": 2,
        }

        assert (await mfa.status(request, user))["enabled"] is False
        setup = await mfa.setup(request, user)
        record = await db.admin_mfa.find_one({"user_id": user["id"]})
        assert setup["secret"] not in record["pending_secret_enc"]

        code = mfa._totp_at(setup["secret"], int(mfa.time.time()))
        activated = await mfa.confirm(mfa.CodeIn(username="admin", code=code), request, user)
        record = await db.admin_mfa.find_one({"user_id": user["id"]})
        assert record["totp_enabled"] is True
        assert "pending_secret_enc" not in record
        assert setup["secret"] not in record["totp_secret_enc"]
        assert (await mfa.status(request, user))["enabled"] is True
        assert await require_admin(request, user, activated["step_up_token"]) == user

        backup = activated["backup_codes"][0]
        verified = await mfa.verify(mfa.CodeIn(username="admin", code=backup), request, user)
        assert await require_admin(request, user, verified["step_up_token"]) == user
        with pytest.raises(HTTPException) as reused:
            await mfa.verify(mfa.CodeIn(username="admin", code=backup), request, user)
        assert reused.value.status_code == 401

    asyncio.run(flow())


def test_sensitive_admin_operation_requires_fresh_single_use_totp_and_audit_chain(monkeypatch):
    strong_secret = "unit-test-signing-secret-that-is-long-enough-123"
    frozen_time = 1_700_000_000
    monkeypatch.setattr(mfa, "JWT_SECRET", strong_secret)
    monkeypatch.setattr(mfa, "JWT_ALGORITHM", "HS256")
    monkeypatch.setattr(auth_module, "JWT_SECRET", strong_secret)
    monkeypatch.setattr(auth_module, "JWT_ALGORITHM", "HS256")
    monkeypatch.setattr(mfa.time, "time", lambda: frozen_time)
    secret = mfa.generate_totp_secret()
    db = AsyncMongoMockClient(tz_aware=True).test_admin_operation_mfa
    user = {
        "id": "sensitive-admin", "username": "admin", "role": "admin",
        "status": "active", "auth_version": 2,
    }

    async def seed():
        await db.users.insert_one(dict(user))
        await db.admin_mfa.insert_one({
            "user_id": user["id"], "totp_enabled": True,
            "totp_secret_enc": mfa.encrypt_totp_secret(secret),
        })

    asyncio.run(seed())
    writes = []
    app = FastAPI()
    app.state.db = db
    routes = APIRouter(prefix="/api/admin/sensitive")

    @routes.post("/wallet-adjustment", dependencies=[Depends(mfa.require_admin_operation)])
    async def wallet_adjustment(request: Request, admin=Depends(require_admin)):
        writes.append(admin["id"])
        return {"ok": True}

    app.include_router(routes)
    client = TestClient(app)
    access = auth_module.create_access_token(user["id"], "admin", auth_version=2)
    step_up = mfa.create_step_up_token(user["id"], 2)
    base_headers = {
        "Authorization": f"Bearer {access}",
        "X-Admin-Step-Up": step_up,
    }

    missing = client.post("/api/admin/sensitive/wallet-adjustment", headers=base_headers)
    assert missing.status_code == 403
    assert missing.json()["detail"] == "ADMIN_OPERATION_TOTP_REQUIRED"
    assert writes == []

    invalid = client.post(
        "/api/admin/sensitive/wallet-adjustment",
        headers={**base_headers, "X-Admin-Operation-TOTP": "123456"},
    )
    assert invalid.status_code == 403
    assert "Code TOTP invalide" in invalid.json()["detail"]
    assert writes == []

    expired_code = mfa._totp_at(secret, frozen_time - 90)
    expired = client.post(
        "/api/admin/sensitive/wallet-adjustment",
        headers={**base_headers, "X-Admin-Operation-TOTP": expired_code},
    )
    assert expired.status_code == 403
    assert "expiré" in expired.json()["detail"]
    assert writes == []

    fresh_code = mfa._totp_at(secret, frozen_time)
    accepted = client.post(
        "/api/admin/sensitive/wallet-adjustment",
        headers={**base_headers, "X-Admin-Operation-TOTP": fresh_code},
    )
    assert accepted.status_code == 200
    assert writes == [user["id"]]

    replayed = client.post(
        "/api/admin/sensitive/wallet-adjustment",
        headers={**base_headers, "X-Admin-Operation-TOTP": fresh_code},
    )
    assert replayed.status_code == 403
    assert "déjà été utilisé" in replayed.json()["detail"]
    assert writes == [user["id"]]

    events = asyncio.run(db.admin_security_audit.find({}).sort("sequence", 1).to_list(None))
    assert [event["totp_result"] for event in events] == [
        "missing", "invalid", "expired", "valid", "replayed",
    ]
    assert all(event["admin_id"] == user["id"] for event in events)
    assert all("code" not in event and "otp" not in event for event in events)
    assert asyncio.run(mfa.verify_admin_security_audit(db))["valid"] is True

    asyncio.run(db.admin_security_audit.update_one(
        {"sequence": 1}, {"$set": {"target": "/tampered"}},
    ))
    assert asyncio.run(mfa.verify_admin_security_audit(db))["valid"] is False
    client.close()


def test_valid_totp_does_not_authorize_non_admin_sensitive_route(monkeypatch):
    strong_secret = "unit-test-signing-secret-that-is-long-enough-123"
    monkeypatch.setattr(mfa, "JWT_SECRET", strong_secret)
    monkeypatch.setattr(mfa, "JWT_ALGORITHM", "HS256")
    monkeypatch.setattr(auth_module, "JWT_SECRET", strong_secret)
    monkeypatch.setattr(auth_module, "JWT_ALGORITHM", "HS256")
    db = AsyncMongoMockClient(tz_aware=True).test_non_admin_sensitive_operation
    secret = mfa.generate_totp_secret()
    asyncio.run(db.users.insert_one({
        "id": "ordinary-user", "username": "member", "role": "user",
        "status": "active", "auth_version": 0,
    }))
    asyncio.run(db.admin_mfa.insert_one({
        "user_id": "ordinary-user", "totp_enabled": True,
        "totp_secret_enc": mfa.encrypt_totp_secret(secret),
    }))
    writes = []
    app = FastAPI()
    app.state.db = db
    routes = APIRouter(prefix="/api/admin/sensitive")

    @routes.post("/account-change", dependencies=[Depends(mfa.require_admin_operation)])
    async def account_change(admin=Depends(require_admin)):
        writes.append(True)
        return {"ok": True}

    app.include_router(routes)
    client = TestClient(app)
    token = auth_module.create_access_token("ordinary-user", "user")
    response = client.post(
        "/api/admin/sensitive/account-change",
        headers={
            "Authorization": f"Bearer {token}",
            "X-Admin-Step-Up": mfa.create_step_up_token("ordinary-user", 0),
            "X-Admin-Operation-TOTP": mfa._totp_at(secret, int(time.time())),
        },
    )
    assert response.status_code == 403
    assert response.json()["detail"] == "Accès réservé à l’administrateur."
    assert writes == []
    client.close()


def test_sensitive_financial_and_account_routes_have_operation_gate():
    import ads
    import challenges
    import lottery
    import missions
    import moneyfusion
    import recharge
    import server as server_module
    import special_tasks
    import wallet_finance

    protected_paths = set()
    routers = (
        server_module.admin_router, server_module.api, server_module.app.router,
        wallet_finance.router, moneyfusion.admin, recharge.admin, missions.admin,
        special_tasks.admin, lottery.admin, challenges.admin, ads.admin,
    )
    for router in routers:
        for route in getattr(router, "routes", []):
            if not isinstance(route, APIRoute):
                continue
            if any(dependency.call is mfa.require_admin_operation
                   for dependency in route.dependant.dependencies):
                protected_paths.add(route.path)

    expected_paths = {
        "/admin/users/{user_id}/wallet",
        "/admin/users/{user_id}/action",
        "/admin/activations/{activation_id}/validate",
        "/admin/withdrawals/{wd_id}/validate",
        "/admin/settings/manual-payment",
        "/api/admin/payment-gateways/secrets/reveal",
        "/api/admin/payment-gateways/moneyfusion/secrets/reveal",
        "/api/admin/payment-gateways/moneyfusion",
        "/api/admin/wallet-fees/{route_id}",
        "/api/admin/recharges/{rid}/validate",
        "/api/admin/mission-withdrawals/{wid}/action",
        "/api/admin/mission-payout",
        "/api/admin/special-tasks/{task_id}/approve",
        "/api/admin/lottery/draws/{draw_id}/announce",
        "/api/admin/challenges",
        "/api/admin/ads/pricing",
    }
    assert expected_paths <= protected_paths


def test_manual_recharge_credit_requires_totp_before_balance_changes(monkeypatch):
    import recharge

    strong_secret = "unit-test-signing-secret-that-is-long-enough-123"
    monkeypatch.setattr(mfa, "JWT_SECRET", strong_secret)
    monkeypatch.setattr(mfa, "JWT_ALGORITHM", "HS256")
    monkeypatch.setattr(auth_module, "JWT_SECRET", strong_secret)
    monkeypatch.setattr(auth_module, "JWT_ALGORITHM", "HS256")
    db = AsyncMongoMockClient(tz_aware=True).test_manual_recharge_gate
    admin_user = {
        "id": "recharge-admin", "username": "admin", "role": "admin",
        "status": "active", "auth_version": 0,
    }
    secret = mfa.generate_totp_secret()

    async def seed():
        await db.users.insert_one(dict(admin_user))
        await db.users.insert_one({
            "id": "recharge-user", "username": "member",
            "balance_recharge": 50,
        })
        await db.admin_mfa.insert_one({
            "user_id": admin_user["id"], "totp_enabled": True,
            "totp_secret_enc": mfa.encrypt_totp_secret(secret),
        })
        await db.recharges.insert_one({
            "id": "manual-recharge-1", "user_id": "recharge-user",
            "amount": 100, "status": "pending",
        })

    asyncio.run(seed())
    app = FastAPI()
    app.state.db = db
    app.include_router(recharge.admin)
    client = TestClient(app)
    access = auth_module.create_access_token(admin_user["id"], "admin", auth_version=0)
    base_headers = {
        "Authorization": f"Bearer {access}",
        "X-Admin-Step-Up": mfa.create_step_up_token(admin_user["id"], 0),
    }

    denied = client.post(
        "/api/admin/recharges/manual-recharge-1/validate", headers=base_headers,
    )
    assert denied.status_code == 403
    assert denied.json()["detail"] == "ADMIN_OPERATION_TOTP_REQUIRED"
    assert asyncio.run(db.users.find_one({"id": "recharge-user"}))["balance_recharge"] == 50

    accepted = client.post(
        "/api/admin/recharges/manual-recharge-1/validate",
        headers={
            **base_headers,
            "X-Admin-Operation-TOTP": mfa._totp_at(secret, int(time.time())),
        },
    )
    assert accepted.status_code == 200
    assert asyncio.run(db.users.find_one({"id": "recharge-user"}))["balance_recharge"] == 150
    assert asyncio.run(mfa.verify_admin_security_audit(db))["valid"] is True
    client.close()
