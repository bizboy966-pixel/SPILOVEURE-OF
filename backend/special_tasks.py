"""Special Tasks module — paid micro-tasks (like, view, subscribe, share, comment, join).

Flow (2026-07-24):
    1. User picks an action type (video/subscribe/share/like/comment/group) + network + link.
    2. Sets audience (countries, age, gender).
    3. Picks quantity → server computes price = price_per_action × quantity.
    4. Payment is confirmed by a supported payment webhook.
    5. Paid task enters pending_admin_review; admin or the linked Telegram group
       approves it before it becomes active. Rejections are flagged for manual
       refund review; no automatic refund is issued.
    6. Feed shows only active tasks (quantity_completed < quantity_target).
    7. Active users receive the verified reward; unactivated users submit proof
       for admin review before any reward is credited.
    8. When quantity_completed == quantity_target → status=completed, task disappears.
    9. Task remains in DB for history.

Admin config (collection `special_tasks_config` singleton):
    - action_types: dict mapping "video"|"subscribe"|"share"|"like"|"comment"|"group"
      → { enabled, price_per_action (creator pays), reward_per_action (user earns), min_qty, max_qty }
"""
from __future__ import annotations
import uuid
from datetime import datetime, timezone
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from auth import get_current_user, require_admin
from admin_two_factor import require_admin_operation, record_admin_operation_change
from feature_flags import is_enabled as feature_enabled
from finance_tracking import (
    BUCKET_FIELDS,
    credit_profit_balance,
    ensure_user_tracking,
)


public = APIRouter(prefix="/api", tags=["special_tasks"])
admin = APIRouter(prefix="/api/admin", tags=["special_tasks_admin"], dependencies=[Depends(require_admin)])


ACTION_TYPES = ["video", "subscribe", "share", "like", "comment", "group"]
NETWORKS_STANDARD = ["tiktok", "facebook", "instagram", "youtube"]
NETWORKS_GROUP = ["whatsapp", "telegram"]


class TaskCreate(BaseModel):
    action_type: str = Field(..., pattern="^(video|subscribe|share|like|comment|group)$")
    network: str = Field(..., pattern="^(tiktok|facebook|instagram|youtube|whatsapp|telegram)$")
    link: str = Field(..., min_length=5, max_length=500)
    description: str = Field(default="", max_length=500)


class TaskAudience(BaseModel):
    target_countries: List[str] = Field(..., min_length=1)
    target_age_min: int = Field(..., ge=13, le=99)
    target_age_max: int = Field(..., ge=13, le=99)
    target_gender: str = Field(..., pattern="^(male|female|both)$")


class TaskQuantity(BaseModel):
    quantity: int = Field(..., ge=1)


class TaskComplete(BaseModel):
    proof_url: str = Field(..., min_length=5, max_length=500,
                           description="URL of the screenshot uploaded via /api/user/uploads")


class ActionTypeConfig(BaseModel):
    """Admin config for a single action type.

    The admin can supply EITHER `price_per_action` (canonical, matches the
    new UX: "quel coût pour une vue ?") OR the legacy `reward_per_action`
    (what the user earns). The server derives whichever is missing from
    the global distribution_percentage.
    """
    enabled: bool = True
    price_per_action: float | None = Field(default=None, ge=0)   # creator's cost
    reward_per_action: float | None = Field(default=None, ge=0)  # user's earning
    min_qty: int = Field(default=10, ge=1)
    max_qty: int = Field(default=10000, ge=1)


class ConfigUpdate(BaseModel):
    action_types: dict
    # % of what the creator pays that is distributed to workers.
    # (100 - this) stays with the platform. Range: 1..100.
    distribution_percentage: float = Field(default=70.0, ge=1, le=100)
    # `platform_percentage` is derived (100 - distribution_percentage) but we
    # accept it as an optional input for admin-UI convenience — if both are
    # sent and they don't sum to 100 we favour `distribution_percentage`.
    platform_percentage: float | None = Field(default=None, ge=0, le=99)


def _serialize(doc: dict) -> dict:
    out = {k: v for k, v in doc.items() if k != "_id"}
    for k in (
        "created_at", "updated_at", "payment_confirmed_at", "activated_at",
        "completed_at", "at", "reviewed_at", "credited_at",
    ):
        v = out.get(k)
        if isinstance(v, datetime):
            out[k] = v.astimezone(timezone.utc).isoformat()
    return out


def _is_unactivated_user(user: dict) -> bool:
    """Match the dashboard's pending state; admins and activated accounts are excluded."""
    if user.get("role") == "admin":
        return False
    try:
        level = int(user.get("max_level") or 0)
    except (TypeError, ValueError):
        level = 0
    return user.get("status") == "pending" and level == 0


async def _get_config(db) -> dict:
    doc = await db.special_tasks_config.find_one({"key": "singleton"}) or {}
    pct = float(doc.get("distribution_percentage") or 70.0)
    platform_pct = round(100.0 - pct, 2)
    action_types = doc.get("action_types") or {}
    enriched = {}
    for at, cfg in action_types.items():
        # Support both legacy (`reward_per_action`) and new (`price_per_action`)
        # inputs. Whichever is present drives the computation of the other,
        # driven by the global distribution %.
        price = cfg.get("price_per_action")
        reward = cfg.get("reward_per_action")
        try:
            price = float(price) if price is not None else None
            reward = float(reward) if reward is not None else None
        except Exception:
            price, reward = None, None
        if price is not None and price > 0:
            derived_reward = round(price * pct / 100.0, 2)
        elif reward is not None and reward > 0 and pct > 0:
            price = round(reward / (pct / 100.0), 2)
            derived_reward = reward
        else:
            price = 0.0
            derived_reward = 0.0
        enriched[at] = {
            **cfg,
            "price_per_action": price,
            "reward_per_action": derived_reward,
        }
    return {
        "action_types": enriched,
        "distribution_percentage": pct,
        "platform_percentage": platform_pct,
        "configured": bool(action_types),
    }


async def _get_task(db, task_id: str, user_id: Optional[str] = None) -> dict:
    q: dict = {"id": task_id}
    if user_id:
        q["user_id"] = user_id
    t = await db.special_tasks.find_one(q)
    if not t:
        raise HTTPException(404, "Tâche introuvable.")
    return t


# ---------- ADMIN ----------
@admin.get("/special-tasks/config")
async def admin_get_config(request: Request):
    return await _get_config(request.app.state.db)


@admin.put(
    "/special-tasks/config",
    dependencies=[Depends(require_admin_operation)],
)
async def admin_set_config(
    data: ConfigUpdate, request: Request, admin_user=Depends(require_admin),
):
    # Validate each action_type entry — only iterate through action types
    # actually present in the payload (avoids failing on omitted entries).
    normalised: dict = {}
    provided = data.action_types or {}
    for at in ACTION_TYPES:
        if at not in provided:
            continue
        raw = provided.get(at) or {}
        try:
            cfg = ActionTypeConfig(**raw)
        except Exception:
            continue
        if cfg.max_qty < cfg.min_qty:
            raise HTTPException(400, f"max_qty < min_qty pour {at}")
        if cfg.enabled and not ((cfg.price_per_action or 0) > 0 or (cfg.reward_per_action or 0) > 0):
            raise HTTPException(400, f"Prix ou récompense manquant pour {at}")
        normalised[at] = cfg.model_dump(exclude_none=False)
    if not normalised:
        raise HTTPException(400, "Aucun type d'action valide fourni.")
    db = request.app.state.db
    after = {
        "action_types": normalised,
        "distribution_percentage": float(data.distribution_percentage),
    }
    config_saved_at = datetime.now(timezone.utc)
    from pymongo import ReturnDocument
    previous = await db.special_tasks_config.find_one_and_update(
        {"key": "singleton"},
        {"$set": {
            "key": "singleton",
            **after,
            "updated_at": config_saved_at,
        }},
        upsert=True,
        projection={"_id": 0, "action_types": 1, "distribution_percentage": 1},
        return_document=ReturnDocument.BEFORE,
    ) or {}
    await record_admin_operation_change(
        request, admin_user, "special_task_financial_config_updated", "special_tasks_config",
        before=previous, after=after,
    )
    previously_enabled = {
        key for key, config in (previous.get("action_types") or {}).items()
        if config.get("enabled")
    }
    newly_enabled = [
        key for key, config in normalised.items()
        if config.get("enabled") and key not in previously_enabled
    ]
    for action_type in newly_enabled:
        try:
            from push_helper import push_to_all_web_registered
            await push_to_all_web_registered(
                db,
                title="Nouvelle option de tâche spéciale disponible",
                body=f"L’option « {_NOTIF_ACTION.get(action_type, action_type)} » est maintenant disponible.",
                link=f"/special-task-create?option={action_type}",
                data={"kind": "special_task_option", "action_type": action_type},
                tag=f"special-task-option-{action_type}-{config_saved_at.timestamp()}",
            )
        except Exception:
            import logging
            logging.getLogger("special_tasks").exception(
                "special task option push failed for %s", action_type,
            )
    return await _get_config(db)


@admin.get("/special-tasks")
async def admin_list_tasks(request: Request, status: Optional[str] = None):
    db = request.app.state.db
    q: dict = {}
    if status:
        q["status"] = status
    items = []
    async for t in db.special_tasks.find(q).sort("created_at", -1).limit(500):
        items.append(_serialize(t))
    return {"items": items}


async def decide_paid_task(db, task_id: str, decision: str, actor: str) -> dict:
    """Moderate an already-paid campaign without issuing a refund."""
    if decision not in ("approve", "reject"):
        raise HTTPException(400, "Décision invalide.")
    now = datetime.now(timezone.utc)
    if decision == "approve":
        update = {"$set": {"status": "active", "activated_at": now,
                           "admin_reviewed_at": now, "admin_reviewed_by": actor,
                           "updated_at": now},
                  "$unset": {"refund_status": "", "rejected_reason": ""}}
    else:
        update = {"$set": {"status": "rejected", "admin_reviewed_at": now,
                           "admin_reviewed_by": actor, "rejected_at": now,
                           "rejected_reason": "Publication rejetée après paiement.",
                           "refund_status": "manual_review_required",
                           "updated_at": now}}
    result = await db.special_tasks.update_one(
        {"id": task_id, "status": "pending_admin_review",
         "payment_confirmed_at": {"$exists": True}}, update)
    if not result.modified_count:
        raise HTTPException(409, "Cette tâche n’est plus en attente de modération ou son paiement n’est pas confirmé.")
    task = await db.special_tasks.find_one({"id": task_id}, {"_id": 0})
    if decision == "approve" and task:
        await db.notifications.insert_one({
            "id": str(uuid.uuid4()), "user_id": task.get("user_id"),
            "kind": "special_task_approved",
            "title": "Tâche spéciale validée",
            "body": "Votre paiement a été confirmé et votre tâche est maintenant publiée.",
            "meta": {"task_id": task_id},
            "read": False, "created_at": now,
        })
        import asyncio
        asyncio.create_task(notify_new_special_task(db, task_id))
    elif decision == "reject" and task:
        await db.notifications.insert_one({
            "id": str(uuid.uuid4()), "user_id": task.get("user_id"),
            "kind": "special_task_rejected_refund_review",
            "title": "Tâche rejetée — remboursement à traiter",
            "body": "Votre tâche spéciale payée a été rejetée. Un administrateur doit examiner le remboursement manuellement.",
            "meta": {"task_id": task_id, "refund_status": "manual_review_required"},
            "read": False, "created_at": now,
        })
    return _serialize(task or {})


@admin.post(
    "/special-tasks/{task_id}/approve",
    dependencies=[Depends(require_admin_operation)],
)
async def admin_approve_paid_task(task_id: str, request: Request, admin_user=Depends(require_admin)):
    db = request.app.state.db
    previous = await db.special_tasks.find_one(
        {"id": task_id}, {"_id": 0, "status": 1, "user_id": 1,
                          "paid_amount": 1, "amount": 1, "refund_status": 1},
    ) or {}
    result = await decide_paid_task(db, task_id, "approve", admin_user["id"])
    await record_admin_operation_change(
        request, admin_user, "special_task_paid_approved", task_id,
        before=previous,
        after={"status": result.get("status"), "user_id": result.get("user_id"),
               "paid_amount": result.get("paid_amount") or result.get("amount"),
               "refund_status": result.get("refund_status")},
    )
    return result


@admin.post(
    "/special-tasks/{task_id}/reject",
    dependencies=[Depends(require_admin_operation)],
)
async def admin_reject_paid_task(task_id: str, request: Request, admin_user=Depends(require_admin)):
    db = request.app.state.db
    previous = await db.special_tasks.find_one(
        {"id": task_id}, {"_id": 0, "status": 1, "user_id": 1,
                          "paid_amount": 1, "amount": 1, "refund_status": 1},
    ) or {}
    result = await decide_paid_task(db, task_id, "reject", admin_user["id"])
    await record_admin_operation_change(
        request, admin_user, "special_task_paid_rejected", task_id,
        before=previous,
        after={"status": result.get("status"), "user_id": result.get("user_id"),
               "paid_amount": result.get("paid_amount") or result.get("amount"),
               "refund_status": result.get("refund_status")},
    )
    return result


@admin.get("/special-tasks/{task_id}/completions")
async def admin_list_completions(task_id: str, request: Request):
    """List all completions (with proof screenshots) for a given task — admin audit."""
    db = request.app.state.db
    items = []
    async for c in db.special_task_completions.find({"task_id": task_id}).sort("at", -1):
        items.append(_serialize(c))
    return {"items": items}


@admin.get("/special-task-completions")
async def admin_list_worker_completions(
    request: Request, status: str = "pending_admin_review",
):
    """Show task proofs submitted by participants for admin review."""
    allowed_statuses = {"pending_admin_review", "approving", "approved", "rejected", "all"}
    if status not in allowed_statuses:
        raise HTTPException(400, "Filtre de validation invalide.")
    db = request.app.state.db
    query = {} if status == "all" else {"status": status}
    completions = await db.special_task_completions.find(query).sort("at", -1).limit(500).to_list(500)
    task_ids = list({row.get("task_id") for row in completions if row.get("task_id")})
    tasks_by_id = {}
    if task_ids:
        async for task in db.special_tasks.find(
            {"id": {"$in": task_ids}},
            {"_id": 0, "id": 1, "action_type": 1, "network": 1, "description": 1},
        ):
            tasks_by_id[task["id"]] = task
    items = []
    for completion in completions:
        row = _serialize(completion)
        row["task"] = tasks_by_id.get(completion.get("task_id"), {})
        items.append(row)
    return {"items": items}


async def _review_worker_completion(
    db, completion_id: str, decision: str, admin_user: dict,
) -> dict:
    if decision not in {"approve", "reject"}:
        raise HTTPException(400, "Décision invalide.")
    completion = await db.special_task_completions.find_one({"id": completion_id})
    if not completion:
        raise HTTPException(404, "Preuve de tâche introuvable.")
    if completion.get("status") != "pending_admin_review":
        raise HTTPException(409, "Cette preuve n’est plus en attente de validation.")

    now = datetime.now(timezone.utc)
    claim = await db.special_task_completions.update_one(
        {"id": completion_id, "status": "pending_admin_review"},
        {"$set": {
            "status": "approving" if decision == "approve" else "rejected",
            "reviewed_at": now,
            "reviewed_by": admin_user["id"],
            "review_decision": decision,
        }},
    )
    if claim.modified_count != 1:
        raise HTTPException(409, "Cette preuve est déjà en cours de validation.")

    task = await db.special_tasks.find_one({"id": completion.get("task_id")})
    if decision == "approve":
        reward = max(0.0, float(completion.get("reward") or 0))
        try:
            await ensure_user_tracking(db, completion["user_id"])
            credited = await db.users.update_one(
                {
                    "id": completion["user_id"],
                    "special_task_reward_completion_ids": {"$ne": completion_id},
                },
                {
                    "$inc": {
                        "balance_profit": reward,
                        BUCKET_FIELDS["tasks"]: reward,
                    },
                    "$addToSet": {"special_task_reward_completion_ids": completion_id},
                },
            )
            if credited.modified_count != 1:
                already_credited = await db.users.find_one({
                    "id": completion["user_id"],
                    "special_task_reward_completion_ids": completion_id,
                }, {"_id": 1})
                if not already_credited:
                    raise RuntimeError("Le solde du participant n’a pas pu être crédité.")
            await db.commissions.update_one(
                {
                    "user_id": completion["user_id"],
                    "kind": "special_task_reward",
                    "meta.completion_id": completion_id,
                },
                {"$setOnInsert": {
                    "id": str(uuid.uuid4()),
                    "user_id": completion["user_id"],
                    "from_user_id": (task or {}).get("user_id"),
                    "level": None,
                    "kind": "special_task_reward",
                    "amount": reward,
                    "profit_share": reward,
                    "upgrade_share": 0,
                    "meta": {
                        "task_id": completion.get("task_id"),
                        "completion_id": completion_id,
                        "action_type": (task or {}).get("action_type"),
                        "network": (task or {}).get("network"),
                    },
                    "created_at": now,
                }},
                upsert=True,
            )
            await db.special_task_completions.update_one(
                {"id": completion_id, "status": "approving"},
                {"$set": {"status": "approved", "credited_at": now}},
            )
        except Exception:
            await db.special_task_completions.update_one(
                {"id": completion_id, "status": "approving"},
                {
                    "$set": {"status": "pending_admin_review"},
                    "$unset": {"reviewed_at": "", "reviewed_by": "", "review_decision": ""},
                },
            )
            raise

        try:
            await db.notifications.insert_one({
                "id": str(uuid.uuid4()),
                "user_id": completion["user_id"],
                "kind": "special_task_reward",
                "title": f"+{reward:g} FCFA gagnés",
                "body": "Votre preuve de tâche spéciale a été validée par l’administration.",
                "meta": {"task_id": completion.get("task_id"), "amount": reward},
                "read": False,
                "created_at": now,
            })
        except Exception:
            pass
    else:
        if task:
            await db.special_tasks.update_one(
                {
                    "id": task["id"],
                    "quantity_completed": {"$gt": 0},
                    "status": {"$in": ["active", "completed"]},
                },
                {
                    "$inc": {"quantity_completed": -1},
                    "$set": {"status": "active", "updated_at": now},
                    "$unset": {"completed_at": ""},
                },
            )
        try:
            await db.notifications.insert_one({
                "id": str(uuid.uuid4()),
                "user_id": completion["user_id"],
                "kind": "special_task_proof_rejected",
                "title": "Preuve de tâche refusée",
                "body": "L’administration n’a pas validé votre preuve. Vous pouvez réessayer la tâche si elle reste disponible.",
                "meta": {"task_id": completion.get("task_id")},
                "read": False,
                "created_at": now,
            })
        except Exception:
            pass

    return await db.special_task_completions.find_one({"id": completion_id}, {"_id": 0})


@admin.post(
    "/special-task-completions/{completion_id}/approve",
    dependencies=[Depends(require_admin_operation)],
)
async def admin_approve_worker_completion(
    completion_id: str, request: Request, admin_user=Depends(require_admin),
):
    db = request.app.state.db
    before = await db.special_task_completions.find_one({"id": completion_id}, {"_id": 0})
    result = await _review_worker_completion(db, completion_id, "approve", admin_user)
    await record_admin_operation_change(
        request, admin_user, "special_task_worker_completion_approved", completion_id,
        before={"status": (before or {}).get("status"), "user_id": (before or {}).get("user_id"),
                "reward": (before or {}).get("reward")},
        after={"status": result.get("status"), "user_id": result.get("user_id"),
               "reward": result.get("reward")},
    )
    return result


@admin.post(
    "/special-task-completions/{completion_id}/reject",
    dependencies=[Depends(require_admin_operation)],
)
async def admin_reject_worker_completion(
    completion_id: str, request: Request, admin_user=Depends(require_admin),
):
    db = request.app.state.db
    before = await db.special_task_completions.find_one({"id": completion_id}, {"_id": 0})
    result = await _review_worker_completion(db, completion_id, "reject", admin_user)
    await record_admin_operation_change(
        request, admin_user, "special_task_worker_completion_rejected", completion_id,
        before={"status": (before or {}).get("status"), "user_id": (before or {}).get("user_id"),
                "reward": (before or {}).get("reward")},
        after={"status": result.get("status"), "user_id": result.get("user_id"),
               "reward": result.get("reward")},
    )
    return result


# ---------- USER — config + create ----------
@public.get("/special-tasks/config")
async def user_get_config(request: Request, user=Depends(get_current_user)):
    return await _get_config(request.app.state.db)


@public.post("/special-tasks")
async def create_task(data: TaskCreate, request: Request, user=Depends(get_current_user)):
    db = request.app.state.db
    if not await feature_enabled(db, "special_tasks"):
        raise HTTPException(503, "Création de tâches spéciales momentanément désactivée par l'administrateur.")
    cfg = await _get_config(db)
    action_cfg = (cfg["action_types"] or {}).get(data.action_type)
    if not action_cfg or not action_cfg.get("enabled"):
        raise HTTPException(400, "Ce type de tâche n'est pas disponible pour le moment.")
    distribution_pct = float(cfg.get("distribution_percentage") or 70.0)
    reward = float(action_cfg.get("reward_per_action") or 0)
    price_per_action = float(action_cfg.get("price_per_action") or 0)
    if price_per_action <= 0 or reward <= 0:
        raise HTTPException(400, "Ce type de tâche n'est pas correctement configuré.")
    # Network compatibility
    if data.action_type == "group" and data.network not in NETWORKS_GROUP:
        raise HTTPException(400, "Ce réseau n'accepte pas ce type de tâche.")
    if data.action_type != "group" and data.network not in NETWORKS_STANDARD:
        raise HTTPException(400, "Ce réseau n'accepte pas ce type de tâche.")

    doc = {
        "id": str(uuid.uuid4()),
        "user_id": user["id"],
        "username": user.get("username"),
        "action_type": data.action_type,
        "network": data.network,
        "link": data.link,
        "description": data.description,
        "target_countries": [],
        "target_age_min": None,
        "target_age_max": None,
        "target_gender": None,
        "quantity_target": 0,
        "quantity_completed": 0,
        "price_amount": 0.0,
        "reward_per_action": reward,
        "price_per_action": price_per_action,
        "distribution_percentage": distribution_pct,
        "min_qty": int(action_cfg.get("min_qty") or 1),
        "max_qty": int(action_cfg.get("max_qty") or 10000),
        "currency": "FCFA",
        "status": "draft",
        "created_at": datetime.now(timezone.utc),
        "updated_at": datetime.now(timezone.utc),
    }
    await db.special_tasks.insert_one(doc)
    return _serialize(doc)


@public.put("/special-tasks/{task_id}/audience")
async def set_audience(task_id: str, data: TaskAudience, request: Request, user=Depends(get_current_user)):
    if data.target_age_max < data.target_age_min:
        raise HTTPException(400, "Âge max < min.")
    db = request.app.state.db
    t = await _get_task(db, task_id, user["id"])
    if t["status"] != "draft":
        raise HTTPException(400, "Tâche non modifiable.")
    await db.special_tasks.update_one(
        {"id": task_id},
        {"$set": {
            "target_countries": [c.upper() for c in data.target_countries],
            "target_age_min": data.target_age_min,
            "target_age_max": data.target_age_max,
            "target_gender": data.target_gender,
            "updated_at": datetime.now(timezone.utc),
        }},
    )
    return _serialize(await db.special_tasks.find_one({"id": task_id}))


@public.put("/special-tasks/{task_id}/quantity")
async def set_quantity(task_id: str, data: TaskQuantity, request: Request, user=Depends(get_current_user)):
    db = request.app.state.db
    t = await _get_task(db, task_id, user["id"])
    if t["status"] != "draft":
        raise HTTPException(400, "Tâche non modifiable.")
    if data.quantity < t["min_qty"] or data.quantity > t["max_qty"]:
        raise HTTPException(400, f"Quantité hors bornes ({t['min_qty']}–{t['max_qty']}).")
    # ── Two-step calculation, as specified in the SPILOVEURE spec: ──
    #
    # Step 1 (COST) — the price_per_action is used ONLY to compute what
    # the creator will pay. Nothing else.
    #     total_price = price_per_action × quantity
    #
    # Step 2 (REWARD) — once paid, the platform applies the admin's
    # income-split configuration to the ACTUAL amount received, then
    # divides the participants' share by the number of requested actions.
    #     distributable_pool = total_price × distribution_percentage / 100
    #     reward_per_user    = distributable_pool / quantity
    #
    # Mathematically equivalent to `price_per_action × dist_pct/100`, but
    # implementing it this way makes the money flow explicit and matches
    # the mental model in the product spec (creator pays a lump sum → the
    # platform takes its cut → the remainder is shared equally between
    # actual participants).
    price = float(t["price_per_action"]) * int(data.quantity)
    dist_pct = float(t.get("distribution_percentage") or 0)
    distributable_pool = round(price * dist_pct / 100.0, 2)
    reward_per_user = round(distributable_pool / int(data.quantity), 2) if data.quantity > 0 else 0.0
    await db.special_tasks.update_one(
        {"id": task_id},
        {"$set": {
            "quantity_target": data.quantity,
            "price_amount": price,
            "distributable_pool": distributable_pool,
            # Overwrite the stored reward_per_action with the value
            # actually derived from the paid amount — this is what
            # /complete will credit to each participant.
            "reward_per_action": reward_per_user,
            "updated_at": datetime.now(timezone.utc),
        }},
    )
    return _serialize(await db.special_tasks.find_one({"id": task_id}))


@admin.post(
    "/special-tasks/{task_id}/force-activate",
    dependencies=[Depends(require_admin_operation)],
)
async def admin_force_activate_task(
    task_id: str, request: Request, admin_user=Depends(require_admin),
):
    """Admin override — flip a `pending_payment` task to `active` without
    a real payment (useful for tests + manual reconciliation)."""
    db = request.app.state.db
    r = await db.special_tasks.update_one(
        {"id": task_id, "status": "pending_payment"},
        {"$set": {"status": "active",
                  "payment_confirmed_at": datetime.now(timezone.utc),
                  "activated_at": datetime.now(timezone.utc),
                  "updated_at": datetime.now(timezone.utc)}},
    )
    if r.modified_count == 0:
        raise HTTPException(400, "Tâche introuvable ou déjà activée.")
    task = await db.special_tasks.find_one({"id": task_id}, {"_id": 0})
    await record_admin_operation_change(
        request, admin_user, "special_task_force_activated", task_id,
        before={"status": "pending_payment", "payment_confirmed": False,
                "price_amount": (task or {}).get("price_amount")},
        after={"status": "active", "payment_confirmed": True,
               "price_amount": (task or {}).get("price_amount")},
    )
    import asyncio as _a
    _a.create_task(notify_new_special_task(db, task_id))
    return _serialize(task)


@admin.delete(
    "/special-tasks/{task_id}",
    dependencies=[Depends(require_admin_operation)],
)
async def admin_delete_task(
    task_id: str, request: Request, admin_user=Depends(require_admin),
):
    """Permanently delete a special task, regardless of its status.

    Deletes the task doc AND its completion audit records so the campaign
    disappears cleanly from every admin view. Reward payouts already
    credited to workers are NOT reversed — that would break trust.
    """
    db = request.app.state.db
    t = await db.special_tasks.find_one({"id": task_id})
    if not t:
        raise HTTPException(404, "Tâche introuvable.")
    await db.special_tasks.delete_one({"id": task_id})
    await db.special_task_completions.delete_many({"task_id": task_id})
    await record_admin_operation_change(
        request, admin_user, "special_task_deleted", task_id,
        before={"status": t.get("status"), "user_id": t.get("user_id"),
                "price_amount": t.get("price_amount"),
                "distributable_pool": t.get("distributable_pool")},
        after={"deleted": True},
    )
    return {"ok": True, "deleted": task_id}


@public.post("/special-tasks/{task_id}/publish")
async def publish_task(task_id: str, request: Request, user=Depends(get_current_user)):
    """Mark task ready for payment. Next step: /special-tasks/{id}/pay."""
    db = request.app.state.db
    t = await _get_task(db, task_id, user["id"])
    if t["status"] != "draft":
        raise HTTPException(400, "Statut invalide.")
    missing = [k for k in ("target_countries", "quantity_target") if not t.get(k)]
    if missing:
        raise HTTPException(400, f"Champs manquants : {missing}")
    await db.special_tasks.update_one(
        {"id": task_id, "status": "draft"},
        {"$set": {"status": "pending_payment", "updated_at": datetime.now(timezone.utc)}},
    )
    return _serialize(await db.special_tasks.find_one({"id": task_id}))


class TaskPayIn(BaseModel):
    method: str = Field(default="mobile_money")  # "mobile_money" | "crypto"
    country_code: Optional[str] = None
    operator: Optional[str] = None
    phone: Optional[str] = None


@public.post("/special-tasks/{task_id}/pay")
async def pay_task(task_id: str, data: TaskPayIn, request: Request, user=Depends(get_current_user)):
    """Kick off payment for a special task — Mobile Money (Ashtech) OR
    Crypto USDT (IziChangePay). The task moves to `active` only when the
    corresponding webhook fires.
    """
    from payment_purchases import PurchasePaymentIn, start_purchase
    return await start_purchase(
        request, user,
        PurchasePaymentIn(
            kind="special_task", target_id=task_id,
            method=getattr(data, "method", None) or "crypto",
            country_code=getattr(data, "country_code", None),
            operator=getattr(data, "operator", None),
            phone=getattr(data, "phone", None),
            provider=getattr(data, "provider", None),
            otp=getattr(data, "otp", None),
            ussd_authorized=bool(getattr(data, "ussd_authorized", False)),
        ),
    )
    db = request.app.state.db
    t = await _get_task(db, task_id, user["id"])
    if t["status"] != "pending_payment":
        raise HTTPException(400, "Cette tâche n'est pas en attente de paiement.")
    amount = float(t.get("price_amount") or 0)
    if amount <= 0:
        raise HTTPException(400, "Montant à payer invalide.")

    method = (data.method or "mobile_money").lower()

    # ── Mobile Money via Ashtech ──────────────────────────────────────
    if method == "mobile_money":
        if not data.country_code or not data.operator or not data.phone:
            raise HTTPException(400, "country_code, operator et phone sont requis.")
        from ashtec_activation import create_ashtec_payment
        result = await create_ashtec_payment(
            db=db, user=user, kind="special_task", amount=amount,
            country_code=data.country_code, operator=data.operator, phone=data.phone,
            extra_row={"special_task_id": task_id},
        )
        await db.special_tasks.update_one(
            {"id": task_id},
            {"$set": {"payment_reference": result["reference"],
                      "payment_method": "mobile_money",
                      "updated_at": datetime.now(timezone.utc)}},
        )
        return {"method": "mobile_money", **result}

    # ── Crypto USDT via IziChangePay ──────────────────────────────────
    if method == "crypto":
        import izichange
        reference = f"TSK-{task_id[:8]}-{uuid.uuid4().hex[:8]}"
        amount_usdt = round(amount / izichange.USDT_XOF_RATE, 6)
        resp = await izichange._api_post("/v1/payment-intents", {
            "requestedCurrencyType": "crypto",
            "currencyRequested": izichange.ASSET_CODE,
            "amountRequested": f"{amount_usdt:g}",
            "acceptedCoins": [izichange.ASSET_CODE],
            "merchantReference": reference,
            "customerEmail": user.get("email"),
            "metadata": {"kind": "special_task", "special_task_id": task_id, "user_id": user["id"]},
        }, idempotency_key=reference)
        if resp.status_code >= 400:
            raise HTTPException(400, "La passerelle Crypto a refusé la demande.")
        intent = resp.json()
        intent_id = intent.get("id")
        if not intent_id:
            raise HTTPException(400, "Réponse invalide de la passerelle Crypto.")
        sr = await izichange._public_post(
            f"/v1/public/payment-intents/{intent_id}/select-crypto",
            {"assetCode": izichange.ASSET_CODE,
             "customer": {"firstName": (user.get("first_name") or user.get("username") or "SPILOVEURE")[:32],
                          "lastName": (user.get("last_name") or "USER")[:32],
                          "email": user.get("email") or "user@spiloveure.com"}})
        if sr.status_code >= 400:
            raise HTTPException(400, "La passerelle Crypto n'a pas généré l'adresse.")
        sel = sr.json()
        deposit_address = sel.get("depositAddress")
        if not deposit_address:
            raise HTTPException(400, "Adresse Crypto indisponible.")
        await db.payments.insert_one({
            "reference": reference, "provider": "izichange",
            "provider_intent_id": intent_id,
            "user_id": user["id"], "kind": "special_task",
            "special_task_id": task_id, "amount": amount, "currency": "XOF",
            "usdt_amount": amount_usdt, "usdt_rate": izichange.USDT_XOF_RATE,
            "deposit_address": deposit_address,
            "amount_to_send": sel.get("amountToSend") or amount_usdt,
            "network": "BEP20", "status": "pending", "activation_done": False,
            "created_at": datetime.now(timezone.utc),
            "updated_at": datetime.now(timezone.utc),
        })
        await db.special_tasks.update_one(
            {"id": task_id},
            {"$set": {"payment_reference": reference, "payment_method": "crypto",
                      "updated_at": datetime.now(timezone.utc)}},
        )
        return {"method": "crypto", "reference": reference,
                "deposit_address": deposit_address,
                "amount_to_send": sel.get("amountToSend") or amount_usdt,
                "coin": "USDT", "network": "BEP20",
                "xof_amount": amount, "usdt_amount": amount_usdt,
                "usdt_rate": izichange.USDT_XOF_RATE}

    raise HTTPException(400, "Méthode non supportée.")


# ---------- FEED + completion ----------
@public.get("/special-tasks")
async def user_feed(request: Request, user=Depends(get_current_user)):
    """Active tasks the current user can still complete (hasn't already done).

    v27o (2026-02-20) — no country/age/gender filter is applied by design:
    every activated user, regardless of their country/age/gender, can see
    and complete any active special task (the campaign owner picks the
    audience only for their own record; the reward is paid the same way).
    A task disappears from a user's feed ONLY when:
      • its status ≠ active
      • the user IS the campaign creator (can't earn from own campaign)
      • the user has ALREADY submitted a completion (status ≠ rejected)
    """
    import logging as _log
    _slog = _log.getLogger("special_tasks")
    db = request.app.state.db
    if not await feature_enabled(db, "special_tasks"):
        _slog.info("special-tasks feed: feature flag OFF for user=%s", user.get("id"))
        return {"items": []}
    completed = await db.special_task_completions.distinct(
        "task_id", {"user_id": user["id"], "status": {"$ne": "rejected"}},
    )
    u = await db.users.find_one({"id": user["id"]}, {"last_special_tasks_seen_at": 1}) or {}
    seen_at = u.get("last_special_tasks_seen_at")
    now = datetime.now(timezone.utc)
    items = []
    async for t in db.special_tasks.find({
        "status": "active",
        "user_id": {"$ne": user["id"]},          # can't earn from your own campaign
        "id": {"$nin": completed},
    }).sort("created_at", -1).limit(200):
        activated = t.get("activated_at") or t.get("payment_confirmed_at") or t.get("created_at")
        is_new = False
        try:
            if activated:
                if seen_at and activated > seen_at:
                    is_new = True
                if (now - activated).total_seconds() <= 24 * 3600:
                    is_new = True
        except Exception:
            pass
        s = _serialize(t)
        s["is_new"] = is_new
        items.append(s)
    _slog.info("special-tasks feed: user=%s completed=%d items=%d",
               user.get("id"), len(completed), len(items))
    return {"items": items}


@public.get("/special-tasks/mine")
async def my_tasks(request: Request, user=Depends(get_current_user)):
    db = request.app.state.db
    items = []
    async for t in db.special_tasks.find({"user_id": user["id"]}).sort("created_at", -1):
        items.append(_serialize(t))
    return {"items": items}


@public.get("/special-tasks/earnings")
async def my_special_task_earnings(request: Request, user=Depends(get_current_user)):
    """Return only special-task rewards, with proof review status and paid total."""
    db = request.app.state.db
    total_earned = 0.0
    async for paid in db.special_task_completions.find(
        {"user_id": user["id"], "status": "approved"},
        {"_id": 0, "reward": 1},
    ):
        total_earned += max(0.0, float(paid.get("reward") or 0))

    completions = await db.special_task_completions.find(
        {"user_id": user["id"]},
    ).sort("at", -1).limit(500).to_list(500)
    task_ids = list({row.get("task_id") for row in completions if row.get("task_id")})
    tasks_by_id = {}
    if task_ids:
        async for task in db.special_tasks.find(
            {"id": {"$in": task_ids}},
            {"_id": 0, "id": 1, "action_type": 1, "network": 1},
        ):
            tasks_by_id[task["id"]] = task

    items = []
    for completion in completions:
        status = str(completion.get("status") or "pending_admin_review")
        reward = max(0.0, float(completion.get("reward") or 0))
        credited = reward if status == "approved" else 0.0
        task = tasks_by_id.get(completion.get("task_id"), {})
        items.append({
            "id": completion.get("id"),
            "task_id": completion.get("task_id"),
            "action_type": task.get("action_type"),
            "network": task.get("network"),
            "status": status,
            "amount": reward,
            "credited": credited,
            "at": completion.get("at"),
            "proof_url": completion.get("proof_url"),
        })
    return {"total_earned": total_earned, "items": items}


@public.get("/special-tasks/{task_id}/completions")
async def owner_list_completions(task_id: str, request: Request, user=Depends(get_current_user)):
    """Campaign creator can see the screenshots submitted for their own task."""
    db = request.app.state.db
    t = await db.special_tasks.find_one({"id": task_id})
    if not t:
        raise HTTPException(404, "Tâche introuvable.")
    if t["user_id"] != user["id"]:
        raise HTTPException(403, "Accès refusé.")
    items = []
    async for c in db.special_task_completions.find({"task_id": task_id}).sort("at", -1):
        items.append(_serialize(c))
    return {"items": items}


@public.post("/special-tasks/{task_id}/complete")
async def complete_task(task_id: str, data: TaskComplete, request: Request, user=Depends(get_current_user)):
    """Record a screenshot proof and reward the worker. Prevents
    double-claim via unique completion record. Auto-closes the campaign when
    quantity_target is reached. Pending accounts are paid only after admin review.

    Runs an AI vision check on the screenshot first (Gemini 3 Flash via
    Emergent LLM Key). Behaviour:
        * active user: verified evidence auto-approves; rejected evidence is declined
        * pending user: evidence is always held for admin review, regardless of AI result
    Verification failures never crash the flow. Pending users still require
    explicit admin approval before credit.
    """
    db = request.app.state.db
    t = await db.special_tasks.find_one({"id": task_id})
    if not t:
        raise HTTPException(404, "Tâche introuvable.")
    if t["status"] != "active":
        raise HTTPException(400, "Cette tâche n'est plus disponible.")
    if t["user_id"] == user["id"]:
        raise HTTPException(400, "Vous ne pouvez pas gagner sur votre propre campagne.")
    existing = await db.special_task_completions.find_one({
        "task_id": task_id, "user_id": user["id"], "status": {"$ne": "rejected"},
    })
    if existing:
        raise HTTPException(400, "Vous avez déjà complété cette tâche.")

    # ── AI verification (best-effort, never raises) ──────────────────
    from task_verification import verify_screenshot
    verdict = await verify_screenshot(
        proof_url=data.proof_url,
        action_type=t["action_type"],
        network=t["network"],
        link=t.get("link") or "",
        description=t.get("description") or "",
    )
    ai_verified = bool(verdict.get("verified"))
    ai_conf = float(verdict.get("confidence") or 0.0)
    ai_reason = str(verdict.get("reason") or "")
    APPROVE_THRESHOLD = 0.7

    # Auto-reject when the model is confident the action was NOT done.
    requires_admin_review = _is_unactivated_user(user)
    if (not ai_verified or ai_conf < APPROVE_THRESHOLD) and not requires_admin_review:
        # Store the rejected attempt for admin audit — no slot consumed.
        await db.special_task_completions.insert_one({
            "id": str(uuid.uuid4()),
            "task_id": task_id,
            "user_id": user["id"],
            "username": user.get("username"),
            "reward": 0,
            "proof_url": data.proof_url,
            "status": "rejected",
            "ai_verified": ai_verified,
            "ai_confidence": ai_conf,
            "ai_reason": ai_reason,
            "at": datetime.now(timezone.utc),
        })
        raise HTTPException(400, f"Preuve non conforme : {ai_reason or 'action non détectée.'} Vous pouvez réessayer avec une meilleure capture.")

    # Atomic slot claim — only credit if there's still room.
    now = datetime.now(timezone.utc)
    reward = float(t["reward_per_action"])
    r = await db.special_tasks.update_one(
        {"id": task_id, "status": "active", "$expr": {"$lt": ["$quantity_completed", "$quantity_target"]}},
        {"$inc": {"quantity_completed": 1}, "$set": {"updated_at": now}},
    )
    if r.modified_count == 0:
        raise HTTPException(400, "La campagne est complète.")

    # Unactivated accounts always wait for an administrator to inspect the
    # screenshot, even when the AI verifier accepts it.
    completion_status = "pending_admin_review" if requires_admin_review else "approved"
    await db.special_task_completions.insert_one({
        "id": str(uuid.uuid4()),
        "task_id": task_id,
        "user_id": user["id"],
        "username": user.get("username"),
        "reward": reward,
        "proof_url": data.proof_url,
        "status": completion_status,
        "ai_verified": ai_verified,
        "ai_confidence": ai_conf,
        "ai_reason": ai_reason,
        "at": now,
    })
    if not requires_admin_review:
        # Preserve the existing automatic verification/credit path for active accounts.
        await credit_profit_balance(db, user["id"], reward, "tasks")
        await db.commissions.insert_one({
            "id": str(uuid.uuid4()),
            "user_id": user["id"],
            "from_user_id": t["user_id"],
            "level": None,
            "kind": "special_task_reward",
            "amount": reward,
            "profit_share": reward,
            "upgrade_share": 0,
            "meta": {"task_id": task_id, "action_type": t["action_type"], "network": t["network"]},
            "created_at": now,
        })
        try:
            await db.notifications.insert_one({
                "id": str(uuid.uuid4()),
                "user_id": user["id"],
                "kind": "special_task_reward",
                "title": f"+{reward:g} FCFA gagnés",
                "body": f"Vous avez complété une tâche « {t.get('action_type')} » sur {t.get('network')}.",
                "meta": {"task_id": task_id, "amount": reward},
                "read": False,
                "created_at": now,
            })
        except Exception:
            pass
    else:
        try:
            await db.notifications.insert_one({
                "id": str(uuid.uuid4()),
                "user_id": user["id"],
                "kind": "special_task_submitted",
                "title": "Preuve envoyée",
                "body": "Votre capture attend la validation de l’administration. Aucun montant n’est crédité avant cette validation.",
                "meta": {"task_id": task_id, "amount": reward},
                "read": False,
                "created_at": now,
            })
        except Exception:
            pass
    # Close campaign if reached target
    fresh = await db.special_tasks.find_one({"id": task_id})
    if fresh and fresh["quantity_completed"] >= fresh["quantity_target"]:
        await db.special_tasks.update_one(
            {"id": task_id, "status": "active"},
            {"$set": {"status": "completed", "completed_at": now, "updated_at": now}},
        )
    return {
        "credited": 0 if requires_admin_review else reward,
        "amount": reward,
        "status": completion_status,
        "review_required": requires_admin_review,
        "task_status": (await db.special_tasks.find_one({"id": task_id}))["status"],
        "ai": {"verified": ai_verified, "confidence": ai_conf, "reason": ai_reason},
    }


# ---------- "Nouveauté" indicator (badges on the Tasks screen) ----------
@public.get("/special-tasks/unread-count")
async def unread_count(request: Request, user=Depends(get_current_user)):
    """Return the number of active tasks the user has NOT yet seen.

    A task is considered "new" for a given user when its `activated_at`
    (fallback `payment_confirmed_at` / `created_at`) is more recent than
    that user's `last_special_tasks_seen_at`. Own tasks are excluded.
    """
    db = request.app.state.db
    if not await feature_enabled(db, "special_tasks"):
        return {"unread": 0}
    u = await db.users.find_one({"id": user["id"]}, {"last_special_tasks_seen_at": 1}) or {}
    seen = u.get("last_special_tasks_seen_at")
    completed = await db.special_task_completions.distinct(
        "task_id", {"user_id": user["id"], "status": {"$ne": "rejected"}},
    )
    q: dict = {
        "status": "active",
        "user_id": {"$ne": user["id"]},
        "id": {"$nin": completed},
    }
    if seen:
        q["$or"] = [
            {"activated_at": {"$gt": seen}},
            {"$and": [{"activated_at": {"$exists": False}},
                      {"payment_confirmed_at": {"$gt": seen}}]},
        ]
    unread = await db.special_tasks.count_documents(q)
    return {"unread": int(unread)}


class MarkSeenIn(BaseModel):
    at: str | None = None  # ISO — defaults to now server-side


@public.post("/special-tasks/mark-seen")
async def mark_seen(request: Request, user=Depends(get_current_user)):
    """Reset the unread badge for this user."""
    db = request.app.state.db
    now = datetime.now(timezone.utc)
    await db.users.update_one(
        {"id": user["id"]},
        {"$set": {"last_special_tasks_seen_at": now}},
    )
    return {"ok": True, "at": now.isoformat()}


# ─── Notifications « nouvelle tâche spéciale » ─────────────────────────
_NOTIF_ACTION = {"video": "Regarder une vidéo", "subscribe": "S'abonner", "share": "Partager",
                 "like": "Aimer", "comment": "Commenter", "group": "Rejoindre un groupe"}
_NOTIF_NET = {"tiktok": "TikTok", "facebook": "Facebook", "instagram": "Instagram",
              "youtube": "YouTube", "whatsapp": "WhatsApp", "telegram": "Telegram"}


async def notify_new_special_task(db, task_id: str) -> int:
    """One in-app + push notification per user per task, claimed atomically via `notified_at`."""
    import logging as _l
    now = datetime.now(timezone.utc)
    t = await db.special_tasks.find_one_and_update(
        {"id": task_id, "status": "active", "notified_at": {"$exists": False}},
        {"$set": {"notified_at": now}},
    )
    if not t:
        return 0
    if not await feature_enabled(db, "special_tasks"):
        await db.special_tasks.update_one({"id": task_id}, {"$set": {"notified_skipped": "feature_off"}})
        return 0
    title = "⚡ Nouvelle tâche spéciale disponible"
    body = (f"{_NOTIF_ACTION.get(t.get('action_type'), 'Tâche')} sur {_NOTIF_NET.get(t.get('network'), t.get('network') or '')} "
            f"· {float(t.get('reward_per_action') or 0):g} FCFA à gagner. Touchez pour voir les conditions.")
    link = f"/tasks-more?task={task_id}"
    inserted, docs = 0, []
    async for u in db.users.find({"id": {"$ne": t.get("user_id")}, "status": {"$ne": "banned"}}, {"_id": 0, "id": 1}):
        docs.append({"id": str(uuid.uuid4()), "user_id": u["id"], "kind": "special_task_new",
                     "type": "special_task_new", "title": title, "body": body, "link": link,
                     "meta": {"task_id": task_id}, "read": False, "created_at": now})
        if len(docs) >= 500:
            await db.notifications.insert_many(docs)
            inserted += len(docs)
            docs = []
    if docs:
        await db.notifications.insert_many(docs)
        inserted += len(docs)
    try:
        from push_helper import push_to_all_web_registered
        await push_to_all_web_registered(db, title=title, body=body, link=link,
                                         data={"kind": "special_task_new", "task_id": task_id},
                                         tag=f"special-task-{task_id}", exclude_user_id=t.get("user_id"))
    except Exception as e:
        _l.getLogger("special_tasks").exception("special task push failed: %s", e)
    return inserted


async def special_task_notify_watcher(db):
    """Every 20 s, notify each task that became `active` (any payment path) exactly once."""
    import asyncio as _a, logging as _l
    log = _l.getLogger("special_tasks")
    marker = await db.app_settings.find_one({"key": "special_task_notif_backfill"})
    if not marker:
        await db.special_tasks.update_many(
            {"status": "active", "notified_at": {"$exists": False}},
            {"$set": {"notified_at": datetime.now(timezone.utc), "notified_skipped": "backfill"}})
        await db.app_settings.update_one({"key": "special_task_notif_backfill"},
                                         {"$set": {"done_at": datetime.now(timezone.utc)}}, upsert=True)
    while True:
        try:
            async for t in db.special_tasks.find({"status": "active", "notified_at": {"$exists": False}}, {"_id": 0, "id": 1}):
                n = await notify_new_special_task(db, t["id"])
                log.info("special task %s published → %d notifications", t["id"], n)
        except Exception as e:
            log.exception("special_task_notify_watcher error: %s", e)
        await _a.sleep(20)


@public.get("/special-tasks/{task_id}/availability")
async def task_availability(task_id: str, request: Request, user=Depends(get_current_user)):
    db = request.app.state.db
    t = await db.special_tasks.find_one({"id": task_id}, {"_id": 0, "status": 1, "user_id": 1,
                                                          "quantity_completed": 1, "quantity_target": 1})
    if not t or t.get("status") in ("draft", "pending_payment"):
        return {"available": False, "status": "unavailable", "message": "Cette tâche n'existe plus ou n'est plus disponible."}
    done = await db.special_task_completions.find_one({"task_id": task_id, "user_id": user["id"], "status": {"$ne": "rejected"}})
    if done:
        return {"available": False, "status": "done", "message": "Vous avez déjà réalisé cette tâche."}
    if t.get("user_id") == user["id"]:
        return {"available": False, "status": "own", "message": "Il s'agit de votre propre campagne."}
    if t.get("status") == "completed" or (
            (t.get("quantity_target") or 0) > 0 and (t.get("quantity_completed") or 0) >= t["quantity_target"]):
        return {"available": False, "status": "completed", "message": "Toutes les places de cette tâche ont été prises."}
    if t.get("status") != "active":
        return {"available": False, "status": t.get("status"), "message": "Cette tâche a été désactivée."}
    return {"available": True, "status": "active", "message": "Cette tâche est disponible."}
