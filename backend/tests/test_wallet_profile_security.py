from __future__ import annotations

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from mongomock_motor import AsyncMongoMockClient

import server
import wallet_finance
from models import WalletIn


def _request(db):
    return type(
        "Request",
        (),
        {"app": type("App", (), {"state": type("State", (), {"db": db})()})()},
    )()


@pytest.mark.asyncio
async def test_user_can_initialize_wallet_once_but_cannot_edit_it():
    db = AsyncMongoMockClient().wallet_profile_user_lock
    request = _request(db)
    user = {"id": "user-1", "role": "user"}
    first = WalletIn(
        country="TG", method="mobile", full_name="User One",
        operator="tmoney", phone="+22890000111",
    )
    await server.save_wallet(first, request, user)

    saved = await db.wallets.find_one({"user_id": user["id"]}, {"_id": 0})
    assert saved["method"] == "mobile"
    assert saved["profiles"]["mobile"]["phone"] == "+22890000111"

    changed = WalletIn(
        country="TG", method="crypto", full_name="Changed",
        wallet_address="0x" + "a" * 40,
    )
    with pytest.raises(HTTPException) as error:
        await server.save_wallet(changed, request, user)
    assert error.value.status_code == 403
    unchanged = await db.wallets.find_one({"user_id": user["id"]}, {"_id": 0})
    assert unchanged["method"] == "mobile"
    assert unchanged["phone"] == "+22890000111"


@pytest.mark.asyncio
async def test_admin_wallet_edit_validates_mode_and_keeps_withdrawal_snapshots(monkeypatch):
    db = AsyncMongoMockClient().wallet_profile_admin
    request = _request(db)
    await db.users.insert_one({"id": "user-1"})
    await db.wallets.insert_one({
        "user_id": "user-1", "country": "TG", "method": "mobile",
        "full_name": "Old Name", "operator": "tmoney", "phone": "+22890000111",
        "profiles": {"mobile": {"country": "TG", "method": "mobile"}},
    })
    snapshots = [{
        "id": "withdrawal-old", "user_id": "user-1", "method": "mobile",
        "country": "TG", "operator": "tmoney", "phone": "+22890000111",
        "full_name": "Old Name", "status": "pending",
    }, {
        "id": "withdrawal-past", "user_id": "user-1", "method": "mobile",
        "country": "TG", "operator": "tmoney", "phone": "+22890000111",
        "full_name": "Old Name", "status": "completed",
    }]
    await db.withdrawals.insert_many([snapshot.copy() for snapshot in snapshots])

    async def catalog(_request, _admin):
        return {
            "countries": [{
                "code": "TG", "name": "Togo",
                "operators": [{"code": "tmoney", "name": "T-Money"}],
            }],
        }

    monkeypatch.setattr(wallet_finance, "wallet_profile_catalog", catalog)
    admin = {"id": "admin-1", "role": "admin"}

    await server.admin_update_user_wallet(
        "user-1",
        WalletIn(
            country="TG", method="mobile", full_name="Corrected Name",
            operator="tmoney", phone="+22890000999",
        ),
        request,
        admin,
    )
    corrected = await db.wallets.find_one({"user_id": "user-1"}, {"_id": 0})
    assert corrected["full_name"] == "Corrected Name"
    assert corrected["phone"] == "+22890000999"
    assert list(corrected["profiles"]) == ["mobile"]

    with pytest.raises(HTTPException) as invalid_operator:
        await server.admin_update_user_wallet(
            "user-1",
            WalletIn(
                country="TG", method="mobile", full_name="Corrected Name",
                operator="not-in-catalog", phone="+22890000999",
            ),
            request,
            admin,
        )
    assert invalid_operator.value.status_code == 400

    with pytest.raises(HTTPException) as invalid_crypto:
        await server.admin_update_user_wallet(
            "user-1",
            WalletIn(
                country="TG", method="crypto", full_name="Corrected Name",
                wallet_address="not-an-address",
            ),
            request,
            admin,
        )
    assert invalid_crypto.value.status_code == 400

    await server.admin_update_user_wallet(
        "user-1",
        WalletIn(
            country="TG", method="crypto", full_name="Corrected Name",
            wallet_address="0x" + "b" * 40,
        ),
        request,
        admin,
    )
    crypto = await db.wallets.find_one({"user_id": "user-1"}, {"_id": 0})
    assert crypto["method"] == "crypto"
    assert crypto["wallet_address"] == "0x" + "b" * 40
    assert list(crypto["profiles"]) == ["crypto"]

    for snapshot in snapshots:
        history = await db.withdrawals.find_one({"id": snapshot["id"]}, {"_id": 0})
        assert history == snapshot
    assert await db.payments.count_documents({}) == 0


def test_non_admin_cannot_call_admin_wallet_route():
    app = FastAPI()
    app.include_router(server.admin_router)
    app.dependency_overrides[server.get_current_user] = lambda: {
        "id": "user-1", "role": "user",
    }

    with TestClient(app) as client:
        response = client.put(
            "/admin/users/user-1/wallet",
            json={
                "country": "TG", "method": "mobile", "full_name": "User One",
                "operator": "tmoney", "phone": "+22890000111",
            },
        )

    assert response.status_code == 403
