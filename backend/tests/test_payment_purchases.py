import pytest
from fastapi import HTTPException
from mongomock_motor import AsyncMongoMockClient

from payment_purchases import (
    _ensure_pending_campaign_purchase_allowed,
    complete_paid_purchase,
)
from auth import get_current_user, require_active_user
from ads import public as ads_router
from special_tasks import public as special_tasks_router


def _route_dependencies(router, path: str, method: str):
    route = next(
        route for route in router.routes
        if getattr(route, "path", None) == path and method in getattr(route, "methods", set())
    )
    return {dependency.call for dependency in route.dependant.dependencies}


def test_pending_campaigns_and_ad_comments_are_accessible_before_activation():
    assert get_current_user in _route_dependencies(ads_router, "/api/ads", "POST")
    assert get_current_user in _route_dependencies(ads_router, "/api/ads/{ad_id}/publish", "POST")
    assert get_current_user in _route_dependencies(special_tasks_router, "/api/special-tasks", "POST")
    assert get_current_user in _route_dependencies(
        special_tasks_router, "/api/special-tasks/{task_id}/publish", "POST",
    )
    assert get_current_user in _route_dependencies(
        ads_router, "/api/ads/{ad_id}/comment", "POST",
    )
    assert get_current_user in _route_dependencies(
        ads_router, "/api/ads/{ad_id}/comment/reply", "POST",
    )
    assert require_active_user in _route_dependencies(
        ads_router, "/api/ads/{ad_id}/confirm-payment", "POST",
    )


@pytest.mark.asyncio
async def test_direct_jackpot_payment_registers_once():
    db = AsyncMongoMockClient().spiloveure
    await db.lottery_draws.insert_one({
        "id": "draw-1", "name": "Test Jackpot", "status": "open",
        "entry_amount": 2650, "participants_count": 0, "pending_payment_count": 1,
    })
    await db.lottery_participants.insert_one({
        "id": "entry-1", "draw_id": "draw-1", "user_id": "user-1",
        "status": "pending_payment", "paid_amount": 2650,
    })
    payment = {
        "reference": "pay-1", "kind": "lottery_entry", "draw_id": "draw-1",
        "user_id": "user-1", "provider": "ashtecpay",
        "base_amount_xof": 2650,
    }

    first = await complete_paid_purchase(db, payment, source="ashtecpay")
    second = await complete_paid_purchase(db, payment, source="ashtecpay")

    participant = await db.lottery_participants.find_one({"id": "entry-1"})
    draw = await db.lottery_draws.find_one({"id": "draw-1"})
    assert first["registered"] is True
    assert second["already_registered"] is True
    assert participant["status"] == "joined"
    assert draw["participants_count"] == 1
    assert draw["pending_payment_count"] == 0
    assert await db.commissions.count_documents({"payment_reference": "pay-1"}) == 1


@pytest.mark.asyncio
async def test_paid_ticket_for_closed_draw_is_flagged_for_manual_refund():
    db = AsyncMongoMockClient().spiloveure
    await db.lottery_draws.insert_one({
        "id": "draw-2", "name": "Closed Jackpot", "status": "running",
        "entry_amount": 2650, "pending_payment_count": 1,
    })
    await db.lottery_participants.insert_one({
        "id": "entry-2", "draw_id": "draw-2", "user_id": "user-2",
        "status": "pending_payment",
    })
    await db.payments.insert_one({"reference": "pay-2", "status": "paid"})

    result = await complete_paid_purchase(db, {
        "reference": "pay-2", "kind": "lottery_entry", "draw_id": "draw-2",
        "user_id": "user-2", "base_amount_xof": 2650,
    }, source="test")

    payment = await db.payments.find_one({"reference": "pay-2"})
    participant = await db.lottery_participants.find_one({"id": "entry-2"})
    assert result["manual_refund_required"] is True
    assert payment["status"] == "refund_required"
    assert participant["status"] == "refund_required"


def test_pending_users_can_pay_campaigns_but_not_other_purchases():
    pending = {"id": "pending-1", "status": "pending", "max_level": 0, "role": "user"}

    _ensure_pending_campaign_purchase_allowed(pending, "ads")
    _ensure_pending_campaign_purchase_allowed(pending, "special_task")

    with pytest.raises(HTTPException) as error:
        _ensure_pending_campaign_purchase_allowed(pending, "lottery_entry")
    assert error.value.status_code == 403
    assert error.value.detail == "ACTIVATION_REQUIRED"


def test_activated_users_and_admins_keep_existing_purchase_access():
    _ensure_pending_campaign_purchase_allowed(
        {"id": "active-1", "status": "active", "max_level": 1, "role": "user"},
        "lottery_entry",
    )
    _ensure_pending_campaign_purchase_allowed(
        {"id": "admin-1", "status": "pending", "max_level": 0, "role": "admin"},
        "lottery_entry",
    )
