"""Community messenger REST API, deliberately separate from /api/chat support."""
from __future__ import annotations

import asyncio
import base64
import binascii
import hashlib
import json
import secrets
from datetime import datetime, timedelta, timezone

from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException, Query, Request, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field
from pymongo.errors import DuplicateKeyError

from identity_core import rate_limit as identity_rate_limit
from messenger_core import (
    BroadcastIn, ChatListIn, ConversationIn, ConversationPatch, MemberIn, MessageIn, ReactionIn, TextIn,
    administrator, allowed_pair, attachments_checked, chat_user, clean, display_name, message_views,
    conversation_view, default_permissions, event, get_message, identifier, member, notify, now,
    people_views, person, privacy_rule_allows, rate_limit, ticket,
)
from phone_lookup import (
    dial_code_for_user, is_phone_query, load_chat_phone_index, phone_digits, phone_match_keys,
)

api = APIRouter(prefix="/api/messenger", tags=["messenger"])
from messenger_notifications import api as notification_api
api.include_router(notification_api)


@api.get("/people")
async def people(
    request: Request,
    q: str = Query(default="", max_length=100),
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0, le=100000),
    user=Depends(chat_user),
):
    import re
    query = q.strip()
    exact_username = False
    if query.lower().startswith("spv@"):
        query = query[4:].strip()
        exact_username = True
    elif query.startswith("@"):
        query = query[1:].strip()
        exact_username = True
    if query and len(query) < 2:
        return []
    username_pattern = f"^{re.escape(query)}$" if exact_username else re.escape(query)
    blocked = await request.app.state.db.spv_blocks.find({
        "$or": [{"user_id": user["id"]}, {"peer_id": user["id"]}],
    }, {"user_id": 1, "peer_id": 1}).to_list(2000)
    blocked_ids = {
        row["peer_id"] if row.get("user_id") == user["id"] else row["user_id"]
        for row in blocked
    }
    conditions = [
        {"id": {"$ne": user["id"], "$nin": list(blocked_ids)}},
        {"status": {"$nin": ["banned", "blocked", "deleted"]}},
    ]
    if query:
        conditions.append({"$or": [
            {"username": {"$regex": username_pattern, "$options": "i"}},
            {"chat_username": {"$regex": username_pattern, "$options": "i"}},
        ]})
    rows = []
    seen_ids: set[str] = set()
    if query and offset == 0 and is_phone_query(query):
        phone_index, _ = await load_chat_phone_index(request.app.state.db, blocked_ids)
        default_dial = dial_code_for_user(user)
        for key in phone_match_keys(query, default_dial):
            matched = phone_index.get(key)
            if (
                matched and matched["id"] != user["id"] and matched["id"] not in seen_ids
                and await privacy_rule_allows(request.app.state.db, matched["id"], user["id"], "phone_number")
            ):
                seen_ids.add(matched["id"])
                rows.append(matched)
    cursor = request.app.state.db.users.find(
        {"$and": conditions},
        {"id": 1, "username": 1, "chat_username": 1, "avatar_url": 1, "profile_photo": 1},
    ).sort("username", 1).skip(offset).limit(limit)
    async for row in cursor:
        if row["id"] not in seen_ids:
            seen_ids.add(row["id"])
            rows.append(row)
    return await people_views(request.app.state.db, rows, user["id"])


class PhoneBatchIn(BaseModel):
    phones: list[str] = Field(default_factory=list, max_length=1000)


async def _blocked_user_ids(db, uid: str) -> set[str]:
    blocked = await db.spv_blocks.find(
        {"$or": [{"user_id": uid}, {"peer_id": uid}]},
        {"user_id": 1, "peer_id": 1},
    ).to_list(2000)
    return {
        row["peer_id"] if row.get("user_id") == uid else row["user_id"]
        for row in blocked
    }


@api.get("/phones/lookup")
async def lookup_phone(
    request: Request,
    phone: str = Query(..., min_length=5, max_length=40),
    user=Depends(chat_user),
):
    await identity_rate_limit(request.app.state.db, f"phone_lookup:{user['id']}", 60, 60)
    digits = phone_digits(phone)
    if not digits:
        raise HTTPException(400, "Numéro de téléphone invalide.")
    db = request.app.state.db
    blocked_ids = await _blocked_user_ids(db, user["id"])
    default_dial = dial_code_for_user(user)
    keys = phone_match_keys(phone, default_dial)
    own_keys = phone_match_keys(user.get("phone"), default_dial)
    if keys & own_keys:
        return {
            "on_chat": True,
            "is_self": True,
            "phone": phone.strip(),
            "phone_digits": digits,
            "person": None,
        }
    phone_index, _ = await load_chat_phone_index(db, blocked_ids)
    matched = None
    for key in keys:
        candidate = phone_index.get(key)
        if candidate and candidate["id"] != user["id"]:
            matched = candidate
            break
    if not matched:
        return {
            "on_chat": False,
            "is_self": False,
            "phone": phone.strip(),
            "phone_digits": digits,
            "person": None,
        }
    if not await privacy_rule_allows(db, matched["id"], user["id"], "phone_number"):
        return {
            "on_chat": False,
            "is_self": False,
            "phone": phone.strip(),
            "phone_digits": digits,
            "person": None,
        }
    return {
        "on_chat": True,
        "is_self": False,
        "phone": phone.strip(),
        "phone_digits": digits,
        "person": await person(db, matched, user["id"]),
    }


@api.post("/phones/match")
async def match_phones(
    request: Request,
    body: PhoneBatchIn,
    user=Depends(chat_user),
):
    await identity_rate_limit(request.app.state.db, f"phone_match:{user['id']}", 5, 60)
    db = request.app.state.db
    blocked_ids = await _blocked_user_ids(db, user["id"])
    default_dial = dial_code_for_user(user)
    own_keys = phone_match_keys(user.get("phone"), default_dial)
    phone_index, _ = await load_chat_phone_index(db, blocked_ids)

    matched_pairs: list[tuple[str, str, dict]] = []
    matched_users_by_id: dict[str, dict] = {}
    seen_inputs: set[str] = set()
    for raw in body.phones[:1000]:
        cleaned = (raw or "").strip()
        digits = phone_digits(cleaned)
        if not digits or digits in seen_inputs:
            continue
        seen_inputs.add(digits)
        keys = phone_match_keys(cleaned, default_dial)
        if keys & own_keys:
            continue
        for key in keys:
            candidate = phone_index.get(key)
            if candidate and candidate["id"] != user["id"] and await privacy_rule_allows(
                db, candidate["id"], user["id"], "phone_number",
            ):
                matched_pairs.append((cleaned, digits, candidate))
                matched_users_by_id[candidate["id"]] = candidate
                break

    views = {
        view["id"]: view
        for view in await people_views(db, list(matched_users_by_id.values()), user["id"])
    }
    return {
        "matches": [
            {
                "input_phone": cleaned,
                "phone_digits": digits,
                "person": views[candidate["id"]],
            }
            for cleaned, digits, candidate in matched_pairs
            if candidate["id"] in views
        ],
    }


@api.get("/conversations")
async def conversations(
    request: Request,
    archived: bool = False,
    limit: int | None = Query(default=None, ge=1, le=100),
    cursor: str = Query(default="", max_length=1000),
    user=Depends(chat_user),
):
    db = request.app.state.db
    deleted_prefs = await db.spv_preferences.find(
        {"user_id": user["id"], "deleted": True},
        {"conversation_id": 1},
    ).to_list(None)
    deleted_ids = {row["conversation_id"] for row in deleted_prefs}

    # Keep the original array response for older clients. The Chat client uses
    # the cursor form so a large account is not silently truncated at 300 rows.
    if limit is None:
        result = []
        async for conv in db.spv_conversations.find({"members": user["id"]}).sort("updated_at", -1).limit(300):
            if conv["id"] in deleted_ids:
                continue
            view = await conversation_view(db, conv, user["id"])
            if view["archived"] == archived:
                result.append(view)
        return sorted(result, key=lambda c: (c["pinned"], c["updated_at"]), reverse=True)

    cursor_position = None
    if cursor:
        try:
            encoded = cursor + "=" * (-len(cursor) % 4)
            decoded = json.loads(base64.urlsafe_b64decode(encoded).decode("utf-8"))
            updated_at, conversation_id = decoded["updated_at"], decoded["id"]
            if not isinstance(updated_at, str) or not isinstance(conversation_id, str):
                raise ValueError("invalid cursor")
            cursor_position = (updated_at, conversation_id)
        except (ValueError, KeyError, TypeError, UnicodeDecodeError, json.JSONDecodeError, binascii.Error):
            raise HTTPException(400, "Curseur de conversations invalide.")

    result = []
    scan_position = cursor_position
    has_more = False
    view_semaphore = asyncio.Semaphore(12)
    batch_size = max(50, limit)

    while True:
        query = {"members": user["id"], "id": {"$nin": list(deleted_ids)}}
        if scan_position:
            query["$or"] = [
                {"updated_at": {"$lt": scan_position[0]}},
                {"updated_at": scan_position[0], "id": {"$lt": scan_position[1]}},
            ]
        batch = await db.spv_conversations.find(query).sort(
            [("updated_at", -1), ("id", -1)]
        ).limit(batch_size).to_list(batch_size)
        if not batch:
            break

        async def make_view(conv):
            async with view_semaphore:
                return await conversation_view(db, conv, user["id"])

        views = await asyncio.gather(*(make_view(conv) for conv in batch))
        matching = [view for view in views if view["archived"] == archived]
        result.extend(matching)

        if len(result) >= limit:
            # Do not build another full batch of conversation views just to
            # prove that a next page exists. A full raw batch is enough to
            # return a cursor; the next request can cheaply confirm the end.
            has_more = len(result) > limit or len(batch) == batch_size
            break
        scan_position = (batch[-1].get("updated_at", ""), batch[-1]["id"])
        if len(batch) < batch_size:
            break

    page_items = result[:limit]
    next_cursor = None
    if has_more and page_items:
        last = page_items[-1]
        cursor_json = json.dumps(
            {"updated_at": last.get("updated_at", ""), "id": last["id"]},
            separators=(",", ":"),
        ).encode("utf-8")
        next_cursor = base64.urlsafe_b64encode(cursor_json).decode("ascii").rstrip("=")
    return {"items": page_items, "next_cursor": next_cursor}


@api.get("/lists")
async def list_chat_lists(request: Request, user=Depends(chat_user)):
    db, uid = request.app.state.db, user["id"]
    rows = await db.spv_chat_lists.find({"owner_id": uid}).sort("updated_at", -1).to_list(100)
    return [clean(row) for row in rows]


async def checked_private_conversations(db, uid: str, conversation_ids: list[str]):
    ids = list(dict.fromkeys(conversation_ids))
    if len(ids) > 50:
        raise HTTPException(400, "Une liste peut contenir jusqu’à 50 conversations.")
    rows = await db.spv_conversations.find({
        "id": {"$in": ids}, "members": uid, "kind": "private", "is_saved": {"$ne": True},
    }).to_list(50)
    if len(rows) != len(ids):
        raise HTTPException(400, "Les listes et diffusions ne concernent que vos conversations privées.")
    return rows


def chat_list_name_key(value: str):
    import unicodedata
    return " ".join(unicodedata.normalize("NFKC", value).casefold().split())


@api.post("/lists")
async def create_chat_list(body: ChatListIn, request: Request, user=Depends(chat_user)):
    db, uid = request.app.state.db, user["id"]
    name = body.name.strip()
    if not name:
        raise HTTPException(400, "Donnez un nom à la liste.")
    ids = list(dict.fromkeys(body.conversation_ids))
    await checked_private_conversations(db, uid, ids)
    row = {
        "id": identifier(), "owner_id": uid, "name": name,
        "name_key": chat_list_name_key(name), "conversation_ids": ids,
        "created_at": now(), "updated_at": now(),
    }
    try:
        await db.spv_chat_lists.insert_one(row)
    except DuplicateKeyError:
        raise HTTPException(409, "Une liste porte déjà ce nom.")
    return clean(row)


@api.patch("/lists/{list_id}")
async def update_chat_list(list_id: str, body: ChatListIn, request: Request, user=Depends(chat_user)):
    db, uid = request.app.state.db, user["id"]
    current = await db.spv_chat_lists.find_one({"id": list_id, "owner_id": uid})
    if not current:
        raise HTTPException(404, "Liste introuvable.")
    name = body.name.strip()
    if not name:
        raise HTTPException(400, "Donnez un nom à la liste.")
    ids = list(dict.fromkeys(body.conversation_ids))
    await checked_private_conversations(db, uid, ids)
    try:
        await db.spv_chat_lists.update_one(
            {"id": list_id, "owner_id": uid},
            {"$set": {"name": name, "name_key": chat_list_name_key(name), "conversation_ids": ids, "updated_at": now()}},
        )
    except DuplicateKeyError:
        raise HTTPException(409, "Une liste porte déjà ce nom.")
    return clean(await db.spv_chat_lists.find_one({"id": list_id, "owner_id": uid}))


@api.delete("/lists/{list_id}")
async def delete_chat_list(list_id: str, request: Request, user=Depends(chat_user)):
    result = await request.app.state.db.spv_chat_lists.delete_one({"id": list_id, "owner_id": user["id"]})
    if not result.deleted_count:
        raise HTTPException(404, "Liste introuvable.")
    return {"ok": True}


@api.post("/lists/{list_id}/broadcast")
async def broadcast_chat_list(list_id: str, body: BroadcastIn, request: Request, user=Depends(chat_user)):
    db, uid = request.app.state.db, user["id"]
    listing = await db.spv_chat_lists.find_one({"id": list_id, "owner_id": uid})
    if not listing:
        raise HTTPException(404, "Liste introuvable.")
    ids = list(dict.fromkeys(listing.get("conversation_ids") or []))
    if not ids or len(ids) > 50:
        raise HTTPException(400, "Ajoutez de 1 à 50 conversations privées avant la diffusion.")
    rows = await checked_private_conversations(db, uid, ids)
    peer_ids = [next((member_id for member_id in row["members"] if member_id != uid), "") for row in rows]
    accepted = await db.spv_contacts.count_documents({
        "user_id": uid, "peer_id": {"$in": peer_ids}, "status": "accepted",
    })
    if accepted != len(set(peer_ids)) or "" in peer_ids:
        raise HTTPException(403, "Une diffusion est réservée aux contacts qui ont accepté votre demande.")
    for peer_id in peer_ids:
        await allowed_pair(db, uid, peer_id)
    cutoff = (datetime.now(timezone.utc) - timedelta(minutes=1)).isoformat()
    recent_messages = await db.spv_messages.count_documents({
        "sender_id": uid, "created_at": {"$gte": cutoff},
    })
    if recent_messages + len(rows) > 60:
        raise HTTPException(429, "La diffusion dépasse votre limite d’envoi actuelle. Réessayez plus tard.")
    clean_text = body.text.strip()
    if not clean_text:
        raise HTTPException(400, "Le message de diffusion ne peut pas être vide.")
    results = []
    for row in rows:
        sent = await deliver_message(db, row["id"], MessageIn(
            text=clean_text, client_id=f"broadcast-{identifier()}",
        ), user)
        results.append({"conversation_id": row["id"], "message_id": sent["id"]})
    return {"sent": len(results), "items": results}


@api.post("/conversations")
async def create_conversation(body: ConversationIn, request: Request, user=Depends(chat_user)):
    db, uid = request.app.state.db, user["id"]
    ids = sorted(set(body.member_ids) - {uid})
    if body.kind == "private" and len(ids) != 1:
        raise HTTPException(400, "Choisissez un seul destinataire.")
    if body.kind in ("group", "channel") and not body.title.strip():
        raise HTTPException(400, "Le nom est obligatoire.")
    saved = body.kind == "saved"
    if saved:
        ids = []
    if ids:
        existing = await db.users.count_documents({"id": {"$in": ids}, "status": {"$nin": ["banned", "blocked"]}})
        if existing != len(ids):
            raise HTTPException(400, "Un membre est introuvable ou indisponible.")
        for peer in ids:
            await allowed_pair(db, uid, peer)
    private_key = None
    if body.kind == "private":
        private_key = ":".join(sorted([uid, *ids]))
    elif body.kind == "saved":
        private_key = "saved:" + uid
    if private_key:
        previous = await db.spv_conversations.find_one({"private_key": private_key})
        if previous:
            if saved:
                await db.spv_conversations.update_one(
                    {"id": previous["id"]},
                    {"$set": {"kind": "private", "is_saved": True, "title": "Messages enregistrés"}},
                )
                previous.update({"kind": "private", "is_saved": True, "title": "Messages enregistrés"})
            await db.spv_preferences.update_one(
                {"user_id": uid, "conversation_id": previous["id"]},
                {"$set": {"archived": False, "deleted": False}}, upsert=True,
            )
            return await conversation_view(db, previous, uid)
    stamp = now()
    settings = await db.spv_settings.find_one({"user_id": uid}) or {}
    default_disappearing = settings.get("default_disappearing_seconds", 0) if body.kind == "private" else 0
    conv = {
        "id": identifier(), "kind": "private" if saved else body.kind,
        "is_saved": saved,
        "title": body.title.strip() if not saved else "Messages enregistrés",
        "photo": "", "members": [uid, *ids], "admins": [uid], "owner_id": uid,
        "created_at": stamp, "updated_at": stamp,
        "is_public": body.is_public if body.kind == "channel" else False,
        "permissions": default_permissions(body.kind),
        "disappearing_seconds": default_disappearing,
    }
    if private_key:
        conv["private_key"] = private_key
    try:
        await db.spv_conversations.insert_one(conv)
    except DuplicateKeyError:
        conv = await db.spv_conversations.find_one({"private_key": private_key})
    await notify(db, conv)
    return await conversation_view(db, conv, uid)


@api.get("/conversations/{cid}")
async def detail(cid: str, request: Request, user=Depends(chat_user)):
    db = request.app.state.db
    return await conversation_view(db, await member(db, cid, user), user["id"])


@api.patch("/conversations/{cid}")
async def update_conversation(cid: str, body: ConversationPatch, request: Request, user=Depends(chat_user)):
    db = request.app.state.db
    conv = await member(db, cid, user)
    changes = body.model_dump(exclude_none=True)
    permission_changes = changes.pop("permissions", None)
    disappearing_seconds = changes.pop("disappearing_seconds", None)
    meta = {k: v for k, v in changes.items() if k in ("title", "photo", "is_public")}
    if permission_changes is not None:
        if conv["kind"] not in ("group", "channel"):
            raise HTTPException(400, "Les permissions sont réservées aux groupes et canaux.")
        administrator(conv, user)
        allowed_keys = {"send_messages", "add_members", "edit_info"}
        if set(permission_changes) - allowed_keys:
            raise HTTPException(400, "Permission non reconnue.")
        merged = default_permissions(conv["kind"]) | (conv.get("permissions") or {}) | permission_changes
        if merged.get("send_messages") not in ("all", "admins"):
            raise HTTPException(400, "Choisissez qui peut envoyer des messages.")
        if not isinstance(merged.get("add_members"), bool) or not isinstance(merged.get("edit_info"), bool):
            raise HTTPException(400, "Les permissions doivent être activées ou désactivées.")
        meta["permissions"] = merged
    if meta:
        if conv["kind"] not in ("group", "channel"):
            raise HTTPException(400, "Cette conversation ne peut pas être renommée.")
        is_admin = user["id"] in conv["admins"] or user["id"] == conv["owner_id"]
        can_edit_info = is_admin or (conv["kind"] == "group" and bool((conv.get("permissions") or {}).get("edit_info")))
        if not can_edit_info or (("is_public" in meta or "permissions" in meta) and not is_admin):
            administrator(conv, user)
        if "is_public" in meta and conv["kind"] != "channel":
            raise HTTPException(400, "La découverte publique est réservée aux canaux.")
        if "title" in meta and not meta["title"].strip():
            raise HTTPException(400, "Le nom est obligatoire.")
        # Only protected uploaded images, never arbitrary external tracking URLs.
        if meta.get("photo"):
            file = await db.spv_files.find_one({"url": meta["photo"], "scope": cid})
            if not file or not file["mime"].startswith("image/"):
                raise HTTPException(400, "Choisissez une image envoyée dans cette discussion.")
        await db.spv_conversations.update_one({"id": cid}, {"$set": meta})
        conv.update(meta)
        await notify(db, conv)
    if disappearing_seconds is not None:
        if conv["kind"] != "private" or conv.get("is_saved"):
            raise HTTPException(400, "Les messages éphémères sont disponibles uniquement dans une discussion privée.")
        if disappearing_seconds not in (0, 86400, 604800, 7776000):
            raise HTTPException(400, "Choisissez Désactivé, 24 heures, 7 jours ou 90 jours.")
        await db.spv_conversations.update_one(
            {"id": cid}, {"$set": {"disappearing_seconds": disappearing_seconds}},
        )
        conv["disappearing_seconds"] = disappearing_seconds
        await notify(db, conv, "conversation_settings", disappearing_seconds=disappearing_seconds)
    pref = {k: v for k, v in changes.items() if k not in ("title", "photo", "is_public")}
    if pref:
        await db.spv_preferences.update_one({"user_id": user["id"], "conversation_id": cid}, {"$set": pref}, upsert=True)
        if "muted" in pref:
            await event(db, [user["id"]], {"type": "notification_preferences", "conversation_id": cid})
    return await conversation_view(db, conv, user["id"])


@api.post("/conversations/{cid}/invite-link")
async def create_invite_link(cid: str, request: Request, user=Depends(chat_user)):
    db, uid = request.app.state.db, user["id"]
    conv = await member(db, cid, user)
    can_invite = uid in conv["admins"] or uid == conv["owner_id"] or bool((conv.get("permissions") or {}).get("add_members"))
    if conv["kind"] not in ("group", "channel") or not can_invite:
        raise HTTPException(403, "Vous n’avez pas le droit de créer un lien d’invitation.")
    token = secrets.token_urlsafe(24)
    token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
    await db.spv_invite_links.update_many(
        {"conversation_id": cid, "revoked": False}, {"$set": {"revoked": True}},
    )
    await db.spv_invite_links.insert_one({
        "id": identifier(), "conversation_id": cid, "token_hash": token_hash,
        "created_by": uid, "created_at": now(), "revoked": False,
    })
    return {"token": token}


@api.delete("/conversations/{cid}/invite-link")
async def revoke_invite_link(cid: str, request: Request, user=Depends(chat_user)):
    db = request.app.state.db
    conv = await member(db, cid, user)
    administrator(conv, user)
    await db.spv_invite_links.update_many(
        {"conversation_id": cid, "revoked": False}, {"$set": {"revoked": True}},
    )
    return {"ok": True}


@api.post("/invites/{token}/join")
async def join_invite(token: str, request: Request, user=Depends(chat_user)):
    db, uid = request.app.state.db, user["id"]
    token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
    invite = await db.spv_invite_links.find_one({"token_hash": token_hash, "revoked": False})
    if not invite:
        raise HTTPException(404, "Ce lien d’invitation est invalide ou a été désactivé.")
    conv = await db.spv_conversations.find_one({"id": invite["conversation_id"]})
    if not conv or conv["kind"] not in ("group", "channel"):
        raise HTTPException(404, "Le groupe ou canal n’est plus disponible.")
    if uid not in conv["members"]:
        if len(conv["members"]) >= 200:
            raise HTTPException(400, "Ce groupe ou canal a atteint sa limite de membres.")
        await db.spv_conversations.update_one({"id": conv["id"]}, {"$addToSet": {"members": uid}})
        conv = await db.spv_conversations.find_one({"id": conv["id"]})
        await notify(db, conv)
        await event(db, conv["members"], {"type": "updated", "conversation_id": conv["id"]})
    return await conversation_view(db, conv, uid)


@api.post("/conversations/{cid}/members")
async def members(cid: str, body: MemberIn, request: Request, user=Depends(chat_user)):
    db = request.app.state.db
    conv = await member(db, cid, user)
    if conv["kind"] not in ("group", "channel"):
        raise HTTPException(400, "Action réservée aux groupes et canaux.")
    is_admin = user["id"] in conv["admins"] or user["id"] == conv["owner_id"]
    if not is_admin and not (body.action == "add" and (conv.get("permissions") or {}).get("add_members")):
        administrator(conv, user)
    peer = body.user_id
    if peer == conv["owner_id"]:
        raise HTTPException(400, "Le propriétaire conserve son rôle.")
    if body.action in ("promote", "demote") and user["id"] != conv["owner_id"]:
        raise HTTPException(403, "Seul le propriétaire gère les administrateurs.")
    if peer in conv["admins"] and user["id"] != conv["owner_id"]:
        raise HTTPException(403, "Seul le propriétaire peut retirer un administrateur.")
    if body.action == "add":
        if len(conv["members"]) >= 200:
            raise HTTPException(400, "Limite de 200 membres pour cette version.")
        if not await db.users.find_one({"id": peer, "status": {"$nin": ["banned", "blocked"]}}):
            raise HTTPException(404, "Membre introuvable.")
        await allowed_pair(db, user["id"], peer)
        op = {"$addToSet": {"members": peer}}
    elif body.action == "remove":
        op = {"$pull": {"members": peer, "admins": peer}}
    else:
        if peer not in conv["members"]:
            raise HTTPException(400, "Cette personne n'est pas membre.")
        op = {("$addToSet" if body.action == "promote" else "$pull"): {"admins": peer}}
    await db.spv_conversations.update_one({"id": cid}, op)
    await notify(db, conv)
    if body.action == "add":
        await event(db, [peer], {"type": "updated", "conversation_id": cid})
    return {"ok": True}


@api.post("/conversations/{cid}/leave")
async def leave(cid: str, request: Request, user=Depends(chat_user)):
    db = request.app.state.db
    conv = await member(db, cid, user)
    if conv["kind"] not in ("group", "channel"):
        raise HTTPException(400, "Archivez plutôt cette discussion.")
    if conv["owner_id"] == user["id"]:
        raise HTTPException(400, "Le propriétaire doit supprimer le groupe plutôt que le quitter.")
    await db.spv_conversations.update_one({"id": cid}, {"$pull": {"members": user["id"], "admins": user["id"]}})
    await notify(db, conv)
    return {"ok": True}


@api.delete("/conversations/{cid}")
async def remove_conversation(cid: str, request: Request, user=Depends(chat_user)):
    db = request.app.state.db
    conv = await member(db, cid, user)
    if conv["kind"] in ("private", "saved"):
        await db.spv_messages.update_many(
            {"conversation_id": cid},
            {"$addToSet": {"hidden_for": user["id"]}},
        )
        await db.spv_preferences.update_one(
            {"user_id": user["id"], "conversation_id": cid},
            {"$set": {
                "deleted": True,
                "archived": False,
                "pinned": False,
                "draft": "",
                "force_unread": False,
                "read_at": now(),
            }},
            upsert=True,
        )
        members = conv.get("members") or []
        deleted_count = await db.spv_preferences.count_documents({
            "conversation_id": cid,
            "user_id": {"$in": members},
            "deleted": True,
        })
        if conv["kind"] == "saved" or (members and deleted_count >= len(set(members))):
            await db.spv_conversations.delete_one({"id": cid})
            await db.spv_messages.delete_many({"conversation_id": cid})
            await db.spv_preferences.delete_many({"conversation_id": cid})
    else:
        if conv["owner_id"] != user["id"]:
            raise HTTPException(403, "Seul le propriétaire peut supprimer cette discussion.")
        await db.spv_conversations.delete_one({"id": cid})
        await db.spv_messages.delete_many({"conversation_id": cid})
        await db.spv_preferences.delete_many({"conversation_id": cid})
    await notify(db, conv)
    return {"ok": True}


@api.get("/conversations/{cid}/messages")
async def messages(cid: str, request: Request, before: str = "", q: str = Query(default="", max_length=200),
                   limit: int = Query(default=50, ge=1, le=100), pinned_only: bool = False,
                   user=Depends(chat_user)):
    import re
    db = request.app.state.db
    conv = await member(db, cid, user)
    query = {
        "conversation_id": cid,
        "deleted": False,
        "hidden_for": {"$nin": [user["id"]]},
        "$or": [
            {"expires_at": {"$exists": False}}, {"expires_at": None},
            {"expires_at": {"$gt": datetime.now(timezone.utc)}},
        ],
    }
    if pinned_only:
        query["pinned"] = True
    if before:
        anchor = await get_message(db, conv, before)
        query["$and"] = [{"$or": [
            {"created_at": {"$lt": anchor["created_at"]}},
            {"created_at": anchor["created_at"], "id": {"$lt": anchor["id"]}},
        ]}]
    if q.strip():
        query.update({"text": {"$regex": re.escape(q.strip()), "$options": "i"}})
    rows = await db.spv_messages.find(query).sort([("created_at", -1), ("id", -1)]).limit(limit + 1).to_list(limit + 1)
    return {"items": await message_views(db, reversed(rows[:limit]), user["id"]),
            "has_more": len(rows) > limit}


@api.get("/conversations/{cid}/messages/{mid}")
async def message_by_id(cid: str, mid: str, request: Request, user=Depends(chat_user)):
    db = request.app.state.db
    conv = await member(db, cid, user)
    msg = await db.spv_messages.find_one({
        "id": mid, "conversation_id": cid, "deleted": False,
        "hidden_for": {"$nin": [user["id"]]},
        "$or": [
            {"expires_at": {"$exists": False}}, {"expires_at": None},
            {"expires_at": {"$gt": datetime.now(timezone.utc)}},
        ],
    })
    if not msg:
        raise HTTPException(404, "Message introuvable.")
    return (await message_views(db, [msg], user["id"]))[0]


@api.post("/conversations/{cid}/messages")
async def send(cid: str, body: MessageIn, request: Request, user=Depends(chat_user)):
    return await deliver_message(request.app.state.db, cid, body, user)


async def preview_auto_reply(db, conv, sender, incoming):
    """Only the local preview account can trigger replies from synthetic contacts."""
    if getattr(db, "name", "") != "spiloveure_local_development":
        return None
    if sender.get("username", "").casefold() != "preview_test_b02606":
        return None
    if conv.get("kind") != "private":
        return None
    for peer_id in conv.get("members", []):
        if peer_id == sender.get("id"):
            continue
        simulator = await db.users.find_one({
            "id": peer_id, "preview_auto_responder": True,
        })
        if not simulator:
            continue
        replies = simulator.get("preview_auto_replies") or [
            "Merci pour ton message ! Je suis bien là pour tester la discussion.",
            "J’ai bien reçu ta réponse. Tu peux aussi essayer les réactions et les pièces jointes.",
            "Oui, je te réponds automatiquement depuis ce profil de test.",
        ]
        reply_number = await db.spv_messages.count_documents({
            "conversation_id": conv["id"], "sender_id": peer_id,
            "client_id": {"$regex": "^preview-auto-"},
        })
        stamp = now()
        reply = {
            "conversation_id": conv["id"], "sender_id": peer_id,
            "client_id": f"preview-auto-{incoming['id']}",
            "id": identifier(), "sender_name": simulator.get("username", "Contact test"),
            "text": replies[reply_number % len(replies)], "attachments": [],
            "reply_to": incoming["id"], "forwarded_from": None, "silent": False,
            "created_at": stamp, "edited_at": None, "deleted": False,
            "reactions": {}, "pinned": False, "read_by": [peer_id],
        }
        await db.spv_messages.insert_one(reply)
        await db.spv_conversations.update_one(
            {"id": conv["id"]}, {"$set": {"updated_at": stamp}},
        )
        await notify(db, conv, "message", message_id=reply["id"], sender_id=peer_id)
        return reply
    return None


async def online_recipients(db, conv, sender_id):
    peer_ids = [member_id for member_id in conv.get("members", []) if member_id != sender_id]
    if not peer_ids:
        return []
    cutoff = datetime.now(timezone.utc) - timedelta(seconds=70)
    return [
        row["user_id"] async for row in db.spv_presence.find({
            "user_id": {"$in": peer_ids},
            "online_count": {"$gt": 0},
            "last_seen": {"$gt": cutoff},
        }, {"user_id": 1})
    ]


async def deliver_message(db, cid, body, user):
    uid = user["id"]
    conv = await member(db, cid, user)
    if conv["kind"] == "channel":
        administrator(conv, user)
    if conv["kind"] == "group" and (conv.get("permissions") or {}).get("send_messages") == "admins":
        administrator(conv, user)
    if conv["kind"] == "private":
        for peer in conv["members"]:
            if peer != uid:
                await allowed_pair(db, uid, peer)
                if not await privacy_rule_allows(db, peer, uid, "messages"):
                    raise HTTPException(403, "Ce membre n’accepte pas les messages de votre profil.")
    key = {"conversation_id": cid, "sender_id": uid, "client_id": body.client_id}
    previous = await db.spv_messages.find_one(key)
    if previous:
        return clean(previous)
    if not body.text.strip() and not body.attachments:
        raise HTTPException(400, "Écrivez un message ou ajoutez un fichier.")
    status_reply = None
    if body.status_reply_id:
        if conv["kind"] != "private":
            raise HTTPException(400, "Une réponse de statut doit être envoyée en privé.")
        status = await db.spv_statuses.find_one({
            "id": body.status_reply_id,
            "expires_at": {"$gt": datetime.now(timezone.utc)},
        })
        author_id = status.get("author_id") if status else None
        if not status or author_id == uid or author_id not in conv["members"]:
            raise HTTPException(404, "Ce statut n’est plus disponible.")
        if not await db.spv_contacts.find_one({
            "user_id": uid, "peer_id": author_id, "status": "accepted",
        }):
            raise HTTPException(404, "Ce statut n’est plus disponible.")
        status_reply = {
            "status_id": status["id"],
            "author_id": author_id,
            "author_name": status.get("author_name", "Membre"),
            "text": status.get("text", ""),
            "attachments": status.get("attachments") or [],
            "created_at": status.get("created_at"),
        }
    await rate_limit(db, uid)
    attachments = await attachments_checked(db, body.attachments, user, cid)
    if any((item.get("mime") or "").startswith("audio/") for item in attachments):
        if conv["kind"] == "private":
            for peer in conv["members"]:
                if peer != uid and not await privacy_rule_allows(db, peer, uid, "voice_messages"):
                    raise HTTPException(403, "Ce membre n’accepte pas les messages vocaux de votre profil.")
    if body.reply_to:
        await get_message(db, conv, body.reply_to)
    forwarded = None
    if body.forwarded_from:
        source = await db.spv_messages.find_one({"id": body.forwarded_from, "deleted": False})
        if not source:
            raise HTTPException(404, "Message à transférer introuvable.")
        await member(db, source["conversation_id"], user)
        if not await privacy_rule_allows(db, source["sender_id"], uid, "forwarded_messages"):
            raise HTTPException(403, "L’auteur de ce message interdit son transfert.")
        forwarded = source["id"]
    stamp = now()
    delivered_by = await online_recipients(db, conv, uid)
    msg = {
        **key, "id": identifier(), "sender_name": display_name(user),
        "text": body.text.strip(), "attachments": attachments, "reply_to": body.reply_to,
        "status_reply": status_reply, "forwarded_from": forwarded,
        "silent": body.silent, "created_at": stamp,
        "edited_at": None, "deleted": False, "reactions": {}, "pinned": False, "read_by": [uid],
        "delivered_by": delivered_by,
    }
    disappearing_seconds = int(conv.get("disappearing_seconds") or 0)
    if disappearing_seconds in (86400, 604800, 7776000):
        expiry = datetime.now(timezone.utc) + timedelta(seconds=disappearing_seconds)
        msg["expires_at"] = expiry
        attachment_ids = [item["id"] for item in attachments]
        if attachment_ids:
            await db.spv_files.update_many(
                {"id": {"$in": attachment_ids}, "scope": cid},
                {"$set": {"expires_at": expiry}},
            )
    try:
        await db.spv_messages.insert_one(msg)
    except DuplicateKeyError:
        return clean(await db.spv_messages.find_one(key))
    await db.spv_conversations.update_one({"id": cid}, {"$set": {"updated_at": stamp}})
    await db.spv_preferences.update_many(
        {"conversation_id": cid, "deleted": True},
        {"$set": {"deleted": False}},
    )
    await db.spv_preferences.update_one(
        {"user_id": uid, "conversation_id": cid}, {"$set": {"draft": "", "archived": False, "deleted": False}}, upsert=True,
    )
    await notify(db, conv, "message", message_id=msg["id"], sender_id=uid, silent=body.silent)
    if not body.silent:
        from messenger_delivery import enqueue_push
        await enqueue_push(db, conv, msg)
    await preview_auto_reply(db, conv, user, msg)
    return clean(msg)


@api.patch("/conversations/{cid}/messages/{mid}")
async def edit(cid: str, mid: str, body: TextIn, request: Request, user=Depends(chat_user)):
    db = request.app.state.db
    conv = await member(db, cid, user)
    msg = await get_message(db, conv, mid)
    if msg["sender_id"] != user["id"] or msg["deleted"]:
        raise HTTPException(403, "Seul l'auteur peut modifier ce message.")
    if not body.text.strip():
        raise HTTPException(400, "Le message ne peut pas être vide.")
    await db.spv_messages.update_one({"id": mid}, {"$set": {"text": body.text.strip(), "edited_at": now()}})
    await notify(db, conv)
    return clean(await db.spv_messages.find_one({"id": mid}))


@api.delete("/conversations/{cid}/messages/{mid}")
async def delete_message(
    cid: str, mid: str, request: Request,
    scope: str = Query(default="everyone", pattern="^(me|everyone)$"),
    user=Depends(chat_user),
):
    db = request.app.state.db
    conv = await member(db, cid, user)
    msg = await get_message(db, conv, mid)
    if msg.get("deleted"):
        return {"ok": True, "scope": scope}
    if scope == "me":
        await db.spv_messages.update_one(
            {"id": mid, "conversation_id": cid}, {"$addToSet": {"hidden_for": user["id"]}},
        )
        await event(db, [user["id"]], {"type": "updated", "conversation_id": cid, "message_id": mid})
        return {"ok": True, "scope": "me"}
    can_delete_everyone = (
        conv["kind"] in ("private", "saved")
        or msg["sender_id"] == user["id"]
        or (conv["kind"] in ("group", "channel") and (
            user["id"] in conv["admins"] or user["id"] == conv["owner_id"]
        ))
    )
    if not can_delete_everyone:
        raise HTTPException(403, "Vous ne pouvez pas supprimer ce message pour tout le monde.")
    await db.spv_messages.update_one({"id": mid}, {"$set": {
        "text": "", "attachments": [], "deleted": True, "reactions": {}, "pinned": False,
    }})
    await notify(db, conv, "updated", message_id=mid)
    return {"ok": True, "scope": "everyone"}


@api.post("/conversations/{cid}/messages/{mid}/reaction")
async def reaction(cid: str, mid: str, body: ReactionIn, request: Request, user=Depends(chat_user)):
    from messenger_social import toggle_reaction
    db = request.app.state.db
    conv = await member(db, cid, user)
    msg = await get_message(db, conv, mid)
    if msg["deleted"]:
        raise HTTPException(400, "Ce message a été supprimé.")
    result = await toggle_reaction(db.spv_messages, mid, body.emoji, user["id"])
    await notify(db, conv)
    return result


@api.post("/conversations/{cid}/messages/{mid}/pin")
async def pin(cid: str, mid: str, request: Request, user=Depends(chat_user)):
    db = request.app.state.db
    conv = await member(db, cid, user)
    if conv["kind"] in ("group", "channel"):
        administrator(conv, user)
    msg = await get_message(db, conv, mid)
    if msg["deleted"]:
        raise HTTPException(400, "Ce message a été supprimé.")
    await db.spv_messages.update_one({"id": mid}, {"$set": {"pinned": not msg.get("pinned", False)}})
    await notify(db, conv)
    return clean(await db.spv_messages.find_one({"id": mid}))


@api.post("/conversations/{cid}/messages/{mid}/played")
async def mark_message_played(cid: str, mid: str, request: Request, user=Depends(chat_user)):
    db = request.app.state.db
    conv = await member(db, cid, user)
    msg = await get_message(db, conv, mid)
    if msg.get("deleted"):
        raise HTTPException(400, "Message supprimé.")
    if msg.get("sender_id") == user["id"]:
        return {"ok": True, "recorded": False}
    await db.spv_messages.update_one(
        {"id": mid, "conversation_id": cid},
        {"$addToSet": {"played_by": user["id"]}},
    )
    await notify(db, conv, "message_played", message_id=mid, user_id=user["id"])
    return {"ok": True}


@api.post("/conversations/{cid}/read")
async def mark_read(cid: str, request: Request, user=Depends(chat_user)):
    db = request.app.state.db
    conv = await member(db, cid, user)
    stamp = now()
    await db.spv_preferences.update_one({"user_id": user["id"], "conversation_id": cid},
                                       {"$set": {"read_at": stamp, "force_unread": False}}, upsert=True)
    changed = await db.spv_messages.update_many({"conversation_id": cid, "created_at": {"$lte": stamp}},
                                               {"$addToSet": {
                                                   "read_by": user["id"],
                                                   "delivered_by": user["id"],
                                               }})
    if changed.modified_count:
        await notify(db, conv, "read", user_id=user["id"], read_at=stamp)
    return {"ok": True}


@api.post("/conversations/{cid}/delivered")
async def mark_delivered(cid: str, request: Request, user=Depends(chat_user)):
    db, uid = request.app.state.db, user["id"]
    conv = await member(db, cid, user)
    result = await db.spv_messages.update_many(
        {"conversation_id": cid, "sender_id": {"$ne": uid}, "deleted": {"$ne": True},
         "delivered_by": {"$ne": uid}},
        {"$addToSet": {"delivered_by": uid}},
    )
    if result.modified_count:
        await notify(db, conv, "delivered", user_id=uid)
    return {"ok": True}


@api.post("/conversations/{cid}/typing")
async def typing(cid: str, request: Request, user=Depends(chat_user)):
    db = request.app.state.db
    conv = await member(db, cid, user)
    cutoff = (datetime.now(timezone.utc) - timedelta(seconds=3)).isoformat()
    previous = await db.spv_presence.find_one({"user_id": user["id"]}) or {}
    if previous.get("typing_at", "") < cutoff:
        await db.spv_presence.update_one({"user_id": user["id"]}, {"$set": {"typing_at": now()}}, upsert=True)
        await notify(db, conv, "typing", user_id=user["id"], username=display_name(user))
    return {"ok": True}


@api.post("/socket-ticket")
async def socket_ticket(request: Request, user=Depends(chat_user)):
    return {"ticket": await ticket(request.app.state.db, user["id"], request.state.chat_session_id)}


@api.websocket("/ws")
async def socket(websocket: WebSocket, ticket: str = ""):
    db = websocket.app.state.db
    origin = websocket.headers.get("origin")
    from urllib.parse import urlsplit
    from cors_policy import is_user_app_origin
    if (
        origin
        and urlsplit(origin).netloc.lower() != websocket.headers.get("host", "").lower()
        and not is_user_app_origin(origin)
    ):
        await websocket.close(code=4403)
        return
    row = await db.spv_tickets.find_one_and_delete({
        "digest": hashlib.sha256(ticket.encode()).hexdigest(),
        "expires_at": {"$gt": datetime.now(timezone.utc)},
    })
    if not row:
        await websocket.close(code=4401)
        return
    from identity_core import CHAT_SESSION_HEARTBEAT_SECONDS, session_row, touch_chat_session
    if not await session_row(db, row.get("session_id")):
        await websocket.close(code=4401)
        return
    uid = row["user_id"]
    session_id = row["session_id"]
    await websocket.accept()
    cursor = ObjectId.from_datetime(datetime.now(timezone.utc))
    await db.spv_presence.update_one({"user_id": uid}, {
        "$inc": {"online_count": 1}, "$set": {"last_seen": now()},
    }, upsert=True)
    peers = {uid}
    async for conv in db.spv_conversations.find({"members": uid}).limit(300):
        peers.update(conv["members"])
    await event(db, peers, {"type": "presence"})
    loop = asyncio.get_running_loop()
    last_session_touch = loop.time()
    try:
        while True:
            # Recheck current account access: an open socket is not permanent authorization.
            user = await db.users.find_one({"id": uid})
            if not await session_row(db, session_id):
                await websocket.close(code=4403)
                return
            current_time = loop.time()
            if current_time - last_session_touch >= CHAT_SESSION_HEARTBEAT_SECONDS:
                await touch_chat_session(db, session_id)
                last_session_touch = current_time
            await db.spv_presence.update_one({"user_id": uid}, {"$set": {"last_seen": now()}}, upsert=True)
            rows = await db.spv_events.find({"recipients": uid, "_id": {"$gt": cursor}}).sort("_id", 1).limit(100).to_list(100)
            for row in rows:
                cursor = row["_id"]
                payload = row["payload"]
                cid = payload.get("conversation_id")
                if cid and not await db.spv_conversations.find_one({"id": cid, "members": uid}):
                    # Membership revocation never leaks future messages or typing events.
                    await websocket.send_json({"type": "updated"})
                    continue
                await websocket.send_json(payload)
            try:
                packet = await asyncio.wait_for(websocket.receive_json(), timeout=1)
                if packet.get("type") == "ping":
                    await websocket.send_json({"type": "pong"})
            except asyncio.TimeoutError:
                continue
    except (WebSocketDisconnect, RuntimeError, ValueError):
        return
    finally:
        await db.spv_presence.update_one({"user_id": uid, "online_count": {"$gt": 0}}, {
            "$inc": {"online_count": -1}, "$set": {"last_seen": now()},
        })
        await event(db, peers, {"type": "presence"})


from messenger_social import api as social_api  # noqa: E402
from messenger_files import api as files_api  # noqa: E402
from messenger_delivery import api as delivery_api  # noqa: E402
from messenger_stickers import api as stickers_api  # noqa: E402
from messenger_sticker_video import api as sticker_video_api  # noqa: E402
api.include_router(social_api)
api.include_router(files_api)
api.include_router(delivery_api)
api.include_router(stickers_api)
api.include_router(sticker_video_api)
