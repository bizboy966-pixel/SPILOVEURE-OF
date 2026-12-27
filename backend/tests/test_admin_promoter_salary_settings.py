from __future__ import annotations

import sys
from pathlib import Path
from types import SimpleNamespace

import pytest
from mongomock_motor import AsyncMongoMockClient
from pydantic import ValidationError

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import server


def _request(db):
    return SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(db=db)))


def test_salary_settings_write_requires_sensitive_admin_verification():
    route = next(
        route for route in server.admin_router.routes
        if route.path == "/admin/settings/promoter-salary" and "PUT" in route.methods
    )
    assert any(
        dependency.call.__name__ == "require_admin_operation"
        for dependency in route.dependant.dependencies
    )


@pytest.mark.asyncio
async def test_admin_can_read_and_update_salary_rules(monkeypatch):
    db = AsyncMongoMockClient(tz_aware=True).admin_promoter_salary_settings_test
    request = _request(db)
    admin = {"id": "admin-1", "username": "admin"}
    audit_events = []

    async def record_change(*args, **kwargs):
        audit_events.append((args, kwargs))

    monkeypatch.setattr(server, "record_admin_operation_change", record_change)

    defaults = await server.admin_get_promoter_salary_settings(request)
    assert defaults["unit_amount_xof"] == 150
    assert defaults["minimum_referrals"] == 10

    result = await server.admin_update_promoter_salary_settings(
        server.AdminPromoterSalarySettingsUpdate(
            unit_amount_xof=225,
            minimum_referrals=12,
        ),
        request,
        admin,
    )
    persisted = await server.admin_get_promoter_salary_settings(request)

    assert result["unit_amount_xof"] == 225
    assert result["minimum_referrals"] == 12
    assert persisted["unit_amount_xof"] == 225
    assert persisted["minimum_referrals"] == 12
    assert persisted["updated_by"] == "admin"
    assert audit_events[0][0][2:] == (
        "promoter_salary_settings_updated",
        "promoter_salary",
    )


def test_salary_settings_reject_invalid_money_or_referral_limits():
    with pytest.raises(ValidationError):
        server.AdminPromoterSalarySettingsUpdate(
            unit_amount_xof=0,
            minimum_referrals=10,
        )
    with pytest.raises(ValidationError):
        server.AdminPromoterSalarySettingsUpdate(
            unit_amount_xof=150,
            minimum_referrals=0,
        )
