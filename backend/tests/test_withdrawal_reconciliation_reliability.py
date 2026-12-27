"""Isolated payout lifecycle regressions. Provider requests are mocked."""
import asyncio
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from mongomock_motor import AsyncMongoMockClient

import biztranspay
import izichange
import moneyfusion


def run(coro):
    return asyncio.run(coro)


def _db():
    return AsyncMongoMockClient(tz_aware=True).withdrawal_reliability


class _MongoCollectionWithoutTruthiness:
    """Mirror PyMongo collections, which reject boolean evaluation."""

    def __init__(self, collection):
        self._collection = collection

    def __bool__(self):
        raise NotImplementedError("Collection objects do not support truth testing")

    def __getattr__(self, name):
        return getattr(self._collection, name)


def _db_with_non_truthy_wallet_sends(db):
    class DatabaseProxy:
        def __init__(self, inner):
            self._inner = inner
            self.wallet_sends = _MongoCollectionWithoutTruthiness(inner.wallet_sends)

        def __getattr__(self, name):
            return getattr(self._inner, name)

    return DatabaseProxy(db)


def _moneyfusion_rows(db, *, status="dispatched", token="mf-token", withdrawal_status="processing"):
    async def seed():
        await db.users.insert_one({
            "id": "member", "balance_profit": 100, "total_withdrawn": 0,
        })
        await db.withdrawals.insert_one({
            "id": "wd-mf", "user_id": "member", "amount": 3000, "net_payout": 2650,
            "country": "TG", "operator": "tmoney-tg", "phone": "90123456",
            "status": withdrawal_status, "gateway": "moneyfusion",
        })
        await db.moneyfusion_payouts.insert_one({
            "wd_id": "wd-mf", "user_id": "member", "amount": 2650,
            "amount_xof": 3000, "currency": "XOF", "country_code": "TG",
            "operator_code": "tmoney-tg", "phone": "90123456",
            "status": status, "tokenPay": token,
        })
    run(seed())


def test_moneyfusion_poll_reconciles_success_once_without_submission(monkeypatch):
    db = _db()
    _moneyfusion_rows(db)

    async def seed_benin_payout():
        await db.withdrawals.update_one(
            {"id": "wd-mf"},
            {"$set": {
                "amount": 20000, "net_payout": 18000, "country": "BJ",
                "operator": "moov-benin", "phone": "0155872997",
            }},
        )
        await db.moneyfusion_payouts.update_one(
            {"wd_id": "wd-mf"},
            {"$set": {
                "amount": 18000, "amount_xof": 18000, "currency": "XOF",
                "country_code": "BJ", "operator_code": "moov-benin",
                "phone": "+229 01 55 87 29 97",
            }},
        )
    run(seed_benin_payout())

    run(db.wallet_sends.insert_one({
        "id": "wd-mf", "user_id": "member", "status": "pending",
    }))
    calls = []

    async def verified(token, private_key):
        calls.append((token, private_key))
        return {"success": True, "data": {
            "tokenPay": token, "amount": 18000, "phone": "0155872997",
            "method": "moov-benin", "status": "success",
        }}

    monkeypatch.setattr(moneyfusion, "load_credentials",
                        AsyncMock(return_value={"payout_private_key": "test-only"}))
    monkeypatch.setattr(moneyfusion, "_verify_payout", verified)

    first = run(moneyfusion.reconcile_all_dispatched(db, max_docs=5))
    second = run(moneyfusion.reconcile_all_dispatched(db, max_docs=5))

    withdrawal = run(db.withdrawals.find_one({"id": "wd-mf"}))
    wallet_send = run(db.wallet_sends.find_one({"id": "wd-mf"}))
    user = run(db.users.find_one({"id": "member"}))
    assert first["updated"] == 1
    assert second["scanned"] == 0
    assert withdrawal["status"] == "completed"
    assert wallet_send["status"] == "pending"
    assert user["total_withdrawn"] == 20000
    assert len(calls) == 1
    assert run(db.notifications.count_documents({"user_id": "member"})) == 1
    assert first["updated"] == 1

    class Request:
        app = SimpleNamespace(state=SimpleNamespace(db=db))

        async def json(self):
            return {"tokenPay": "mf-token"}

    for _ in range(2):
        assert run(moneyfusion.payout_webhook(Request()))["status"] == "completed"
    assert len(calls) == 3
    assert run(db.users.find_one({"id": "member"}))["total_withdrawn"] == 20000
    assert run(db.notifications.count_documents({"user_id": "member"})) == 1

    import server
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(db=db)))
    admin_rows = run(server.admin_list_withdrawals(request, status_filter="validated"))
    user_rows = run(server.my_withdrawals(request, {"id": "member"}, refresh_provider=False))
    assert next(row for row in admin_rows if row["id"] == "wd-mf")["status"] == "completed"
    assert next(row for row in user_rows if row["id"] == "wd-mf")["status"] == "completed"


def test_moneyfusion_poll_normalizes_method_and_accepts_success_alias(monkeypatch):
    db = _db()
    _moneyfusion_rows(db)

    async def verified(token, private_key):
        return {"statut": True, "data": {
            "tokenPay": token, "Montant": 2650, "phone": "90123456",
            "withdraw_mode": "T-Money TG", "statut": "succeeded",
        }}

    monkeypatch.setattr(moneyfusion, "load_credentials",
                        AsyncMock(return_value={"payout_private_key": "test-only"}))
    monkeypatch.setattr(moneyfusion, "_verify_payout", verified)

    result = run(moneyfusion.reconcile_all_dispatched(db, max_docs=5))
    withdrawal = run(db.withdrawals.find_one({"id": "wd-mf"}))

    assert result["updated"] == 1
    assert withdrawal["status"] == "completed"
    assert withdrawal["gateway_status"] == "success"


@pytest.mark.parametrize(
    ("field", "bad_value", "expected_code", "expected_message"),
    [
        ("amount", 1, "verified_amount_mismatch", "montant"),
        ("method", "orange-ci", "verified_operator_mismatch", "opérateur"),
        ("phone", "99123456", "verified_phone_mismatch", "numéro bénéficiaire"),
    ],
)
def test_moneyfusion_verified_mismatch_is_specific_and_safe(
    monkeypatch, field, bad_value, expected_code, expected_message,
):
    db = _db()
    _moneyfusion_rows(db)

    async def verified(token, private_key):
        data = {
            "tokenPay": token, "amount": 2650, "phone": "90123456",
            "method": "tmoney-tg", "status": "success",
        }
        data[field] = bad_value
        return {"success": True, "data": data}

    monkeypatch.setattr(moneyfusion, "load_credentials",
                        AsyncMock(return_value={"payout_private_key": "test-only"}))
    monkeypatch.setattr(moneyfusion, "_verify_payout", verified)

    with pytest.raises(moneyfusion.HTTPException) as error:
        run(moneyfusion.reconcile_withdrawal(db, "wd-mf"))
    withdrawal = run(db.withdrawals.find_one({"id": "wd-mf"}))
    payout = run(db.moneyfusion_payouts.find_one({"wd_id": "wd-mf"}))

    assert error.value.status_code == 400
    assert expected_message in str(error.value.detail)
    assert withdrawal["status"] == "processing"
    assert withdrawal["gateway_status"] == "success"
    assert withdrawal["gateway_error_code"] == f"moneyfusion_{expected_code}"
    assert withdrawal["gateway_reconciliation_status"] == "required"
    assert str(bad_value) not in withdrawal["gateway_error"]
    assert payout["last_reconcile_error"] == expected_code
    user = run(db.users.find_one({"id": "member"}))
    assert user["total_withdrawn"] == 0
    assert user["balance_profit"] == 100
    assert run(db.notifications.count_documents({"user_id": "member"})) == 0

    import server
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(db=db)))
    admin_row = next(
        row for row in run(server.admin_list_withdrawals(request, status_filter="pending"))
        if row["id"] == "wd-mf"
    )
    user_row = next(
        row for row in run(server.my_withdrawals(
            request, {"id": "member"}, refresh_provider=False,
        ))
        if row["id"] == "wd-mf"
    )
    assert admin_row["status"] == "processing"
    assert admin_row["gateway_status"] == "success"
    assert admin_row["gateway_reconciliation_status"] == "required"
    assert expected_code in admin_row["gateway_error_code"]
    assert user_row["status"] == "processing"
    assert user_row["reconciliation_required"] is True
    assert "bloqué pour vérification" in user_row["reconciliation_message"]


def test_moneyfusion_webhook_mismatch_is_recorded_without_exposing_beneficiary(monkeypatch):
    db = _db()
    _moneyfusion_rows(db)

    class Request:
        app = SimpleNamespace(state=SimpleNamespace(db=db))

        async def json(self):
            return {"tokenPay": "mf-token"}

    monkeypatch.setattr(
        moneyfusion, "load_credentials",
        AsyncMock(return_value={"payout_private_key": "test-only"}),
    )

    async def verified(token, private_key):
        return {"success": True, "data": {
            "tokenPay": token, "amount": 2650, "phone": "99123456",
            "method": "tmoney-tg", "status": "success",
        }}

    monkeypatch.setattr(moneyfusion, "_verify_payout", verified)
    result = run(moneyfusion.payout_webhook(Request()))

    withdrawal = run(db.withdrawals.find_one({"id": "wd-mf"}))
    payout = run(db.moneyfusion_payouts.find_one({"wd_id": "wd-mf"}))
    assert result == {
        "received": True, "verified": False,
        "reason": "verified_phone_mismatch",
    }
    assert withdrawal["status"] == "processing"
    assert withdrawal["gateway_status"] == "success"
    assert withdrawal["gateway_error_code"] == "moneyfusion_verified_phone_mismatch"
    assert withdrawal["gateway_reconciliation_status"] == "required"
    assert "99123456" not in withdrawal["gateway_error"]
    assert payout["last_reconcile_error"] == "verified_phone_mismatch"
    user = run(db.users.find_one({"id": "member"}))
    assert user["total_withdrawn"] == 0
    assert user["balance_profit"] == 100
    assert run(db.notifications.count_documents({"user_id": "member"})) == 0

    import server
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(db=db)))
    user_row = next(
        row for row in run(server.my_withdrawals(
            request, {"id": "member"}, refresh_provider=False,
        ))
        if row["id"] == "wd-mf"
    )
    assert user_row["reconciliation_required"] is True
    assert user_row["reconciliation_message"]


def test_moneyfusion_settlement_guard_rejects_success_without_matching_details():
    db = _db()
    _moneyfusion_rows(db)
    payout = run(db.moneyfusion_payouts.find_one({"wd_id": "wd-mf"}, {"_id": 0}))

    outcome = run(moneyfusion._apply_payout_status(
        db, payout, "success", {
            "tokenPay": "mf-token", "amount": 1, "phone": "90123456",
            "method": "tmoney-tg", "status": "success",
        },
    ))

    withdrawal = run(db.withdrawals.find_one({"id": "wd-mf"}))
    user = run(db.users.find_one({"id": "member"}))
    assert outcome["handled"] is False
    assert outcome["outcome"] == "reconciliation_required"
    assert outcome["reason"] == "verified_amount_mismatch"
    assert withdrawal["status"] == "processing"
    assert withdrawal["gateway_status"] == "success"
    assert withdrawal["gateway_reconciliation_status"] == "required"
    assert user["balance_profit"] == 100
    assert user["total_withdrawn"] == 0
    assert run(db.notifications.count_documents({"user_id": "member"})) == 0


def test_moneyfusion_mismatch_does_not_settle_wallet_send_either():
    db = _db()
    _moneyfusion_rows(db)
    payout = run(db.moneyfusion_payouts.find_one({"wd_id": "wd-mf"}, {"_id": 0}))
    run(db.wallet_sends.insert_one({
        "id": "wd-mf", "user_id": "member", "status": "pending",
    }))

    outcome = run(moneyfusion._apply_payout_status(
        db, payout, "success", {
            "tokenPay": "mf-token", "amount": 1, "phone": "90123456",
            "method": "tmoney-tg", "status": "success",
        },
    ))

    wallet_send = run(db.wallet_sends.find_one({"id": "wd-mf"}))
    user = run(db.users.find_one({"id": "member"}))
    assert outcome["handled"] is False
    assert outcome["reason"] == "verified_amount_mismatch"
    assert wallet_send["status"] == "pending"
    assert user["balance_profit"] == 100
    assert user["total_withdrawn"] == 0
    assert run(db.notifications.count_documents({"user_id": "member"})) == 0


def test_moneyfusion_nonterminal_provider_status_is_reflected_on_withdrawal(monkeypatch):
    db = _db()
    _moneyfusion_rows(db)

    async def verified(token, private_key):
        return {"statut": True, "data": {
            "tokenPay": token, "Montant": 2650, "phone": "90123456",
            "withdraw_mode": "tmoney-tg", "statut": "processing",
        }}

    monkeypatch.setattr(moneyfusion, "load_credentials",
                        AsyncMock(return_value={"payout_private_key": "test-only"}))
    monkeypatch.setattr(moneyfusion, "_verify_payout", verified)

    result = run(moneyfusion.reconcile_withdrawal(db, "wd-mf"))
    withdrawal = run(db.withdrawals.find_one({"id": "wd-mf"}))

    assert result["status"] == "pending"
    assert withdrawal["status"] == "processing"
    assert withdrawal["gateway_status"] == "processing"


def test_moneyfusion_repairs_stale_withdrawal_from_verified_terminal_payout(monkeypatch):
    db = _db()
    _moneyfusion_rows(db, status="completed")
    run(db.moneyfusion_payouts.update_one(
        {"wd_id": "wd-mf"},
        {"$set": {
            "verified_status": "paid",
            "verified_data": {
                "tokenPay": "mf-token", "amount": 2650, "phone": "90123456",
                "method": "tmoney-tg", "status": "success",
            },
        }},
    ))
    verify = AsyncMock()
    monkeypatch.setattr(moneyfusion, "_verify_payout", verify)

    first = run(moneyfusion.reconcile_all_dispatched(db, max_docs=5))
    second = run(moneyfusion.reconcile_all_dispatched(db, max_docs=5))
    withdrawal = run(db.withdrawals.find_one({"id": "wd-mf"}))
    user = run(db.users.find_one({"id": "member"}))

    assert first["updated"] == 1
    assert second["scanned"] == 0
    assert withdrawal["status"] == "completed"
    assert user["total_withdrawn"] == 3000
    verify.assert_not_awaited()


def test_moneyfusion_settlement_supports_non_truthy_wallet_collection():
    db = _db()
    _moneyfusion_rows(db)
    payout = run(db.moneyfusion_payouts.find_one({"wd_id": "wd-mf"}, {"_id": 0}))

    outcome = run(moneyfusion._apply_payout_status(
        _db_with_non_truthy_wallet_sends(db), payout, "paid", {
            "tokenPay": "mf-token", "amount": 2650, "phone": "90123456",
            "method": "tmoney-tg", "status": "paid",
        },
    ))
    withdrawal = run(db.withdrawals.find_one({"id": "wd-mf"}))

    assert outcome["outcome"] == "completed"
    assert withdrawal["status"] == "completed"


def test_moneyfusion_webhook_applies_native_confirmation_format(monkeypatch):
    db = _db()
    _moneyfusion_rows(db)

    class Request:
        app = SimpleNamespace(state=SimpleNamespace(db=db))

        async def json(self):
            return {"tokenPay": "mf-token"}

    monkeypatch.setattr(moneyfusion, "load_credentials",
                        AsyncMock(return_value={"payout_private_key": "test-only"}))

    async def verified(token, private_key):
        return {"statut": True, "data": {
            "tokenPay": token, "Montant": 2650, "phone": "90123456",
            "withdraw_mode": "tmoney-tg", "statut": "paid",
        }}

    monkeypatch.setattr(moneyfusion, "_verify_payout", verified)
    result = run(moneyfusion.payout_webhook(Request()))
    withdrawal = run(db.withdrawals.find_one({"id": "wd-mf"}))
    assert result == {"received": True, "verified": True, "status": "completed"}
    assert withdrawal["status"] == "completed"


def test_moneyfusion_failure_refunds_once_and_appears_as_terminal_failure(monkeypatch):
    db = _db()
    _moneyfusion_rows(db)

    async def verified(token, private_key):
        return {"success": True, "data": {
            "tokenPay": token, "amount": 2650, "phone": "90123456",
            "method": "tmoney-tg", "status": "failed",
        }}

    monkeypatch.setattr(moneyfusion, "load_credentials",
                        AsyncMock(return_value={"payout_private_key": "test-only"}))
    monkeypatch.setattr(moneyfusion, "_verify_payout", verified)
    run(moneyfusion.reconcile_all_dispatched(db, max_docs=5))
    payout = run(db.moneyfusion_payouts.find_one({"wd_id": "wd-mf"}))
    run(moneyfusion._apply_payout_status(db, payout, "failed", {}))

    withdrawal = run(db.withdrawals.find_one({"id": "wd-mf"}))
    user = run(db.users.find_one({"id": "member"}))
    assert withdrawal["status"] == "failed"
    assert user["balance_profit"] == 3100
    assert user["total_withdrawn"] == 0
    assert run(db.notifications.count_documents({"user_id": "member"})) == 1


def test_moneyfusion_unknown_without_token_is_not_polled_or_resubmitted(monkeypatch):
    db = _db()
    _moneyfusion_rows(db, status="unknown", token="")
    verify = AsyncMock()
    monkeypatch.setattr(moneyfusion, "_verify_payout", verify)

    outcome = run(moneyfusion.reconcile_withdrawal(db, "wd-mf"))
    sweep = run(moneyfusion.reconcile_all_dispatched(db, max_docs=5))

    assert outcome["ok"] is False
    assert outcome["reason"] == "token_required"
    assert sweep["scanned"] == 0
    verify.assert_not_awaited()
    assert run(db.withdrawals.find_one({"id": "wd-mf"}))["status"] == "processing"


def test_moneyfusion_stale_submission_handles_non_truthy_wallet_sends_collection():
    db = _db()
    stale_created_at = datetime.now(timezone.utc) - timedelta(minutes=10)

    async def seed():
        await db.moneyfusion_payouts.insert_one({
            "wd_id": "wd-stale-mf", "status": "submitting",
            "created_at": stale_created_at,
        })
        await db.withdrawals.insert_one({
            "id": "wd-stale-mf", "status": "processing",
            "gateway": "moneyfusion",
        })
        await db.wallet_sends.insert_one({
            "id": "wd-stale-mf", "status": "submitting",
        })

    run(seed())
    result = run(moneyfusion.reconcile_all_dispatched(
        _db_with_non_truthy_wallet_sends(db), max_docs=5,
    ))

    payout = run(db.moneyfusion_payouts.find_one({"wd_id": "wd-stale-mf"}))
    wallet_send = run(db.wallet_sends.find_one({"id": "wd-stale-mf"}))
    assert result["stale_marked_unknown"] == 1
    assert payout["status"] == "unknown"
    assert wallet_send["status"] == "unknown"


def test_biztranspay_settlement_accounts_and_notifies_once():
    db = _db()

    async def seed():
        await db.users.insert_one({
            "id": "member", "balance_profit": 100, "total_withdrawn": 0,
        })
        return {
            "id": "wd-btp", "user_id": "member", "amount": 3000,
            "status": "dispatched", "gateway": "biztranspay",
        }

    withdrawal = run(seed())
    run(db.withdrawals.insert_one(dict(withdrawal)))
    safe_db = _db_with_non_truthy_wallet_sends(db)
    first = run(biztranspay._settle_withdrawal_status(
        safe_db, withdrawal, "completed", "completed", source="test",
    ))
    second = run(biztranspay._settle_withdrawal_status(
        safe_db, withdrawal, "completed", "completed", source="test",
    ))

    assert first["changed"] is True
    assert second["changed"] is False
    assert run(db.users.find_one({"id": "member"}))["total_withdrawn"] == 3000
    assert run(db.notifications.count_documents({"user_id": "member"})) == 1


def test_unsubmitted_mobile_withdrawal_is_rejected_and_refunded_once():
    import server

    db = _db()
    withdrawal = {
        "id": "wd-unavailable", "user_id": "member", "amount": 3000,
        "status": "pending", "gateway": "biztranspay",
        "gateway_status": "not_submitted",
        "auto_dispatch_reason": "Opérateur indisponible dans le catalogue.",
    }

    async def seed():
        await db.users.insert_one({"id": "member", "balance_profit": 0})
        await db.withdrawals.insert_one(withdrawal)

    run(seed())
    first = run(server._reject_unsubmitted_withdrawal(
        db, withdrawal, withdrawal["auto_dispatch_reason"],
    ))
    second = run(server._reject_unsubmitted_withdrawal(
        db, withdrawal, withdrawal["auto_dispatch_reason"],
    ))

    current = run(db.withdrawals.find_one({"id": withdrawal["id"]}))
    user = run(db.users.find_one({"id": "member"}))
    assert first is True and second is False
    assert current["status"] == "rejected"
    assert user["balance_profit"] == 3000
    assert run(db.notifications.count_documents({"user_id": "member"})) == 1


def test_uncertain_provider_result_is_never_automatically_refunded():
    import server

    db = _db()
    withdrawal = {
        "id": "wd-unknown", "user_id": "member", "amount": 3000,
        "status": "processing", "gateway": "moneyfusion",
        "gateway_status": "unknown", "auto_dispatched": True,
        "payout_id": "provider-ref",
    }

    async def seed():
        await db.users.insert_one({"id": "member", "balance_profit": 0})
        await db.withdrawals.insert_one(withdrawal)

    run(seed())
    result = run(server._reject_unsubmitted_withdrawal(
        db, withdrawal, "Statut inconnu",
    ))
    assert result is False
    assert run(db.withdrawals.find_one({"id": withdrawal["id"]}))["status"] == "processing"
    assert run(db.users.find_one({"id": "member"}))["balance_profit"] == 0


def test_biztranspay_preflight_failure_is_marked_not_submitted():
    db = _db()
    async def seed():
        await db.withdrawals.insert_one({
            "id": "wd-btp-unavailable", "status": "pending",
        })
    run(seed())
    run(biztranspay._persist_dispatch_failure(
        db, "wd-btp-unavailable", "operator_not_supported",
        "Opérateur indisponible pour les retraits.",
    ))
    withdrawal = run(db.withdrawals.find_one({"id": "wd-btp-unavailable"}))
    assert withdrawal["gateway_status"] == "not_submitted"
    assert withdrawal["gateway_error"] == "Opérateur indisponible pour les retraits."


def test_verified_biztranspay_withdrawal_can_be_rejected_locally_without_resubmission(monkeypatch):
    import server
    monkeypatch.setattr(
        biztranspay, "reconcile_withdrawal",
        AsyncMock(side_effect=AssertionError("manual verification must not contact the provider")),
    )

    db = _db()
    withdrawal = {
        "id": "wd-btp-verified", "user_id": "member", "amount": 3000,
        "status": "processing", "gateway": "biztranspay",
        "gateway_status": "pending", "auto_dispatched": True,
        "payout_id": "btp-reference",
        "admin_provider_verified_at": datetime.now(timezone.utc),
        "admin_provider_verified_by": "admin",
    }

    async def seed():
        await db.users.insert_one({"id": "member", "balance_profit": 0})
        await db.withdrawals.insert_one(withdrawal)

    run(seed())
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(db=db)))
    result = run(server.admin_reject_withdrawal(
        withdrawal["id"], request, admin={"id": "admin"},
        body={"reason": "Vérifié auprès du prestataire"},
    ))
    current = run(db.withdrawals.find_one({"id": withdrawal["id"]}))
    assert result["ok"] is True
    assert current["status"] == "rejected"
    assert run(db.users.find_one({"id": "member"}))["balance_profit"] == 3000
    assert run(db.admin_logs.count_documents({
        "action": "reconcile_biztranspay_withdrawal_reject",
    })) == 0
    biztranspay.reconcile_withdrawal.assert_not_awaited()


def test_biztranspay_sweep_reconciles_legacy_payout_without_auto_flag(monkeypatch):
    db = _db()

    async def seed():
        await db.users.insert_one({
            "id": "member", "balance_profit": 0, "total_withdrawn": 0,
        })
        await db.withdrawals.insert_one({
            "id": "wd-legacy-btp", "user_id": "member", "amount": 3000,
            "status": "pending", "gateway": "biztranspay", "payout_id": "btp-po-1",
            # Older transfers may lack auto_dispatched=True despite having a payout ID.
        })

    run(seed())

    async def provider_status(path, secret_key, public_key):
        assert path == "/payouts/btp-po-1"
        return SimpleNamespace(
            status_code=200,
            json=lambda: {"data": {"payout": {"id": "btp-po-1", "status": "completed"}}},
        )

    monkeypatch.setattr(biztranspay, "_get", provider_status)
    monkeypatch.setattr(biztranspay, "_get_secret_key", AsyncMock(return_value="test-secret"))
    monkeypatch.setattr(biztranspay, "_get_public_key", AsyncMock(return_value="test-public"))

    result = run(biztranspay.reconcile_all_dispatched(
        _db_with_non_truthy_wallet_sends(db), max_docs=5,
    ))
    withdrawal = run(db.withdrawals.find_one({"id": "wd-legacy-btp"}))
    user = run(db.users.find_one({"id": "member"}))

    assert result["scanned"] == result["updated"] == 1
    assert withdrawal["status"] == "completed"
    assert user["total_withdrawn"] == 3000


def test_biztranspay_sweep_handles_non_truthy_wallet_sends_collection():
    db = _db()

    result = run(biztranspay.reconcile_all_dispatched(
        _db_with_non_truthy_wallet_sends(db), max_docs=5,
    ))

    assert result == {"scanned": 0, "updated": 0, "errors": 0, "changes": []}


def test_crypto_withdrawal_uses_idempotent_payout_and_refunds_final_failure_once(monkeypatch):
    import server
    from models import WithdrawalIn

    db = _db()
    run(db.users.insert_one({"id": "member", "balance_crypto": 3.0}))
    monkeypatch.setattr(
        biztranspay, "crypto_withdrawal_assets",
        AsyncMock(return_value=[{
            "asset_code": "USDT", "network_code": "BEP20", "label": "USDT BEP20",
        }]),
    )
    submit = AsyncMock(return_value={"id": "izi-po-1", "status": "pending"})
    monkeypatch.setattr(biztranspay, "create_crypto_payout", submit)
    wallet = {
        "country": "TG", "full_name": "Member", "method": "crypto",
        "asset_code": "USDT.BEP20", "wallet_address": "0x" + "a" * 40,
    }
    data = WithdrawalIn(
        amount=1.25, method="crypto", asset_code="USDT.BEP20",
        request_id="client-request-1",
    )
    settings = {"crypto_min_amount": 0, "crypto_fee_percent": 0, "crypto_fee_flat": 0}

    first = run(server._request_crypto_withdrawal(
        db, {"id": "member", "username": "member"}, wallet, data, settings,
    ))
    duplicate = run(server._request_crypto_withdrawal(
        db, {"id": "member", "username": "member"}, wallet, data, settings,
    ))
    user = run(db.users.find_one({"id": "member"}))
    wd = run(db.withdrawals.find_one({"id": first["id"]}))

    assert first["status"] == duplicate["status"] == "dispatched"
    assert user["balance_crypto"] == 1.75
    assert wd["gateway"] == "biztranspay_crypto"
    assert wd["payout_id"] == "izi-po-1"
    assert submit.await_count == 1

    first_failure = run(server._settle_crypto_withdrawal(
        db, wd, "rejected", "failed", source="webhook",
    ))
    second_failure = run(server._settle_crypto_withdrawal(
        db, wd, "rejected", "failed", source="webhook",
    ))
    current = run(db.withdrawals.find_one({"id": wd["id"]}))
    user = run(db.users.find_one({"id": "member"}))
    assert first_failure["status"] == second_failure["status"] == "rejected"
    assert current["status"] == "rejected"
    assert user["balance_crypto"] == 3.0


def test_crypto_withdrawal_uncertain_submission_is_not_refunded_or_retried(monkeypatch):
    import server
    from models import WithdrawalIn

    db = _db()
    run(db.users.insert_one({"id": "member", "balance_crypto": 3.0}))
    monkeypatch.setattr(
        biztranspay, "crypto_withdrawal_assets",
        AsyncMock(return_value=[{
            "asset_code": "USDT", "network_code": "BEP20", "label": "USDT BEP20",
        }]),
    )
    submit = AsyncMock(side_effect=biztranspay.CryptoPayoutSubmissionError(
        "uncertain", uncertain=True,
    ))
    monkeypatch.setattr(biztranspay, "create_crypto_payout", submit)
    wallet = {
        "country": "GA", "full_name": "Member", "method": "crypto",
        "asset_code": "USDT.BEP20", "wallet_address": "0x" + "b" * 40,
    }
    data = WithdrawalIn(
        amount=1, method="crypto", asset_code="USDT.BEP20",
        request_id="uncertain-request",
    )
    settings = {"crypto_min_amount": 0, "crypto_fee_percent": 0, "crypto_fee_flat": 0}

    result = run(server._request_crypto_withdrawal(
        db, {"id": "member"}, wallet, data, settings,
    ))
    replay = run(server._request_crypto_withdrawal(
        db, {"id": "member"}, wallet, data, settings,
    ))
    wd = run(db.withdrawals.find_one({"id": result["id"]}))
    user = run(db.users.find_one({"id": "member"}))

    assert result["status"] == replay["status"] == "unknown"
    assert wd["gateway_status"] == "unknown"
    assert user["balance_crypto"] == 2.0
    assert submit.await_count == 1


def test_crypto_withdrawal_resumes_unclaimed_record_without_double_debit(monkeypatch):
    import uuid
    import server
    from models import WithdrawalIn

    db = _db()
    run(db.users.insert_one({"id": "member", "balance_crypto": 3.0}))
    request_id = "resume-request"
    wd_id = str(uuid.uuid5(
        uuid.NAMESPACE_URL, f"spiloveure:crypto-withdrawal:member:{request_id}",
    ))
    run(db.withdrawals.insert_one({
        "_id": wd_id, "id": wd_id, "client_request_id": request_id,
        "user_id": "member", "amount": 1.0, "wallet_debit": 1.0,
        "fee": 0.0, "net_payout": 1.0, "asset_code": "USDT.BEP20",
        "method": "crypto", "wallet_address": "0x" + "d" * 40,
        "gateway": "izichange", "status": "pending",
    }))
    monkeypatch.setattr(
        biztranspay, "crypto_withdrawal_assets",
        AsyncMock(return_value=[{
            "asset_code": "USDT", "network_code": "BEP20", "label": "USDT BEP20",
        }]),
    )
    submit = AsyncMock(return_value={"id": "izi-resume-1", "status": "pending"})
    monkeypatch.setattr(biztranspay, "create_crypto_payout", submit)

    result = run(server._request_crypto_withdrawal(
        db, {"id": "member"}, {
            "country": "TG", "method": "crypto", "asset_code": "USDT.BEP20",
            "wallet_address": "0x" + "d" * 40,
        }, WithdrawalIn(
            amount=1.0, method="crypto", asset_code="USDT.BEP20",
            request_id=request_id,
        ), {"crypto_min_amount": 0, "crypto_fee_percent": 0, "crypto_fee_flat": 0},
    ))
    user = run(db.users.find_one({"id": "member"}))

    assert result["status"] == "dispatched"
    assert user["balance_crypto"] == 2.0
    assert submit.await_count == 1


def test_crypto_withdrawal_status_poll_resolves_uncertain_reference_until_final(monkeypatch):
    import server

    db = _db()
    run(db.users.insert_one({
        "id": "member", "balance_crypto": 2.0,
        "crypto_withdrawal_debits": ["wd-crypto-poll"],
    }))
    wd = {
        "id": "wd-crypto-poll", "user_id": "member", "method": "crypto",
        "gateway": "izichange", "status": "unknown", "gateway_status": "unknown",
        "asset_code": "USDT.BEP20", "amount": 1.0, "wallet_debit": 1.0,
        "net_payout": 0.98,
    }
    run(db.withdrawals.insert_one(wd))
    find_by_reference = AsyncMock(return_value={
        "id": "izi-poll-1", "merchantReference": "wd-crypto-poll", "status": "pending",
    })
    get_by_id = AsyncMock(return_value={
        "id": "izi-poll-1", "merchantReference": "wd-crypto-poll", "status": "confirmed",
        "txid": "0xconfirmed",
    })
    monkeypatch.setattr(izichange, "get_payout_by_reference", find_by_reference)
    monkeypatch.setattr(izichange, "get_payout", get_by_id)

    first = run(server._reconcile_izichange_withdrawal(db, wd))
    saved = run(db.withdrawals.find_one({"id": wd["id"]}))
    second = run(server._reconcile_izichange_withdrawal(db, saved))
    final = run(db.withdrawals.find_one({"id": wd["id"]}))
    user = run(db.users.find_one({"id": "member"}))

    assert first["gateway_status"] == "pending"
    assert saved["payout_id"] == "izi-poll-1"
    assert second["status"] == "completed"
    assert final["status"] == "completed"
    assert user["balance_crypto"] == 2.0
    assert user["total_withdrawn_crypto"] == 1.0
    find_by_reference.assert_awaited_once()
    get_by_id.assert_awaited_once_with("izi-poll-1")


def test_btp_crypto_withdrawal_poll_completes_without_resubmitting(monkeypatch):
    import server

    db = _db()
    run(db.users.insert_one({
        "id": "member", "balance_crypto": 1.0,
        "crypto_withdrawal_debits": ["wd-btp-poll"],
    }))
    wd = {
        "id": "wd-btp-poll", "user_id": "member", "method": "crypto",
        "gateway": "biztranspay_crypto", "status": "unknown",
        "gateway_status": "unknown", "payout_id": "btp-payout-1",
        "asset_code": "USDT.BEP20", "amount": 1.0, "wallet_debit": 1.0,
        "net_payout": 0.98,
    }
    run(db.withdrawals.insert_one(wd))
    get_status = AsyncMock(side_effect=[
        {"ok": True, "id": "btp-payout-1", "status": "pending"},
        {"ok": True, "id": "btp-payout-1", "status": "completed", "tx_hash": "0xconfirmed"},
    ])
    monkeypatch.setattr(biztranspay, "get_crypto_payout", get_status)

    first = run(server._reconcile_biztranspay_crypto_withdrawal(db, wd))
    saved = run(db.withdrawals.find_one({"id": wd["id"]}))
    second = run(server._reconcile_biztranspay_crypto_withdrawal(db, saved))
    final = run(db.withdrawals.find_one({"id": wd["id"]}))
    user = run(db.users.find_one({"id": "member"}))

    assert first["gateway_status"] == "pending"
    assert second["status"] == "completed"
    assert final["status"] == "completed" and final["tx_hash"] == "0xconfirmed"
    assert user["balance_crypto"] == 1.0
    assert user["total_withdrawn_crypto"] == 1.0
    assert get_status.await_count == 2


def test_btp_crypto_background_sweep_settles_delivered_payout_without_resubmitting(monkeypatch):
    db = _db()
    wd = {
        "id": "wd-btp-background", "user_id": "member", "method": "crypto",
        "gateway": "biztranspay_crypto", "status": "dispatched",
        "gateway_status": "sent", "payout_id": "btp-background-1",
        "asset_code": "USDT.BEP20", "amount": 1.0, "wallet_debit": 1.0,
        "net_payout": 0.98,
    }
    run(db.users.insert_one({
        "id": "member", "balance_crypto": 0.0,
        "crypto_withdrawal_debits": [wd["id"]],
    }))
    run(db.withdrawals.insert_one(wd))
    get_status = AsyncMock(return_value={
        "ok": True, "id": "btp-background-1", "status": "delivered",
        "tx_hash": "0xdelivered",
    })
    submit_payout = AsyncMock(side_effect=AssertionError("polling must never submit a payout"))
    monkeypatch.setattr(biztranspay, "get_crypto_payout", get_status)
    monkeypatch.setattr(biztranspay, "create_crypto_payout", submit_payout)

    first = run(biztranspay.reconcile_all_crypto_dispatched(db, max_docs=5))
    second = run(biztranspay.reconcile_all_crypto_dispatched(db, max_docs=5))
    final = run(db.withdrawals.find_one({"id": wd["id"]}))
    user = run(db.users.find_one({"id": "member"}))

    assert first == {"scanned": 1, "updated": 1, "errors": 0}
    assert second == {"scanned": 0, "updated": 0, "errors": 0}
    assert final["status"] == "completed"
    assert final["gateway_status"] == "delivered"
    assert final["tx_hash"] == "0xdelivered"
    assert user["total_withdrawn_crypto"] == 1.0
    get_status.assert_awaited_once_with(db, "btp-background-1")
    submit_payout.assert_not_awaited()


def test_admin_crypto_validation_uses_crypto_accounting_after_manual_provider_check(monkeypatch):
    import server

    db = _db()
    run(db.users.insert_one({
        "id": "member", "balance_crypto": 0.5,
        "crypto_withdrawal_debits": ["wd-admin-crypto"],
    }))
    wd = {
        "id": "wd-admin-crypto", "user_id": "member", "method": "crypto",
        "gateway": "biztranspay_crypto", "status": "unknown",
        "gateway_status": "pending", "payout_id": "btp-admin-crypto",
        "auto_dispatched": True, "amount": 1.0, "wallet_debit": 1.0,
        "net_payout": 0.98, "asset_code": "USDT.BEP20",
    }
    run(db.withdrawals.insert_one(wd))
    monkeypatch.setattr(biztranspay, "get_crypto_payout", AsyncMock(return_value={
        "ok": True, "id": "btp-admin-crypto", "status": "pending",
    }))
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(db=db)))
    admin = {"id": "admin"}
    verified = run(server.admin_verify_withdrawal(
        wd["id"], request, {"manual_confirmation": True}, admin,
    ))
    assert verified["manual_confirmation_recorded"] is True
    result = run(server.admin_validate_withdrawal(wd["id"], request, admin))
    current = run(db.withdrawals.find_one({"id": wd["id"]}))
    user = run(db.users.find_one({"id": "member"}))
    assert result["status"] == current["status"] == "validated"
    assert user["balance_crypto"] == 0.5
    assert user["total_withdrawn_crypto"] == 1.0
    assert user.get("total_withdrawn", 0) == 0


def test_admin_crypto_rejection_refunds_crypto_balance_only_after_provider_check(monkeypatch):
    import server

    db = _db()
    run(db.users.insert_one({
        "id": "member", "balance_crypto": 0.25, "balance_profit": 5000,
        "crypto_withdrawal_debits": ["wd-admin-crypto-reject"],
    }))
    wd = {
        "id": "wd-admin-crypto-reject", "user_id": "member", "method": "crypto",
        "gateway": "biztranspay_crypto", "status": "unknown",
        "gateway_status": "pending", "payout_id": "btp-admin-crypto-reject",
        "auto_dispatched": True, "amount": 1.0, "wallet_debit": 1.0,
        "net_payout": 0.98, "asset_code": "USDT.BEP20",
    }
    run(db.withdrawals.insert_one(wd))
    monkeypatch.setattr(biztranspay, "get_crypto_payout", AsyncMock(return_value={
        "ok": True, "id": "btp-admin-crypto-reject", "status": "pending",
    }))
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(db=db)))
    admin = {"id": "admin"}
    run(server.admin_verify_withdrawal(
        wd["id"], request, {"manual_confirmation": True}, admin,
    ))
    rejected = run(server.admin_reject_withdrawal(
        wd["id"], request, admin, {"reason": "vérifié manuellement"},
    ))
    current = run(db.withdrawals.find_one({"id": wd["id"]}))
    user = run(db.users.find_one({"id": "member"}))
    assert rejected == {"ok": True, "status": "rejected", "refunded": True}
    assert current["status"] == "rejected"
    assert user["balance_crypto"] == 1.25
    assert user["balance_profit"] == 5000


def test_crypto_wallet_profile_always_saves_fixed_usdt_bep20(monkeypatch):
    import server
    from models import WalletIn

    db = _db()
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(db=db)))
    wallet = WalletIn(
        country="GH", full_name="Member", method="crypto",
        asset_code="BTC", network="ERC20", wallet_address="0x" + "c" * 40,
    )
    result = run(server.save_wallet(wallet, request, {"id": "member"}))
    saved = run(db.wallets.find_one({"user_id": "member"}))
    assert result["ok"] is True
    assert saved["asset_code"] == saved["network"] == "USDT.BEP20"
    assert saved["wallet_address"] == "0x" + "c" * 40

    invalid = WalletIn(
        country="GH", full_name="Member", method="crypto",
        wallet_address="not-an-evm-address",
    )
    with pytest.raises(Exception) as exc:
        run(server.save_wallet(invalid, request, {"id": "another-member"}))
    assert getattr(exc.value, "status_code", None) == 400
    assert run(db.wallets.find_one({"user_id": "another-member"})) is None


def test_izichange_payout_request_matches_documented_payload_without_network(monkeypatch):
    from types import SimpleNamespace

    monkeypatch.setattr(izichange, "API_KEY", "test-only")
    calls = []

    async def fake_post(path, body, *, timeout, idempotency_key):
        calls.append((path, body, idempotency_key))
        return SimpleNamespace(status_code=201, json=lambda: {
            "id": "payout-test", "status": "pending",
        })

    monkeypatch.setattr(izichange, "_api_post", fake_post)
    result = run(izichange.create_payout(
        None, reference="withdrawal-test", amount_usdt=1.25,
        destination_address="0x" + "c" * 40, asset_code="USDT.BEP20",
    ))

    assert result["id"] == "payout-test"
    assert calls[0][0] == "/v1/payouts"
    assert calls[0][1]["amount"] == "1.25"
    assert calls[0][1]["amountType"] == "crypto"
    assert calls[0][1]["assetCode"] == "USDT.BEP20"
    assert calls[0][1]["destinationAddress"] == "0x" + "c" * 40
    assert calls[0][1]["merchantReference"] == "withdrawal-test"
    assert calls[0][1]["feeBearer"] == "merchant"
    assert calls[0][2] == "payout-withdrawal-test"


def test_izichange_withdrawal_assets_use_active_merchant_assets_only(monkeypatch):
    from types import SimpleNamespace

    monkeypatch.setattr(izichange, "API_KEY", "test-only")
    monkeypatch.setattr(izichange, "feature_enabled", AsyncMock(return_value=True))
    response = SimpleNamespace(
        status_code=200,
        json=lambda: {"data": [
            {"assetCode": "USDT.BEP20", "coinCode": "USDT", "network": "BEP20", "isActive": True},
            {"assetCode": "USDT.ERC20", "coinCode": "USDT", "network": "ERC20", "isActive": False},
        ]},
    )
    get = AsyncMock(return_value=response)
    monkeypatch.setattr(izichange, "_api_get", get)

    assets = run(izichange.withdrawal_assets(None))

    assert [item["asset_code"] for item in assets] == ["USDT.BEP20"]
    assert assets[0]["network"] == "BEP20"
    get.assert_awaited_once_with("/v1/merchant-assets")


def test_izichange_uncertain_payout_can_be_found_by_reference_with_get_only(monkeypatch):
    from types import SimpleNamespace

    response = SimpleNamespace(
        status_code=200,
        json=lambda: {"data": [{
            "id": "payout-lookup",
            "merchantReference": {"reference": "withdrawal-lookup"},
            "status": "pending",
        }]},
    )
    get = AsyncMock(return_value=response)
    monkeypatch.setattr(izichange, "_api_get", get)

    payout = run(izichange.get_payout_by_reference("withdrawal-lookup"))

    assert payout["id"] == "payout-lookup"
    assert payout["status"] == "pending"
    get.assert_awaited_once_with(
        "/v1/payouts?payoutType=crypto&merchantReference=withdrawal-lookup",
    )


def test_user_withdrawal_history_does_not_expose_provider_names():
    import server

    db = _db()
    run(db.withdrawals.insert_one({
        "id": "mobile-wd", "user_id": "member", "amount": 1000,
        "method": "mobile", "status": "pending", "gateway": "moneyfusion",
        "provider_name": "MoneyFusion", "created_at": datetime.now(timezone.utc),
    }))
    run(db.withdrawals.insert_one({
        "id": "crypto-wd", "user_id": "member", "amount": 1.25, "fee": 0.02,
        "net_payout": 1.23, "method": "crypto", "asset_code": "USDT.BEP20",
        "status": "unknown", "gateway": "izichange", "provider_name": "IziChange",
        "created_at": datetime.now(timezone.utc),
    }))
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(db=db)))

    history = run(server.my_withdrawals(request, {"id": "member"}))
    transactions = run(server._build_transaction_history(db, "member"))
    crypto_transaction = next(item for item in transactions if item.get("ref") == "crypto-wd")
    mobile_transaction = next(item for item in transactions if item.get("ref") == "mobile-wd")

    assert len(history) == 2
    mobile_history = next(item for item in history if item["id"] == "mobile-wd")
    assert "gateway" not in mobile_history
    assert "provider_name" not in mobile_history
    assert "MoneyFusion" not in repr(history)
    assert "IziChange" not in repr(history)
    assert mobile_transaction["label"] == "Retrait des ventes"
    assert crypto_transaction["currency"] == "USDT.BEP20"
    assert crypto_transaction["label"] == "Retrait crypto"
    assert crypto_transaction["amount"] == 1.25
    assert crypto_transaction["net"] == 1.23
    assert crypto_transaction["meta"]["withdrawal_type"] == "crypto"


def test_biztranspay_nested_error_code_is_preserved():
    assert biztranspay._btp_error_code({
        "detail": {"code": 1001, "message": "Operator unavailable"},
    }) == "1001"


def test_admin_withdrawal_actions_keep_the_selected_status_tab():
    root = Path(__file__).resolve().parents[2]
    source = (root / "frontend" / "src" / "adminScreens" / "AdminHome.tsx").read_text()
    assert "autoSwitchTo" not in source
    assert 'w.status === "failed"' in source
    assert 'w.gateway === "moneyfusion"' in source
