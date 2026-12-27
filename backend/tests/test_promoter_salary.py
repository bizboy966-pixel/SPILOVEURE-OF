from __future__ import annotations

import asyncio
from datetime import datetime, timezone

import pytest
import pytest_asyncio
from fastapi import HTTPException
from mongomock_motor import AsyncMongoMockClient

import matrix
import promoter_salary
import push_helper


@pytest.fixture
def no_push(monkeypatch):
    async def push(*_args, **_kwargs):
        return {}
    monkeypatch.setattr(push_helper, "push_to_user", push)


@pytest_asyncio.fixture
async def db():
    database = AsyncMongoMockClient().promoter_salary_test
    await promoter_salary.initialize_indexes(database)
    return database


def person(uid: str, sponsor: str | None = None, *, level: int = 1, balance: int = 0):
    return {
        "id": uid,
        "username": uid,
        "sponsor_id": sponsor,
        "max_level": level,
        "status": "active" if level else "pending",
        "balance_profit": balance,
    }


async def add_paid_member(db, uid: str, sponsor_id: str, *, at: datetime | None = None):
    await db.users.insert_one(person(uid, sponsor_id, level=0))
    await db.payments.insert_one({
        "id": f"payment-{uid}",
        "reference": f"payment-ref-{uid}",
        "user_id": uid,
        "level": 1,
        "status": "paid",
        "created_at": at or datetime.now(timezone.utc),
    })


async def add_salary_sale(db, promoter_id: str, member_id: str, at: datetime):
    await db.users.insert_one(person(member_id, promoter_id, level=1))
    await db.payments.insert_one({
        "id": f"payment-{member_id}",
        "reference": f"payment-ref-{member_id}",
        "user_id": member_id,
        "level": 1,
        "status": "paid",
        "created_at": at,
    })
    return await promoter_salary.record_paid_level1_sale(
        db,
        member_id,
        "admin_validate",
        promoter_id=promoter_id,
        enabled_at_sale=True,
        sale_at=at,
    )


@pytest.mark.asyncio
async def test_activation_and_disable_preserve_commissions_and_stop_new_salary(db, no_push):
    await db.users.insert_one(person("promoter", level=1))
    admin = {"id": "admin-1", "username": "admin"}
    await promoter_salary.set_program_enabled(db, "promoter", True, admin)

    await add_paid_member(db, "first", "promoter")
    await matrix.activate_level(db, "first", 1, source="admin_validate")
    assert await db.promoter_salary_sales.count_documents({"promoter_user_id": "promoter"}) == 1

    await promoter_salary.set_program_enabled(db, "promoter", False, admin)
    await add_paid_member(db, "second", "promoter")
    await matrix.activate_level(db, "second", 1, source="admin_validate")
    await promoter_salary.set_program_enabled(db, "promoter", True, admin)
    # Retrying an old activation after re-enabling must use its saved
    # disabled-at-sale snapshot rather than creating retroactive salary.
    await matrix.activate_level(db, "second", 1, source="admin_validate")
    await promoter_salary.set_program_enabled(db, "promoter", False, admin)

    salary_sales = await db.promoter_salary_sales.find({"promoter_user_id": "promoter"}).to_list(None)
    commissions = await db.commissions.find({"user_id": "promoter"}).to_list(None)
    promoter = await db.users.find_one({"id": "promoter"})
    events = await db.promoter_salary_events.find({"user_id": "promoter"}).sort("changed_at", 1).to_list(None)
    assert [sale["sale_user_id"] for sale in salary_sales] == ["first"]
    assert len(commissions) == 2
    assert sum(row["amount"] for row in commissions) == 2400
    assert promoter["balance_profit"] == 2400
    assert promoter["promoter_salary_enabled"] is False
    assert promoter["promoter_salary_enabled_at"] is not None
    assert promoter["promoter_salary_disabled_at"] is not None
    assert promoter["promoter_salary_disabled_by"] == "admin"
    assert [event["enabled"] for event in events] == [True, False, True, False]


@pytest.mark.asyncio
async def test_free_admin_activation_never_creates_salary_but_keeps_commission(db, no_push):
    await db.users.insert_one(person("promoter", level=1))
    await promoter_salary.set_program_enabled(
        db, "promoter", True, {"id": "admin-1", "username": "admin"},
    )
    await db.users.insert_one(person("free-member", "promoter", level=0))

    await matrix.activate_level(db, "free-member", 1, source="admin_manual")

    assert await db.promoter_salary_sales.count_documents({}) == 0
    commission = await db.commissions.find_one({"user_id": "promoter"})
    assert commission["amount"] == 1200


@pytest.mark.asyncio
async def test_twenty_eligible_activations_calculate_to_3000_fcfa(db, monkeypatch):
    await db.users.insert_one(person("promoter", level=1))
    await promoter_salary.set_program_enabled(
        db, "promoter", True, {"id": "admin-1", "username": "admin"},
    )
    fixed_now = datetime(2026, 4, 10, 12, tzinfo=timezone.utc)
    monkeypatch.setattr(promoter_salary, "_now", lambda: fixed_now)
    for number in range(20):
        await add_salary_sale(db, "promoter", f"member-{number}", fixed_now)

    result = await promoter_salary.overview(db, "promoter", now=fixed_now)
    assert result["current_period"]["sales_count"] == 20
    assert result["current_period"]["amount"] == 3000
    assert result["current_period"]["status"] == "current"
    assert result["unit_amount"] == 150
    with pytest.raises(HTTPException) as error:
        await promoter_salary.verify_period(db, "promoter", "2026-04")
    assert error.value.status_code == 409


@pytest.mark.asyncio
async def test_months_remain_available_and_concurrent_verification_credits_once(db, monkeypatch):
    await db.users.insert_one(person("promoter", level=1, balance=500))
    await promoter_salary.set_program_enabled(
        db, "promoter", True, {"id": "admin-1", "username": "admin"},
    )
    await db.app_settings.update_one(
        {"_id": "promoter_salary"},
        {"$set": {"minimum_referrals": 1}},
        upsert=True,
    )
    april_now = datetime(2026, 4, 2, 12, tzinfo=timezone.utc)
    monkeypatch.setattr(promoter_salary, "_now", lambda: april_now)
    await add_salary_sale(db, "promoter", "march-member-a", datetime(2026, 3, 10, tzinfo=timezone.utc))
    await add_salary_sale(db, "promoter", "march-member-b", datetime(2026, 3, 15, tzinfo=timezone.utc))
    await add_salary_sale(db, "promoter", "october-member", datetime(2025, 10, 8, tzinfo=timezone.utc))
    await add_salary_sale(db, "promoter", "november-member", datetime(2025, 11, 8, tzinfo=timezone.utc))

    summary = await promoter_salary.overview(db, "promoter", now=april_now)
    periods = {item["period_key"]: item for item in summary["periods"]}
    assert periods["2026-03"]["sales_count"] == 2
    assert periods["2026-03"]["amount"] == 300
    assert periods["2026-03"]["can_verify"] is True
    assert periods["2026-04"]["status"] == "current"
    assert "2025-10" not in periods
    assert "2025-11" not in periods
    history = await promoter_salary.salary_history(db, "promoter", limit=12)
    archived = {item["period_key"]: item for item in history["items"]}
    assert archived["2025-10"]["can_verify"] is True
    assert archived["2025-11"]["can_verify"] is True
    assert [item["period_key"] for item in summary["periods"]] == [
        "2026-04", "2026-03", "2026-02", "2026-01",
    ]

    results = await asyncio.gather(
        promoter_salary.verify_period(db, "promoter", "2026-03"),
        promoter_salary.verify_period(db, "promoter", "2026-03"),
        return_exceptions=True,
    )
    assert any(isinstance(result, dict) and result.get("paid") for result in results)
    wallet = await db.users.find_one({"id": "promoter"})
    paid_period = await db.promoter_salary_periods.find_one(
        {"user_id": "promoter", "period_key": "2026-03"},
    )
    assert wallet["balance_profit"] == 800
    assert wallet["balance_tracking_promoter_salary"] == 300
    assert wallet["promoter_salary_paid_periods"] == ["2026-03"]
    assert paid_period["status"] == "paid"
    assert paid_period["sales_count"] == 2
    assert paid_period["amount"] == 300
    assert paid_period["transaction_ref"].startswith("SAL-202603-")

    repeated = await promoter_salary.verify_period(db, "promoter", "2026-03")
    monkeypatch.setattr(
        promoter_salary,
        "_now",
        lambda: datetime(2027, 1, 2, 12, tzinfo=timezone.utc),
    )
    history = await promoter_salary.salary_history(db, "promoter", limit=12)
    assert repeated["already_paid"] is True
    archived = {item["period_key"]: item for item in history["items"]}
    assert archived["2026-03"]["amount"] == 300
    assert archived["2026-03"]["status"] == "paid"
    older_history = await promoter_salary.salary_history(
        db, "promoter", before=history["next_before"], limit=12,
    )
    older_archived = {item["period_key"]: item for item in older_history["items"]}
    assert older_archived["2025-10"]["can_verify"] is True
    assert older_archived["2025-11"]["can_verify"] is True


@pytest.mark.asyncio
async def test_sales_are_isolated_by_promoter_and_refunds_are_excluded(db, monkeypatch):
    await db.users.insert_many([
        person("promoter-a", level=1),
        person("promoter-b", level=1),
    ])
    await promoter_salary.set_program_enabled(
        db, "promoter-a", True, {"id": "admin-1", "username": "admin"},
    )
    await promoter_salary.set_program_enabled(
        db, "promoter-b", True, {"id": "admin-1", "username": "admin"},
    )
    when = datetime(2026, 2, 5, 12, tzinfo=timezone.utc)
    await add_salary_sale(db, "promoter-a", "member-a", when)
    await add_salary_sale(db, "promoter-b", "member-b", when)
    await db.payments.update_one(
        {"reference": "payment-ref-member-a"}, {"$set": {"status": "refunded"}},
    )

    summary_a = await promoter_salary.overview(db, "promoter-a", now=when)
    details_a = await promoter_salary.period_sales(db, "promoter-a", "2026-02")
    details_b = await promoter_salary.period_sales(db, "promoter-b", "2026-02")
    assert summary_a["current_period"]["sales_count"] == 0
    assert details_a["items"] == []
    assert [sale["reference"] for sale in details_b["items"]] == ["payment-ref-member-b"]

    await db.users.update_one({"id": "promoter-b"}, {"$set": {"promoter_salary_enabled": False}})
    with pytest.raises(HTTPException) as error:
        await promoter_salary.overview(db, "promoter-b", now=when)
    assert error.value.status_code == 403


@pytest.mark.asyncio
async def test_monthly_minimum_gates_salary_and_then_counts_all_paid_sales(db, monkeypatch):
    await db.users.insert_one(person("promoter", level=1))
    await promoter_salary.set_program_enabled(
        db, "promoter", True, {"id": "admin-1", "username": "admin"},
    )
    await db.app_settings.update_one(
        {"_id": "promoter_salary"},
        {"$set": {"unit_amount_xof": 275, "minimum_referrals": 10}},
        upsert=True,
    )
    april_now = datetime(2026, 4, 15, 12, tzinfo=timezone.utc)
    monkeypatch.setattr(promoter_salary, "_now", lambda: april_now)

    for number in range(9):
        await add_salary_sale(db, "promoter", f"member-{number}", april_now)

    before_threshold = await promoter_salary.overview(db, "promoter", now=april_now)
    april = next(period for period in before_threshold["periods"] if period["period_key"] == "2026-04")
    assert april["sales_count"] == 9
    assert april["minimum_referrals"] == 10
    assert april["amount"] == 0
    assert april["eligible"] is False
    assert april["can_verify"] is False

    await add_salary_sale(db, "promoter", "member-9", april_now)
    after_threshold = await promoter_salary.overview(db, "promoter", now=april_now)
    april = next(period for period in after_threshold["periods"] if period["period_key"] == "2026-04")
    assert april["sales_count"] == 10
    assert april["amount"] == 2750
    assert april["eligible"] is True

    may_now = datetime(2026, 5, 1, 0, 0, tzinfo=timezone.utc)
    monkeypatch.setattr(promoter_salary, "_now", lambda: may_now)
    result = await promoter_salary.verify_period(db, "promoter", "2026-04")
    assert result["sales_count"] == 10
    assert result["amount"] == 2750
    paid = await db.promoter_salary_periods.find_one(
        {"user_id": "promoter", "period_key": "2026-04"},
    )
    assert paid["unit_amount_xof"] == 275
    assert paid["minimum_referrals"] == 10


@pytest.mark.asyncio
async def test_month_closes_at_lome_midnight_and_below_minimum_cannot_verify(db, monkeypatch):
    await db.users.insert_one(person("promoter", level=1))
    await promoter_salary.set_program_enabled(
        db, "promoter", True, {"id": "admin-1", "username": "admin"},
    )
    await db.app_settings.update_one(
        {"_id": "promoter_salary"},
        {"$set": {"minimum_referrals": 2}},
        upsert=True,
    )
    april_now = datetime(2026, 4, 30, 23, 59, 59, 200_000, tzinfo=timezone.utc)
    monkeypatch.setattr(promoter_salary, "_now", lambda: april_now)
    await add_salary_sale(db, "promoter", "member-0", april_now)

    summary = await promoter_salary.overview(db, "promoter", now=april_now)
    assert summary["current_period"]["period_key"] == "2026-04"
    assert summary["month_closes_at"] == datetime(2026, 5, 1, tzinfo=timezone.utc)
    assert summary["seconds_until_close"] == 1

    may_now = datetime(2026, 5, 1, 0, 0, tzinfo=timezone.utc)
    monkeypatch.setattr(promoter_salary, "_now", lambda: may_now)
    with pytest.raises(HTTPException) as error:
        await promoter_salary.verify_period(db, "promoter", "2026-04")
    assert error.value.status_code == 400
    assert "minimum requis 2" in error.value.detail
    closed_summary = await promoter_salary.overview(db, "promoter", now=may_now)
    april = next(period for period in closed_summary["periods"] if period["period_key"] == "2026-04")
    assert april["status"] == "not_eligible"
    assert april["can_verify"] is False


@pytest.mark.asyncio
async def test_salary_defaults_to_ten_direct_referrals_and_150_xof(db):
    settings = await promoter_salary.get_program_settings(db)
    assert settings["minimum_referrals"] == 10
    assert settings["unit_amount_xof"] == 150


@pytest.mark.asyncio
async def test_salary_history_paginates_old_years_and_excludes_current_year(db, monkeypatch):
    await db.users.insert_one({
        **person("promoter", level=1),
        "promoter_salary_enabled": True,
    })
    monkeypatch.setattr(
        promoter_salary,
        "_now",
        lambda: datetime(2027, 4, 2, 12, tzinfo=timezone.utc),
    )
    historical_keys = [
        f"2025-{month:02d}" for month in range(1, 13)
    ] + ["2026-01"]
    await db.promoter_salary_periods.insert_many([
        {
            "user_id": "promoter",
            "period_key": key,
            "status": "paid",
            "sales_count": 1,
            "amount": 150,
            "unit_amount_xof": 150,
            "minimum_referrals": 1,
        }
        for key in historical_keys
    ] + [{
        "user_id": "promoter",
        "period_key": "2027-03",
        "status": "paid",
        "sales_count": 10,
        "amount": 1500,
        "unit_amount_xof": 150,
        "minimum_referrals": 10,
    }])

    first = await promoter_salary.salary_history(db, "promoter", limit=12)
    second = await promoter_salary.salary_history(
        db, "promoter", before=first["next_before"], limit=12,
    )

    assert len(first["items"]) == 12
    assert first["has_more"] is True
    assert first["next_before"] == "2026-01"
    assert [item["period_key"] for item in second["items"]] == [
        f"2025-{month:02d}" for month in range(12, 0, -1)
    ]
    assert second["has_more"] is False
