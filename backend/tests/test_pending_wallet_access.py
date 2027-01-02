"""Wallet access before activation, with simulated providers only."""
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from mongomock_motor import AsyncMongoMockClient

import feature_flags
import wallet_finance
from auth import create_access_token, get_current_user, require_active_user

PENDING = {
    "id": "u1", "username": "u1", "role": "user", "status": "pending", "max_level": 0,
    "auth_flow_version": 2, "main_password_created": True,
}


def _request(db, path="/", method="GET"):
    return SimpleNamespace(
        app=SimpleNamespace(state=SimpleNamespace(db=db)),
        url=SimpleNamespace(path=path), method=method,
    )


async def _db(**changes):
    db = AsyncMongoMockClient().pending_wallet
    await db.users.insert_one({**PENDING, "wallet_deposit_balance": 1000, **changes})
    return db


async def _authenticate(db, path, method, scope="main_onboarding"):
    token = create_access_token("u1", "user", scope=scope)
    return await get_current_user(_request(db, path, method), token)


@pytest.mark.asyncio
@pytest.mark.parametrize("method,path", [
    ("GET", "/api/dashboard"),
    ("GET", "/api/wallet-operations/catalog"),
    ("GET", "/api/wallet-operations/transactions/ref-1"),
    ("POST", "/api/wallet-operations/quote"),
    ("POST", "/api/wallet-operations/submit"),
])
async def test_new_pending_account_reaches_its_deposit_and_send_routes(method, path):
    assert (await _authenticate(await _db(), path, method))["id"] == "u1"


@pytest.mark.asyncio
@pytest.mark.parametrize("method,path,changes,scope", [
    ("POST", "/api/withdrawals", {}, "main_onboarding"),
    ("POST", "/api/wallet-exchange/quote", {}, "main_onboarding"),
    ("POST", "/api/wallet-exchange/execute", {}, "main_onboarding"),
    ("GET", "/api/admin/wallet-fees", {}, "main_onboarding"),
    # The narrow credential, and accounts outside the pending state, stay out.
    ("GET", "/api/dashboard", {}, "onboarding"),
    ("GET", "/api/dashboard", {"main_password_created": False}, "main_onboarding"),
    ("GET", "/api/dashboard", {"status": "blocked"}, "main_onboarding"),
    ("GET", "/api/dashboard",
     {"status": "active", "max_level": 1, "main_password_created": False}, "main_onboarding"),
])
async def test_everything_else_stays_restricted(method, path, changes, scope):
    with pytest.raises(HTTPException) as error:
        await _authenticate(await _db(**changes), path, method, scope)
    assert error.value.status_code == 403


@pytest.mark.asyncio
async def test_conversion_still_requires_activation():
    db = await _db(balance_profit=5000)
    with pytest.raises(HTTPException) as error:
        await wallet_finance.create_wallet_exchange_quote(
            wallet_finance.ExchangeQuoteIn(
                direction="xof_to_crypto", asset_code="USDT.BEP20", amount=1000,
            ),
            _request(db), PENDING,
        )
    assert error.value.detail == "ACTIVATION_REQUIRED"


@pytest.mark.asyncio
async def test_pending_send_debits_only_the_deposit_wallet(monkeypatch):
    db = await _db(balance_profit=700)
    await wallet_finance.initialize(db)
    await feature_flags.ensure_default_flags(db)
    route = {
        "route_id": "r1", "route_type": "mobile", "provider": "biztranspay",
        "country_code": "TG", "country_name": "Togo", "operator_code": "tmoney",
        "operator_name": "T-Money", "currency": "XOF", "fee_percent": 0,
    }

    async def active_route(*_args):
        return route

    async def simulated_dispatch(*_args):
        return {"status": "pending"}

    monkeypatch.setattr(wallet_finance, "_active_route", active_route)
    monkeypatch.setattr(wallet_finance, "_dispatch_btp_send", simulated_dispatch)
    user = await db.users.find_one({"id": "u1"}, {"_id": 0})
    quote = await wallet_finance.create_wallet_quote(
        wallet_finance.QuoteIn(
            direction="send", route_id="r1", amount=400,
            fee_payer="client", wallet_asset="XOF",
        ),
        _request(db), user,
    )
    await wallet_finance.submit_wallet_operation(
        wallet_finance.SubmitIn(
            quote_id=quote["quote_id"], phone="+22890000000", full_name="Ama Koffi",
        ),
        _request(db), user,
    )

    saved = await db.users.find_one({"id": "u1"})
    assert saved["wallet_deposit_balance"] == 600
    assert saved["balance_profit"] == 700


@pytest.mark.asyncio
async def test_no_withdrawal_before_activation_even_from_deposits():
    """Both withdrawal paths refuse a pending account, legacy ones included."""
    import server

    db = await _db(auth_flow_version=1, balance_profit=5000)
    user = await db.users.find_one({"id": "u1"}, {"_id": 0})
    with pytest.raises(HTTPException) as classic:
        await server.request_withdrawal(
            server.WithdrawalIn(amount=100), _request(db), user,
        )
    with pytest.raises(HTTPException) as missions:
        await require_active_user(user)

    assert classic.value.detail == missions.value.detail == "ACTIVATION_REQUIRED"
    saved = await db.users.find_one({"id": "u1"})
    assert (saved["balance_profit"], saved["wallet_deposit_balance"]) == (5000, 1000)
