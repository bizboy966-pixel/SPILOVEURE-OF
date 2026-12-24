"""Contacts, privacy preferences and the community feed."""
from __future__ import annotations

import re
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field
from pymongo.errors import DuplicateKeyError

from messenger_core import (
    Attachment, ReactionIn, TextIn, PRIVACY_KEYS, allowed_pair,
    attachments_checked, default_privacy_rule, display_name, chat_user, clean, event,
    identifier, now, people_views, privacy_rule_allows, rate_limit,
)

api = APIRouter()


def is_emoji_reaction(value: str) -> bool:
    """Accept emoji grapheme sequences, including ZWJ, skin tones, and flags."""
    if not value or value != value.strip():
        return False
    has_emoji = False
    has_keycap = "\u20e3" in value
    for char in value:
        codepoint = ord(char)
        if (
            0x1F000 <= codepoint <= 0x1FAFF
            or 0x2600 <= codepoint <= 0x27FF
            or 0x2300 <= codepoint <= 0x23FF
            or 0x2B00 <= codepoint <= 0x2BFF
            or codepoint in {
                0x00A9, 0x00AE, 0x203C, 0x2049, 0x2122, 0x2139,
                0x2328, 0x23CF, 0x24C2, 0x3030, 0x303D, 0x3297, 0x3299,
            }
            or 0x2194 <= codepoint <= 0x2199
            or 0x21A9 <= codepoint <= 0x21AA
            or 0x23E9 <= codepoint <= 0x23FA
            or 0x25AA <= codepoint <= 0x25FE
            or 0x2934 <= codepoint <= 0x2935
            or 0x2B05 <= codepoint <= 0x2B07
            or 0x1F1E6 <= codepoint <= 0x1F1FF
        ):
            has_emoji = True
            continue
        if codepoint in (0x200D, 0xFE0E, 0xFE0F, 0x20E3) or 0x1F3FB <= codepoint <= 0x1F3FF or 0xE0020 <= codepoint <= 0xE007F:
            continue
        if has_keycap and char in "#*0123456789":
            continue
        return False
    return has_emoji or (has_keycap and any(char in "#*0123456789" for char in value))


async def notify_active_chat_users(db):
    active_users = await db.identity_chat_sessions.distinct("user_id", {
        "revoked": {"$ne": True}, "expires_at": {"$gt": datetime.now(timezone.utc)},
    })
    if active_users:
        await event(db, active_users, {"type": "feed"})


async def toggle_reaction(collection, mid, emoji, uid):
    if not is_emoji_reaction(emoji):
        raise HTTPException(400, "Réaction non prise en charge.")
    key = "reactions." + emoji
    # Atomic pull/add prevents lost updates from other participants.
    result = await collection.update_one({"id": mid, key: uid}, {"$pull": {key: uid}})
    if not result.modified_count:
        await collection.update_one({"id": mid}, {"$addToSet": {key: uid}})
    return clean(await collection.find_one({"id": mid}))


async def profile_list(db, ids, viewer_id=None):
    if not ids:
        return []
    rows = await db.users.find({"id": {"$in": ids}}, {
        "id": 1, "username": 1, "chat_username": 1, "avatar_url": 1, "profile_photo": 1,
    }).to_list(len(set(ids)))
    return await people_views(db, rows, viewer_id)


@api.get("/contacts")
async def contacts(request: Request, user=Depends(chat_user)):
    db, uid = request.app.state.db, user["id"]
    own = await db.spv_contacts.find({"user_id": uid}).to_list(500)
    incoming = await db.spv_contacts.find({"peer_id": uid, "status": "pending"}).to_list(500)
    blocks = await db.spv_blocks.find({"user_id": uid}).to_list(500)
    return {
        "contacts": await profile_list(db, [r["peer_id"] for r in own if r["status"] == "accepted"], uid),
        "requests": await profile_list(db, [r["user_id"] for r in incoming], uid),
        "sent": [r["peer_id"] for r in own if r["status"] == "pending"],
        "blocked": await profile_list(db, [r["peer_id"] for r in blocks], uid),
    }


@api.get("/contacts/search")
async def search_conversation_contacts(
    request: Request,
    q: str = Query(min_length=2, max_length=120),
    user=Depends(chat_user),
):
    """Search existing conversation participants without returning private identifiers."""
    db, uid = request.app.state.db, user["id"]
    query = q.strip().lstrip("@").casefold()
    if not query:
        return {"matches": []}

    conversations = await db.spv_conversations.find(
        {"members": uid}, {"members": 1},
    ).limit(300).to_list(300)
    candidate_ids = list({
        member
        for conversation in conversations
        for member in conversation.get("members", [])
        if isinstance(member, str) and member != uid
    })
    if not candidate_ids:
        return {"matches": []}

    escaped_query = re.escape(query)
    conditions = [
        {field: {"$regex": escaped_query, "$options": "i"}}
        for field in ("username", "chat_username", "account_username", "email")
    ]
    digits = re.sub(r"\D", "", q)
    if len(digits) >= 3 and not re.search(r"[^\d\s()+./-]", q):
        phone_pattern = "[^0-9]*".join(re.escape(digit) for digit in digits)
        conditions.append({"phone": {"$regex": phone_pattern}})

    matches = await db.users.find(
        {"id": {"$in": candidate_ids}, "$or": conditions},
        {"id": 1, "username": 1, "chat_username": 1, "avatar_url": 1, "profile_photo": 1},
    ).limit(50).to_list(50)
    return {"matches": await people_views(db, matches, uid)}


@api.post("/contacts/{peer}")
async def add_contact(peer: str, request: Request, user=Depends(chat_user)):
    db, uid = request.app.state.db, user["id"]
    if peer == uid or not await db.users.find_one({"id": peer}):
        raise HTTPException(400, "Destinataire invalide.")
    await allowed_pair(db, uid, peer)
    setting = await db.spv_settings.find_one({"user_id": peer}) or {}
    if not setting.get("allow_contacts", True):
        raise HTTPException(403, "Cette personne n'accepte pas les demandes de contact.")
    if not await privacy_rule_allows(db, peer, uid, "invitations", setting):
        raise HTTPException(403, "Cette personne n'accepte pas les invitations de votre profil.")
    await db.spv_contacts.update_one({"user_id": uid, "peer_id": peer}, {
        "$setOnInsert": {"status": "pending", "created_at": now()},
    }, upsert=True)
    await event(db, [peer], {"type": "updated"})
    return {"ok": True}


@api.post("/contacts/{peer}/accept")
async def accept_contact(peer: str, request: Request, user=Depends(chat_user)):
    db, uid = request.app.state.db, user["id"]
    await allowed_pair(db, uid, peer)
    request_row = await db.spv_contacts.find_one({"user_id": peer, "peer_id": uid, "status": "pending"})
    if not request_row:
        raise HTTPException(404, "Demande introuvable.")
    for first, second in [(uid, peer), (peer, uid)]:
        await db.spv_contacts.update_one({"user_id": first, "peer_id": second}, {
            "$set": {"status": "accepted", "created_at": now()},
        }, upsert=True)
    await event(db, [peer, uid], {"type": "updated"})
    return {"ok": True}


@api.delete("/contacts/{peer}")
async def delete_contact(peer: str, request: Request, user=Depends(chat_user)):
    db, uid = request.app.state.db, user["id"]
    await db.spv_contacts.delete_many({"$or": [
        {"user_id": uid, "peer_id": peer}, {"user_id": peer, "peer_id": uid},
    ]})
    await event(db, [uid, peer], {"type": "updated"})
    return {"ok": True}


class ChatUsernameIn(BaseModel):
    username: str = Field(min_length=2, max_length=60)


class ChatProfileDetailsIn(BaseModel):
    profile_name: str | None = Field(default=None, max_length=80)
    profile_first_name: str | None = Field(default=None, max_length=80)
    bio: str | None = Field(default=None, max_length=160)


@api.patch("/profile/details")
async def update_chat_profile_details(body: ChatProfileDetailsIn, request: Request, user=Depends(chat_user)):
    updates = body.model_dump(exclude_unset=True)
    if not updates:
        raise HTTPException(400, "Aucune information à enregistrer.")
    updates = {key: (value or "").strip() for key, value in updates.items()}
    db, uid = request.app.state.db, user["id"]
    await db.users.update_one({"id": uid}, {"$set": updates})
    recipients = {uid}
    async for conv in db.spv_conversations.find({"members": uid}, {"members": 1}):
        recipients.update(conv.get("members") or [])
    contacts = await db.spv_contacts.find({
        "$or": [{"user_id": uid}, {"peer_id": uid}],
    }, {"user_id": 1, "peer_id": 1}).to_list(2000)
    for row in contacts:
        recipients.add(row["peer_id"] if row.get("user_id") == uid else row["user_id"])
    await event(db, list(recipients), {"type": "profile"})
    return {"ok": True, **updates}


@api.patch("/profile")
async def update_chat_profile(body: ChatUsernameIn, request: Request, user=Depends(chat_user)):
    db, uid = request.app.state.db, user["id"]
    username = body.username.strip()
    username = re.sub(r"^(?:SPV@|@)", "", username, flags=re.IGNORECASE)
    if not re.fullmatch(r"[\w.-]{2,60}", username, flags=re.UNICODE):
        raise HTTPException(400, "Utilisez 2 à 60 lettres, chiffres, points, tirets ou tirets bas.")
    normalized = username.casefold()
    pattern = {"$regex": "^" + re.escape(username) + "$", "$options": "i"}
    owner = await db.users.find_one({
        "id": {"$ne": uid},
        "$or": [
            {"username": pattern},
            {"chat_username": pattern},
            {"chat_username_normalized": normalized},
        ],
    }, {"id": 1})
    if owner:
        raise HTTPException(409, "Ce nom d’utilisateur est déjà utilisé.")
    try:
        await db.users.update_one({"id": uid}, {"$set": {
            "chat_username": username,
            "chat_username_normalized": normalized,
            "chat_username_updated_at": now(),
        }})
    except DuplicateKeyError:
        raise HTTPException(409, "Ce nom d’utilisateur est déjà utilisé.") from None
    recipients = {uid}
    async for conv in db.spv_conversations.find({"members": uid}, {"members": 1}):
        recipients.update(conv.get("members") or [])
    contacts = await db.spv_contacts.find({
        "$or": [{"user_id": uid}, {"peer_id": uid}],
    }, {"user_id": 1, "peer_id": 1}).to_list(2000)
    for row in contacts:
        recipients.add(row["peer_id"] if row.get("user_id") == uid else row["user_id"])
    await event(db, list(recipients), {"type": "profile"})
    return {"username": username, "chat_username": username}


@api.post("/blocks/{peer}")
async def block(peer: str, request: Request, user=Depends(chat_user)):
    db, uid = request.app.state.db, user["id"]
    if peer == uid or not await db.users.find_one({"id": peer}):
        raise HTTPException(400, "Destinataire invalide.")
    await db.spv_blocks.update_one({"user_id": uid, "peer_id": peer}, {"$set": {"created_at": now()}}, upsert=True)
    await delete_contact(peer, request, user)
    return {"ok": True}


@api.delete("/blocks/{peer}")
async def unblock(peer: str, request: Request, user=Depends(chat_user)):
    await request.app.state.db.spv_blocks.delete_one({"user_id": user["id"], "peer_id": peer})
    return {"ok": True}


class ReportIn(BaseModel):
    user_id: str
    reason: str = Field(min_length=5, max_length=2000)


@api.post("/reports")
async def report(body: ReportIn, request: Request, user=Depends(chat_user)):
    db = request.app.state.db
    if body.user_id == user["id"] or not await db.users.find_one({"id": body.user_id}):
        raise HTTPException(400, "Compte à signaler invalide.")
    await rate_limit(db, user["id"], "spv_reports", 3)
    await db.spv_reports.insert_one({
        "id": identifier(), "sender_id": user["id"], "user_id": body.user_id,
        "reason": body.reason, "created_at": now(), "status": "open",
    })
    return {"ok": True}


class SettingsIn(BaseModel):
    show_presence: bool | None = None
    allow_contacts: bool | None = None
    appearance: str | None = Field(default=None, pattern="^(light|dark)$")
    message_color: str | None = Field(default=None, pattern="^(blue|green|gold|violet|rose|teal)$")
    font_scale: float | None = Field(default=None, ge=0.9, le=1.4)
    wallpaper: Literal["classic", "ocean", "garden", "lavender", "sunset"] | None = None
    display_name_color: Literal["default", "blue", "green", "gold", "violet", "rose", "teal"] | None = None
    bubble_radius: int | None = Field(default=None, ge=10, le=22)
    high_contrast: bool | None = None
    reduce_motion: bool | None = None
    auto_load_media: bool | None = None
    default_disappearing_seconds: int | None = Field(default=None, ge=0, le=7776000)


@api.get("/settings")
async def settings(request: Request, user=Depends(chat_user)):
    row = await request.app.state.db.spv_settings.find_one({"user_id": user["id"]}) or {}
    return {
        "show_presence": row.get("show_presence", True),
        "allow_contacts": row.get("allow_contacts", True),
        "appearance": row.get("appearance", "light"),
        "message_color": row.get("message_color", "green"),
        "font_scale": row.get("font_scale", 1),
        "wallpaper": row.get("wallpaper", "classic"),
        "display_name_color": row.get("display_name_color", "default"),
        "bubble_radius": row.get("bubble_radius", 10),
        "high_contrast": row.get("high_contrast", False),
        "reduce_motion": row.get("reduce_motion", False),
        "auto_load_media": row.get("auto_load_media", True),
        "default_disappearing_seconds": row.get("default_disappearing_seconds", 0),
    }


@api.patch("/settings")
async def set_settings(body: SettingsIn, request: Request, user=Depends(chat_user)):
    changes = body.model_dump(exclude_none=True)
    if changes.get("default_disappearing_seconds") not in (None, 0, 86400, 604800, 7776000):
        raise HTTPException(400, "Choisissez Désactivé, 24 heures, 7 jours ou 90 jours.")
    if changes:
        await request.app.state.db.spv_settings.update_one({"user_id": user["id"]}, {"$set": changes}, upsert=True)
    return await settings(request, user)


class PrivacyRuleIn(BaseModel):
    mode: Literal["everyone", "contacts", "nobody"]
    excluded_users: list[str] = Field(default_factory=list, max_length=500)


@api.get("/privacy")
async def privacy_settings(request: Request, user=Depends(chat_user)):
    row = await request.app.state.db.spv_settings.find_one({"user_id": user["id"]}) or {}
    stored = row.get("privacy_rules") or {}
    return {
        key: {
            "mode": (stored.get(key) or default_privacy_rule(row, key)).get("mode", "everyone"),
            "excluded_users": list((stored.get(key) or {}).get("excluded_users") or []),
        }
        for key in PRIVACY_KEYS
    }


@api.patch("/privacy/{key}")
async def update_privacy_rule(key: str, body: PrivacyRuleIn, request: Request, user=Depends(chat_user)):
    if key not in PRIVACY_KEYS:
        raise HTTPException(404, "Réglage de confidentialité introuvable.")
    db, uid = request.app.state.db, user["id"]
    excluded = list(dict.fromkeys(body.excluded_users)) if body.mode == "contacts" else []
    if uid in excluded:
        raise HTTPException(400, "Votre propre compte ne peut pas être une exception.")
    if excluded:
        rows = await db.spv_contacts.find({
            "$or": [
                {"user_id": uid, "peer_id": {"$in": excluded}, "status": "accepted"},
                {"peer_id": uid, "user_id": {"$in": excluded}, "status": "accepted"},
            ],
        }, {"user_id": 1, "peer_id": 1}).to_list(1000)
        accepted = {
            row["peer_id"] if row.get("user_id") == uid else row["user_id"]
            for row in rows
        }
        if set(excluded) - accepted:
            raise HTTPException(400, "Les exceptions doivent être des contacts acceptés.")
    await db.spv_settings.update_one(
        {"user_id": uid},
        {"$set": {
            f"privacy_rules.{key}": {"mode": body.mode, "excluded_users": excluded},
            **({"show_presence": body.mode != "nobody"} if key == "online_presence" else {}),
            **({"allow_contacts": body.mode != "nobody"} if key == "invitations" else {}),
        }},
        upsert=True,
    )
    return await privacy_settings(request, user)


class PostIn(BaseModel):
    title: str = Field(default="", max_length=180)
    content_type: Literal["article", "tip"] = "article"
    text: str = Field(default="", max_length=8000)
    visibility: str = Field(default="contacts", pattern="^(contacts|public)$")
    attachments: list[Attachment] = Field(default_factory=list, max_length=8)

class FeedReadIn(BaseModel):
    post_id: str = Field(min_length=1, max_length=100)

class StatusIn(BaseModel):
    text: str = Field(default="", max_length=800)
    attachments: list[Attachment] = Field(default_factory=list, max_length=1)
    background_color: str = Field(default="#0b1220", pattern="^#[0-9a-fA-F]{6}$")
    font_style: str = Field(default="classic", pattern="^(classic|serif|mono)$")
    music_title: str = Field(default="", max_length=160)
    music_artist: str = Field(default="", max_length=160)
    music_lyrics: str = Field(default="", max_length=400)
    music_display: str = Field(default="title", pattern="^(lyrics|vinyl|title)$")
    audio_start_seconds: float = Field(default=0, ge=0, le=7200)
    audio_clip_seconds: int = Field(default=0, ge=0, le=30)


class ChatProfilePhotoIn(BaseModel):
    data: str = Field(min_length=20, max_length=500_000)


async def visible_post(db, post_id, user):
    post = await db.spv_posts.find_one({"id": post_id})
    if not post:
        raise HTTPException(404, "Publication introuvable.")
    if not post.get("is_official"):
        await allowed_pair(db, user["id"], post["author_id"])
    if post["visibility"] != "public" and post["author_id"] != user["id"]:
        if not await db.spv_contacts.find_one({
            "user_id": user["id"], "peer_id": post["author_id"], "status": "accepted",
        }):
            raise HTTPException(404, "Publication introuvable.")
    return post


@api.get("/feed")
async def feed(request: Request, user=Depends(chat_user)):
    rows = await request.app.state.db.spv_posts.find({"is_official": True}).sort("created_at", -1).limit(100).to_list(100)
    return [clean(row) for row in rows]


async def feed_unread_count(db, uid):
    read = await db.spv_feed_reads.find_one({"user_id": uid})
    query = {"is_official": True}
    if read and read.get("created_at") is not None:
        query["created_at"] = {"$gt": read["created_at"]}
    return await db.spv_posts.count_documents(query)


@api.get("/feed/unread-count")
async def unread_feed_count(request: Request, user=Depends(chat_user)):
    db, uid = request.app.state.db, user["id"]
    return {
        "count": await feed_unread_count(db, uid),
        "can_publish": user.get("role") == "admin",
    }


@api.post("/feed/read")
async def mark_feed_read(body: FeedReadIn, request: Request, user=Depends(chat_user)):
    db = request.app.state.db
    post = await db.spv_posts.find_one({"id": body.post_id, "is_official": True})
    if not post:
        raise HTTPException(404, "Actualité introuvable.")
    await db.spv_feed_reads.update_one(
        {"user_id": user["id"]}, {"$max": {"created_at": post["created_at"]}}, upsert=True,
    )
    return {"count": await feed_unread_count(db, user["id"])}


@api.post("/feed")
async def publish(body: PostIn, request: Request, user=Depends(chat_user)):
    db = request.app.state.db
    if user.get("role") != "admin":
        raise HTTPException(403, "Seuls les administrateurs peuvent publier une actualité SPILOVEURE.")
    if not body.title.strip() and not body.text.strip() and not body.attachments:
        raise HTTPException(400, "Votre publication est vide.")
    await rate_limit(db, user["id"], "spv_posts", 5)
    attachments = await attachments_checked(db, body.attachments, user, "feed")
    row = {
        "id": identifier(), "author_id": user["id"], "sender_id": user["id"],
        "author_name": "SPILOVEURE", "title": body.title.strip(),
        "content_type": body.content_type, "text": body.text.strip(),
        "visibility": "public", "is_official": True,
        "attachments": attachments, "created_at": now(),
        "reactions": {}, "comments": [],
    }
    await db.spv_posts.insert_one(row)
    await notify_active_chat_users(db)
    return clean(row)


@api.post("/feed/{post_id}/reaction")
async def react_post(post_id: str, body: ReactionIn, request: Request, user=Depends(chat_user)):
    db = request.app.state.db
    post = await visible_post(db, post_id, user)
    result = await toggle_reaction(db.spv_posts, post_id, body.emoji, user["id"])
    await event(db, [post["author_id"]], {"type": "feed"})
    return result


@api.post("/feed/{post_id}/comments")
async def comment(post_id: str, body: TextIn, request: Request, user=Depends(chat_user)):
    db = request.app.state.db
    post = await visible_post(db, post_id, user)
    if not body.text.strip():
        raise HTTPException(400, "Votre commentaire est vide.")
    if len(post["comments"]) >= 500:
        raise HTTPException(400, "Limite de commentaires atteinte.")
    await rate_limit(db, user["id"], "spv_comment_limits", 20)
    await db.spv_comment_limits.insert_one({
        "sender_id": user["id"], "created_at": now(),
        "expires_at": datetime.now(timezone.utc) + timedelta(minutes=2),
    })
    await db.spv_posts.update_one({"id": post_id, "comments.499": {"$exists": False}}, {"$push": {"comments": {
        "id": identifier(), "user_id": user["id"], "username": display_name(user),
        "text": body.text.strip(), "created_at": now(),
    }}})
    await event(db, [post["author_id"]], {"type": "feed"})
    return clean(await db.spv_posts.find_one({"id": post_id}))


@api.delete("/feed/{post_id}")
async def delete_post(post_id: str, request: Request, user=Depends(chat_user)):
    db = request.app.state.db
    post = await db.spv_posts.find_one({"id": post_id, "author_id": user["id"]})
    if not post:
        raise HTTPException(404, "Publication introuvable.")
    await db.spv_posts.delete_one({"id": post_id, "author_id": user["id"]})
    if post.get("is_official"):
        await notify_active_chat_users(db)
    return {"ok": True}


@api.get("/statuses")
async def statuses(request: Request, user=Depends(chat_user)):
    db, uid = request.app.state.db, user["id"]
    contacts = await db.spv_contacts.find({"user_id": uid, "status": "accepted"}).to_list(500)
    blocked = await db.spv_blocks.find({"$or": [{"user_id": uid}, {"peer_id": uid}]}).to_list(1000)
    excluded = {row["peer_id"] if row["user_id"] == uid else row["user_id"] for row in blocked}
    authors = {uid, *(row["peer_id"] for row in contacts)} - excluded
    expires_after = datetime.now(timezone.utc)
    rows = await db.spv_statuses.find({
        "author_id": {"$in": list(authors)}, "expires_at": {"$gt": expires_after},
    }).sort("created_at", -1).limit(500).to_list(500)
    rows = [
        row for row in rows
        if all(
            (attachment.get("mime") or "").startswith(("image/", "video/", "audio/"))
            for attachment in row.get("attachments", [])
        )
    ]
    profile_rows = await profile_list(db, list({row["author_id"] for row in rows}), uid)
    profiles = {profile["id"]: profile for profile in profile_rows}
    result = []
    own_statuses = [row for row in rows if row["author_id"] == uid]
    viewer_ids = {
        viewer_id
        for row in own_statuses
        for viewer_id in (row.get("viewed_by") or [])
        if viewer_id != uid
    }
    viewer_profiles = await profile_list(db, list(viewer_ids), uid)
    viewers_by_id = {profile["id"]: profile for profile in viewer_profiles}
    for row in rows:
        item = clean(row)
        profile = profiles.get(row["author_id"], {})
        viewers = row.get("viewed_by") or []
        likes = row.get("liked_by") or []
        if row["author_id"] != uid and not await privacy_rule_allows(
            db, row["author_id"], uid, "saved_music",
        ):
            for key in ("music_title", "music_artist", "music_lyrics"):
                item.pop(key, None)
            item["attachments"] = [
                attachment for attachment in item.get("attachments", [])
                if not (attachment.get("mime") or "").startswith("audio/")
            ]
        item.update({
            "author_name": profile.get("username") or row.get("author_name", "Membre"),
            "author_avatar": profile.get("avatar", ""),
            "viewed_by_me": uid in viewers,
            "views_count": len(viewers),
            "likes_count": len(likes),
            "liked_by_me": uid in likes,
        })
        if row["author_id"] == uid:
            item["viewers"] = [
                viewers_by_id[viewer_id]
                for viewer_id in viewers
                if viewer_id != uid and viewer_id in viewers_by_id
            ]
        else:
            item.pop("viewed_by", None)
            item.pop("viewers", None)
        item.pop("liked_by", None)
        result.append(item)
    return result


async def visible_status(db, status_id, user):
    row = await db.spv_statuses.find_one({
        "id": status_id, "expires_at": {"$gt": datetime.now(timezone.utc)},
    })
    if not row:
        raise HTTPException(404, "Statut introuvable ou expiré.")
    if row["author_id"] != user["id"]:
        await allowed_pair(db, user["id"], row["author_id"])
        if not await db.spv_contacts.find_one({
            "user_id": user["id"], "peer_id": row["author_id"], "status": "accepted",
        }):
            raise HTTPException(404, "Statut introuvable ou expiré.")
    return row


@api.post("/statuses")
async def publish_status(body: StatusIn, request: Request, user=Depends(chat_user)):
    db, uid = request.app.state.db, user["id"]
    if not body.text.strip() and not body.attachments:
        raise HTTPException(400, "Ajoutez un texte ou une photo.")
    if any(not (item.mime.startswith("image/") or item.mime.startswith("video/") or item.mime.startswith("audio/")) for item in body.attachments):
        raise HTTPException(400, "Les statuts acceptent uniquement des photos, vidéos ou audios.")
    await rate_limit(db, uid, "spv_statuses", 10)
    attachments = await attachments_checked(db, body.attachments, user, "feed")
    stamp = now()
    row = {
        "id": identifier(), "author_id": uid, "sender_id": uid,
        "author_name": display_name(user), "text": body.text.strip(),
        "background_color": body.background_color, "font_style": body.font_style,
        "music_title": body.music_title.strip(), "music_artist": body.music_artist.strip(),
        "music_lyrics": body.music_lyrics.strip(), "music_display": body.music_display,
        "audio_start_seconds": body.audio_start_seconds, "audio_clip_seconds": body.audio_clip_seconds,
        "attachments": attachments, "created_at": stamp,
        "expires_at": datetime.now(timezone.utc) + timedelta(hours=24),
        "viewed_by": [], "liked_by": [],
    }
    await db.spv_statuses.insert_one(row)
    peers = await db.spv_contacts.find({"user_id": uid, "status": "accepted"}).to_list(500)
    await event(db, [uid, *[item["peer_id"] for item in peers]], {"type": "status"})
    result = clean(row)
    result.update({
        "author_avatar": user.get("profile_photo", ""), "viewed_by_me": False,
        "views_count": 0, "likes_count": 0, "liked_by_me": False, "viewers": [],
    })
    return result


@api.post("/statuses/{status_id}/like")
async def toggle_status_like(status_id: str, request: Request, user=Depends(chat_user)):
    db, uid = request.app.state.db, user["id"]
    row = await visible_status(db, status_id, user)
    if row["author_id"] == uid:
        raise HTTPException(400, "Vous ne pouvez pas aimer votre propre statut.")
    await rate_limit(db, uid, "spv_status_likes", 60)
    result = await db.spv_statuses.update_one(
        {"id": status_id, "liked_by": uid}, {"$pull": {"liked_by": uid}},
    )
    liked = not bool(result.modified_count)
    if liked:
        await db.spv_statuses.update_one({"id": status_id}, {"$addToSet": {"liked_by": uid}})
    updated = await db.spv_statuses.find_one({"id": status_id})
    await event(db, [row["author_id"]], {"type": "status"})
    return {"liked_by_me": liked, "likes_count": len(updated.get("liked_by") or [])}


@api.post("/statuses/{status_id}/view")
async def view_status(status_id: str, request: Request, user=Depends(chat_user)):
    db, uid = request.app.state.db, user["id"]
    row = await visible_status(db, status_id, user)
    if row["author_id"] != uid:
        await db.spv_statuses.update_one({"id": status_id}, {"$addToSet": {"viewed_by": uid}})
        row = await db.spv_statuses.find_one({"id": status_id})
        await event(db, [row["author_id"]], {"type": "status"})
    return {"ok": True, "views_count": len(row.get("viewed_by") or [])}


@api.delete("/statuses/{status_id}")
async def delete_status(status_id: str, request: Request, user=Depends(chat_user)):
    db, uid = request.app.state.db, user["id"]
    result = await db.spv_statuses.delete_one({"id": status_id, "author_id": uid})
    if not result.deleted_count:
        raise HTTPException(404, "Statut introuvable.")
    peers = await db.spv_contacts.find({"user_id": uid, "status": "accepted"}).to_list(500)
    await event(db, [uid, *[item["peer_id"] for item in peers]], {"type": "status"})
    return {"ok": True}


@api.post("/profile-photo")
async def upload_chat_profile_photo(body: ChatProfilePhotoIn, request: Request, user=Depends(chat_user)):
    raw = body.data.strip()
    if not raw.startswith("data:image/"):
        raise HTTPException(400, "Format d'image invalide.")
    try:
        header, encoded = raw.split(",", 1)
        mime = header.split(";")[0].removeprefix("data:")
        if mime not in {"image/jpeg", "image/png", "image/webp"}:
            raise ValueError("unsupported image")
        import base64
        decoded = base64.b64decode(encoded, validate=True)
    except Exception:
        raise HTTPException(400, "Image invalide. Utilisez JPEG, PNG ou WEBP.") from None
    if len(decoded) > 300 * 1024:
        raise HTTPException(400, "Photo trop lourde. La limite est de 300 Ko.")
    db, uid = request.app.state.db, user["id"]
    await db.users.update_one({"id": uid}, {"$set": {
        "profile_photo": raw, "profile_photo_updated_at": now(),
    }})
    peers = await db.spv_contacts.find({"user_id": uid, "status": "accepted"}).to_list(500)
    await event(db, [uid, *[item["peer_id"] for item in peers]], {"type": "profile"})
    return {"ok": True, "profile_photo": raw}


@api.delete("/profile-photo")
async def delete_chat_profile_photo(request: Request, user=Depends(chat_user)):
    db, uid = request.app.state.db, user["id"]
    await db.users.update_one({"id": uid}, {"$unset": {"profile_photo": "", "profile_photo_updated_at": ""}})
    peers = await db.spv_contacts.find({"user_id": uid, "status": "accepted"}).to_list(500)
    await event(db, [uid, *[item["peer_id"] for item in peers]], {"type": "profile"})
    return {"ok": True}


from datetime import datetime, timedelta, timezone  # noqa: E402
