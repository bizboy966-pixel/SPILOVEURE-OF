from types import SimpleNamespace
import sys

import pytest
from fastapi import HTTPException
from mongomock_motor import AsyncMongoMockClient

import ads
from special_tasks import (
    TaskComplete,
    _review_worker_completion,
    complete_task,
    my_special_task_earnings,
)


def _request(db):
    return SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(db=db)))


async def _verified_screenshot(**_kwargs):
    return {"verified": True, "confidence": 0.98, "reason": "preuve lisible"}


async def _pending_screenshot(**_kwargs):
    return {"verified": False, "confidence": 0.2, "reason": "lecture incertaine"}


def _use_verifier(monkeypatch, verifier):
    monkeypatch.setitem(
        sys.modules,
        "task_verification",
        SimpleNamespace(verify_screenshot=verifier),
    )


def _user(user_id, *, status="pending", max_level=0):
    return {
        "id": user_id, "username": user_id, "role": "user",
        "status": status, "max_level": max_level, "country": "TG",
    }


async def _task(db, task_id, *, target=2):
    await db.special_tasks.insert_one({
        "id": task_id, "user_id": "creator", "status": "active",
        "action_type": "like", "network": "instagram", "link": "https://example.test/post",
        "reward_per_action": 25, "quantity_completed": 0, "quantity_target": target,
    })


@pytest.mark.asyncio
async def test_pending_special_task_proof_waits_for_admin_and_then_credits_once(monkeypatch):
    db = AsyncMongoMockClient().spiloveure
    pending = _user("pending-worker")
    await db.users.insert_one({**pending, "balance_profit": 100, "balance_tracking_version": 1,
                               "balance_tracking_unclassified": 100, "balance_tracking_referral": 0,
                               "balance_tracking_tasks": 0, "balance_tracking_promoter_salary": 0})
    await _task(db, "task-pending", target=2)
    _use_verifier(monkeypatch, _pending_screenshot)

    submitted = await complete_task(
        "task-pending", TaskComplete(proof_url="/api/uploads/proof.jpg"),
        _request(db), pending,
    )
    completion = await db.special_task_completions.find_one({"task_id": "task-pending"})
    user_after_submission = await db.users.find_one({"id": pending["id"]})

    assert submitted["status"] == "pending_admin_review"
    assert submitted["review_required"] is True
    assert submitted["credited"] == 0
    assert completion["status"] == "pending_admin_review"
    assert completion["proof_url"] == "/api/uploads/proof.jpg"
    assert user_after_submission["balance_profit"] == 100
    assert await db.commissions.count_documents({"kind": "special_task_reward"}) == 0

    history = await my_special_task_earnings(_request(db), pending)
    assert history["total_earned"] == 0
    assert history["items"][0]["status"] == "pending_admin_review"
    assert history["items"][0]["amount"] == 25

    admin = {"id": "admin-1", "role": "admin"}
    approved = await _review_worker_completion(db, completion["id"], "approve", admin)
    user_after_approval = await db.users.find_one({"id": pending["id"]})
    history_after_approval = await my_special_task_earnings(_request(db), pending)

    assert approved["status"] == "approved"
    assert user_after_approval["balance_profit"] == 125
    assert await db.commissions.count_documents({
        "kind": "special_task_reward", "meta.completion_id": completion["id"],
    }) == 1
    assert history_after_approval["total_earned"] == 25
    assert history_after_approval["items"][0]["credited"] == 25
    with pytest.raises(HTTPException) as error:
        await _review_worker_completion(db, completion["id"], "approve", admin)
    assert error.value.status_code == 409
    assert (await db.users.find_one({"id": pending["id"]}))["balance_profit"] == 125


@pytest.mark.asyncio
async def test_pending_task_rejection_releases_slot_without_credit(monkeypatch):
    db = AsyncMongoMockClient().spiloveure
    pending = _user("rejected-worker")
    await db.users.insert_one({**pending, "balance_profit": 0})
    await _task(db, "task-rejected", target=1)
    _use_verifier(monkeypatch, _verified_screenshot)

    submitted = await complete_task(
        "task-rejected", TaskComplete(proof_url="/api/uploads/proof.png"),
        _request(db), pending,
    )
    completion = await db.special_task_completions.find_one({"task_id": "task-rejected"})
    assert submitted["status"] == "pending_admin_review"
    assert (await db.special_tasks.find_one({"id": "task-rejected"}))["status"] == "completed"

    rejected = await _review_worker_completion(
        db, completion["id"], "reject", {"id": "admin-1", "role": "admin"},
    )
    task = await db.special_tasks.find_one({"id": "task-rejected"})
    user = await db.users.find_one({"id": pending["id"]})
    assert rejected["status"] == "rejected"
    assert task["status"] == "active"
    assert task["quantity_completed"] == 0
    assert user["balance_profit"] == 0
    assert await db.commissions.count_documents({"kind": "special_task_reward"}) == 0


@pytest.mark.asyncio
async def test_active_special_task_keeps_existing_immediate_credit(monkeypatch):
    db = AsyncMongoMockClient().spiloveure
    active = _user("active-worker", status="active", max_level=1)
    await db.users.insert_one({**active, "balance_profit": 50, "balance_tracking_version": 1,
                               "balance_tracking_unclassified": 50, "balance_tracking_referral": 0,
                               "balance_tracking_tasks": 0, "balance_tracking_promoter_salary": 0})
    await _task(db, "task-active")
    _use_verifier(monkeypatch, _verified_screenshot)

    result = await complete_task(
        "task-active", TaskComplete(proof_url="/api/uploads/active-proof.png"),
        _request(db), active,
    )
    assert result["status"] == "approved"
    assert result["review_required"] is False
    assert result["credited"] == 25
    assert (await db.users.find_one({"id": active["id"]}))["balance_profit"] == 75
    assert await db.commissions.count_documents({"kind": "special_task_reward"}) == 1


@pytest.mark.asyncio
async def test_pending_ad_likes_and_comments_work_without_reward(monkeypatch):
    db = AsyncMongoMockClient().spiloveure
    await db.ads.insert_one({
        "id": "ad-1", "user_id": "creator", "status": "published",
        "target_countries": ["TG"], "likes": [], "comments": [],
    })
    pending = _user("pending-reactor")

    async def should_not_credit(*_args, **_kwargs):
        raise AssertionError("pending engagement must never call the reward service")

    monkeypatch.setattr(ads, "_credit_reactor", should_not_credit)
    request = _request(db)
    liked = await ads.toggle_like("ad-1", request, pending)
    commented = await ads.add_comment(
        "ad-1", ads.AdComment(text="A useful comment for this campaign"),
        request, pending,
    )

    assert liked["liked"] is True
    assert liked["reward"] is None
    assert commented["reward"] is None
    saved_ad = await db.ads.find_one({"id": "ad-1"})
    assert pending["id"] in saved_ad["likes"]
    assert len(saved_ad["comments"]) == 1


@pytest.mark.asyncio
async def test_active_ad_engagement_keeps_reward_service(monkeypatch):
    db = AsyncMongoMockClient().spiloveure
    await db.ads.insert_one({
        "id": "ad-active", "user_id": "creator", "status": "published",
        "target_countries": ["TG"], "likes": [], "comments": [],
    })

    async def reward(*_args, **_kwargs):
        return 17

    monkeypatch.setattr(ads, "_credit_reactor", reward)
    result = await ads.toggle_like("ad-active", _request(db), _user("active-reactor", status="active", max_level=1))
    assert result["reward"] == 17
