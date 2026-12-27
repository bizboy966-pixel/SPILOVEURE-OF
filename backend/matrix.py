"""Binary forced matrix + spillover + commission distribution + auto-upgrade."""
from __future__ import annotations
import logging
import uuid
from datetime import datetime, timezone
from typing import Optional

from levels import LEVELS_BY_NUM
from finance_tracking import ensure_user_tracking
from referral_commissions import PLAN, get_commission_amounts, sponsor_chain

log = logging.getLogger("matrix")

PAID_LEVELS_STOPPED = "Les niveaux payants 2 à 12 sont arrêtés : une seule activation suffit."


async def place_in_matrix(db, user_id: str, sponsor_id: Optional[str], level: int) -> dict:
    """Place user in the binary matrix at `level`. Returns placement dict with parent_id and is_spillover.

    Strategy: try sponsor first; if both legs full at that level, BFS through descendants.
    The matrix is stored in collection `matrix_placements` keyed by (user_id, level).

    Idempotent: if a placement already exists for (user_id, level) it is returned as-is
    instead of raising a duplicate-key error. This makes retries (admin reprocess of a
    stuck payment) safe.
    """
    existing = await db.matrix_placements.find_one(
        {"user_id": user_id, "level": level}, {"_id": 0},
    )
    if existing:
        log.info(f"place_in_matrix idempotent: placement already exists for {user_id} L{level}")
        return existing

    if not sponsor_id:
        # admin or first user with no sponsor
        placement = {
            "user_id": user_id, "level": level,
            "parent_id": None, "leg": None,
            "sponsor_id": None, "is_spillover": False,
            "created_at": datetime.now(timezone.utc),
        }
        await db.matrix_placements.insert_one(placement)
        placement.pop("_id", None)
        return placement

    # BFS starting from sponsor
    queue = [sponsor_id]
    visited = set()
    chosen_parent = None
    chosen_leg = None
    while queue:
        candidate = queue.pop(0)
        if candidate in visited:
            continue
        visited.add(candidate)
        children = await db.matrix_placements.find(
            {"level": level, "parent_id": candidate},
            {"_id": 0, "user_id": 1, "leg": 1},
        ).to_list(10)
        legs = {c["leg"] for c in children}
        if "left" not in legs:
            chosen_parent, chosen_leg = candidate, "left"
            break
        if "right" not in legs:
            chosen_parent, chosen_leg = candidate, "right"
            break
        for c in children:
            queue.append(c["user_id"])

    if not chosen_parent:
        chosen_parent, chosen_leg = sponsor_id, "left"

    is_spillover = chosen_parent != sponsor_id
    placement = {
        "user_id": user_id, "level": level,
        "parent_id": chosen_parent, "leg": chosen_leg,
        "sponsor_id": sponsor_id, "is_spillover": is_spillover,
        "created_at": datetime.now(timezone.utc),
    }
    await db.matrix_placements.insert_one(placement)
    placement.pop("_id", None)
    return placement


async def _walk_up_sponsors(db, start_user_id: Optional[str], hops: int) -> Optional[str]:
    """Walk up the direct-sponsor chain by `hops` hops. Returns the ancestor id or None."""
    if not start_user_id or hops < 0:
        return None
    current = start_user_id
    for _ in range(hops):
        doc = await db.users.find_one({"id": current}, {"_id": 0, "sponsor_id": 1})
        if not doc or not doc.get("sponsor_id"):
            return None
        current = doc["sponsor_id"]
    return current


async def _walk_up_matrix_tree(db, user_id: Optional[str], hops: int) -> Optional[str]:
    """Walk `hops` steps up the LEVEL-1 placement chain (`parent_id`).
    Returns the ancestor at the target depth (i.e. the owner of that
    generation), or None if the chain hits root or a broken link.

    ⚠️ Le "parent" de niveau 1 est le VRAI parent dans l'arbre binaire —
    c'est lui qui détermine la génération à laquelle appartient le membre.
    Les placements de niveau 2+ historiques ne servent PAS à déterminer
    la génération (cf. spec 2026-08-27).
    """
    if hops <= 0 or not user_id:
        return user_id
    current = user_id
    for _ in range(hops):
        p = await db.matrix_placements.find_one(
            {"user_id": current, "level": 1}, {"_id": 0, "parent_id": 1}
        )
        if not p or not p.get("parent_id"):
            return None
        current = p["parent_id"]
    return current


async def distribute_commission(db, new_user_id: str, sponsor_id: Optional[str], parent_id: Optional[str], level: int, is_spillover: bool) -> list:
    """Pay the three-level linear referral commission for an activation.

    Only the activation (level 1) pays. The amounts go up the sponsor chain;
    matrix placement and spillover play no part. A sponsor who is not activated
    earns nothing and that share stays with the platform. Everything paid is
    withdrawable: no upgrade reserve is taken.
    """
    if level != 1 or not sponsor_id:
        return []
    amounts = await get_commission_amounts(db)
    credits: list[dict] = []

    for depth, user_id in enumerate(await sponsor_chain(db, new_user_id, sponsor_id), start=1):
        amount = amounts[depth]
        if amount <= 0:
            continue
        recipient = await db.users.find_one({"id": user_id}, {"_id": 0, "max_level": 1})
        if not recipient or recipient.get("max_level", 0) < 1:
            log.warning(
                f"distribute_commission: recipient={user_id} depth={depth} not activated; "
                f"{amount} FCFA not paid."
            )
            continue

        commission_doc = {
            "id": str(uuid.uuid4()),
            "user_id": user_id, "from_user_id": new_user_id,
            "level": depth, "kind": "direct", "plan": PLAN,
            "amount": amount,
            "upgrade_share": 0,
            "profit_share": amount,
            "created_at": datetime.now(timezone.utc),
        }
        kind = commission_doc["kind"]
        # Dashboard tiles: level 1, then levels 2 and 3.
        counter = "commission_direct" if depth == 1 else "commission_spillover"
        await db.commissions.insert_one(commission_doc)
        await ensure_user_tracking(db, user_id)
        await db.users.update_one(
            {"id": user_id},
            {"$inc": {
                "balance_profit": amount,
                "balance_tracking_referral": amount,
                f"earnings_per_level.{depth}": amount,
                "total_earned": amount,
                counter: amount,
            }},
        )
        log.info("commission user=%s from=%s depth=%s amount=%s", user_id, new_user_id, depth, amount)
        credits.append(commission_doc)

        # 🔔 Push notification to the recipient (fire-and-forget).
        try:
            from push_helper import push_to_user
            source_user = await db.users.find_one(
                {"id": new_user_id}, {"_id": 0, "username": 1}
            )
            source_username = (source_user or {}).get("username")
            source_label = f"@{source_username}" if source_username else "un membre du réseau"
            sale_label = f"Vente niveau {depth}"
            notif_title = f"💰 {sale_label}"
            notif_body = (
                f"Vous venez de recevoir {int(amount):,} FCFA grâce à la vente de "
                f"{source_label}."
                .replace(",", " ")
            )
            try:
                await db.notifications.insert_one({
                    "id": str(uuid.uuid4()),
                    "user_id": user_id,
                    "kind": "commission",
                    "sub_kind": kind,
                    "title": notif_title,
                    "body": notif_body,
                    "meta": {
                        "level": depth,
                        "amount": int(amount),
                        "commission_kind": kind,
                        "from_user_id": new_user_id,
                        "source_username": source_username,
                    },
                    "read": False,
                    "created_at": datetime.now(timezone.utc),
                })
            except Exception as e:
                log.warning(f"notification insert failed for commission {commission_doc['id']}: {e}")
            await push_to_user(
                db, user_id,
                title=notif_title,
                body=notif_body,
                link="/(app)/withdrawal",
                data={"kind": "commission", "level": str(depth), "amount": str(int(amount))},
                tag=f"commission-{commission_doc['id']}",
            )
        except Exception:
            pass

    return credits


async def try_auto_upgrade(db, user_id: str) -> Optional[int]:
    """Paid levels 2 to 12 are stopped: the reserve already set aside stays put."""
    return None


async def _count_descendants(db, root_user_id: str, level: int) -> int:
    count = 0
    queue = [root_user_id]
    visited = set()
    while queue:
        u = queue.pop(0)
        if u in visited:
            continue
        visited.add(u)
        children = await db.matrix_placements.find(
            {"level": level, "parent_id": u}, {"_id": 0, "user_id": 1}
        ).to_list(2000)
        for c in children:
            count += 1
            queue.append(c["user_id"])
    return count


async def activate_level(db, user_id: str, level: int, source: str = "manual") -> int:
    """Activate `level` for user: place in matrix, deduct upgrade balance if level>1, distribute commission to sponsor.

    SECURITY: `source` MUST belong to one of the whitelisted origins. Any
    other value → raises immediately, closing the "activation without payment"
    loophole once and for all.
      - AUTOMATED PAID sources (must have matching db.payments/db.activations):
            moneyfusion, ashtecpay, sendavapay, gateway_return, manual_reprocess
      - ADMIN OVERRIDE sources (authoritative — no payment lookup):
            admin_validate  → admin has reconciled payment on gateway
            admin_manual    → complimentary L1 grant
      - INTERNAL RESERVE sources (upgrades funded by previously-earned reserve):
            auto_upgrade, manual
    """
    ALLOWED_SOURCES = {
        # External payments — must reference a settled db.payments/db.activations row
        "ashtecpay", "sendavapay", "izichange", "biztranspay", "moneyfusion", "gateway_return",
        "admin_validate", "manual_reprocess",
        # Internal / operator overrides
        "auto_upgrade", "manual", "admin_manual", "manual_review",
    }
    if source not in ALLOWED_SOURCES:
        raise ValueError(f"Source d'activation invalide : {source!r}. Activation refusée.")
    if level >= 2 and source in ALLOWED_SOURCES:
        existing = await db.users.find_one({"id": user_id}, {"_id": 0, "max_level": 1})
        if existing and existing.get("max_level", 0) >= level:
            return level
        raise ValueError(PAID_LEVELS_STOPPED)
    user = await db.users.find_one({"id": user_id}, {"_id": 0})
    if not user:
        raise ValueError("Utilisateur introuvable")
    if user.get("max_level", 0) >= level:
        if level == 1:
            try:
                member = await db.users.find_one(
                    {"id": user_id},
                    {"_id": 0, "promoter_salary_activation_snapshot": 1},
                )
                snapshot = (member or {}).get("promoter_salary_activation_snapshot") or {}
                from promoter_salary import record_paid_level1_sale
                await record_paid_level1_sale(
                    db,
                    user_id,
                    snapshot.get("source"),
                    promoter_id=snapshot.get("promoter_user_id"),
                    enabled_at_sale=snapshot.get("enabled"),
                    sale_at=snapshot.get("activated_at"),
                )
            except Exception as exc:
                log.exception("salary sale recovery failed for activated member %s: %s", user_id, exc)
        return level  # already activated
    if level != user.get("max_level", 0) + 1:
        raise ValueError("Vous devez activer les niveaux dans l'ordre")

    # ────────────────────────────────────────────────────────────────────
    # SECURITY GUARD — "Sans paiement valide = aucune activation".
    # For AUTOMATED external-payment sources (MoneyFusion / AshtecPay / etc.)
    # we require a matching payment or activation record in DB. This closes
    # the theoretical bug where a caller invokes activate_level(..., source=
    # "moneyfusion") without an actual paid transaction.
    #
    # `admin_validate` is deliberately EXEMPT (2026-07-29): when an admin
    # clicks the "Valider" button, they have already personally reconciled
    # the payment on the gateway (Wave, MTN, Moov, …) — their decision is
    # the source of truth and the system MUST NOT second-guess it. Same
    # rationale applies to `admin_manual` for complimentary L1 activations.
    # ────────────────────────────────────────────────────────────────────
    _PAID_EXTERNAL = {"ashtecpay", "sendavapay", "izichange", "biztranspay", "moneyfusion",
                      "gateway_return", "manual_reprocess"}
    if source in _PAID_EXTERNAL:
        pay = await db.payments.find_one({
            "user_id": user_id, "level": level,
            "status": {"$in": ["paid", "validated"]},
        }, {"_id": 0, "reference": 1})
        act = await db.activations.find_one({
            "user_id": user_id, "level": level,
            "status": {"$in": ["pending", "validated"]},
        }, {"_id": 0, "id": 1})
        if not pay and not act:
            raise ValueError(
                f"Activation refusée : aucun paiement ou demande d'activation "
                f"trouvé pour l'utilisateur au niveau {level} (source={source})."
            )
    lv = LEVELS_BY_NUM[level]
    sponsor_id = user.get("sponsor_id")
    # Deduct from balance_upgrade when the activation is paid from the
    # internal reserve. Three sources qualify:
    #   - "auto_upgrade"  — cascade triggered automatically when reserve is full.
    #   - "manual"        — user clicks "Activer Niveau N" from /matrices page
    #                       (`/api/activations/request` for level>=2). The reserve
    #                       was built up specifically to fund this upgrade.
    #   - "admin_manual"  — admin forces the level via /api/admin/users/{id}/action.
    # External payments (WestPay / SendavaPay / manual Mobile Money / Crypto
    # validated by admin) settle out-of-band and must NOT touch the reserve.
    # ALL three internal sources (auto_upgrade, manual, admin_manual) are now
    # STRICT: they refuse activation if `balance_upgrade < price` and they
    # ALWAYS debit the reserve on success. The previous "admin override"
    # behaviour caused inconsistencies where users were upgraded to level 2+
    # without ever paying the upgrade fee — confusing the cascade logic and
    # the commission distribution downstream.
    if level >= 2 and source in ("auto_upgrade", "manual", "admin_manual"):
        if user.get("balance_upgrade", 0) < lv["price"]:
            raise ValueError(
                f"Réserve de mise à niveau insuffisante : "
                f"{user.get('balance_upgrade', 0):.0f} FCFA disponible, "
                f"{lv['price']} FCFA requis pour le niveau {level}."
            )
        await db.users.update_one(
            {"id": user_id}, {"$inc": {"balance_upgrade": -lv["price"]}},
        )
    salary_snapshot = None
    if level == 1:
        salary_enabled = False
        from promoter_salary import PAID_ACTIVATION_SOURCES
        if source in PAID_ACTIVATION_SOURCES and sponsor_id:
            try:
                sponsor = await db.users.find_one(
                    {"id": sponsor_id, "promoter_salary_enabled": True},
                    {"_id": 0, "id": 1},
                )
                salary_enabled = sponsor is not None
            except Exception as exc:
                log.warning("salary eligibility snapshot unavailable for %s: %s", user_id, exc)
        salary_snapshot = {
            "promoter_user_id": sponsor_id,
            "enabled": salary_enabled,
            "source": source,
            "activated_at": datetime.now(timezone.utc),
        }
    placement = await place_in_matrix(db, user_id, sponsor_id, level)
    user_updates = {
        "max_level": level,
        "status": "active",
        f"level_activated_at.{level}": datetime.now(timezone.utc),
    }
    if salary_snapshot is not None:
        user_updates["promoter_salary_activation_snapshot"] = salary_snapshot
    await db.users.update_one(
        {"id": user_id},
        {"$set": user_updates},
    )
    # Persist a full audit trail for every activation so operators can trace
    # back "how" and "when" any user reached a given level. Sources ending in
    # {moneyfusion, ashtecpay, gateway_return, admin_validate, manual_reprocess}
    # correspond to real external payments; auto_upgrade/manual/admin_manual
    # come from the internal reserve; source=admin_manual for L1 is the only
    # "no-payment-required" path documented in the business spec.
    try:
        await db.activation_events.insert_one({
            "user_id": user_id,
            "level": level,
            "source": source,
            "requires_payment": bool(level >= 2 or source not in ("admin_manual",)),
            "created_at": datetime.now(timezone.utc),
        })
    except Exception as _e:
        log.warning(f"activation_events insert failed for {user_id} L{level}: {_e}")
    await distribute_commission(
        db, user_id, sponsor_id, placement.get("parent_id"), level,
        placement.get("is_spillover", False),
    )
    if level == 1:
        try:
            from promoter_salary import record_paid_level1_sale
            await record_paid_level1_sale(
                db,
                user_id,
                source,
                promoter_id=(salary_snapshot or {}).get("promoter_user_id"),
                enabled_at_sale=(salary_snapshot or {}).get("enabled"),
                sale_at=(salary_snapshot or {}).get("activated_at"),
            )
        except Exception as exc:
            # Salary bookkeeping must not interrupt a successful activation or
            # alter the existing commission path. A repeated activation callback
            # retries this idempotent insert if the storage write was transient.
            log.exception("salary sale recording failed for activated member %s: %s", user_id, exc)
    # cascade: maybe sponsor also auto-upgrades
    if sponsor_id:
        try:
            await try_auto_upgrade(db, sponsor_id)
        except Exception as e:
            log.warning(f"auto-upgrade cascade failed for {sponsor_id}: {e}")
    # cascade auto-upgrade for self too
    try:
        await try_auto_upgrade(db, user_id)
    except Exception as e:
        log.warning(f"self auto-upgrade failed for {user_id}: {e}")
    return level
