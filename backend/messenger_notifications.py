"""Chat-only notification preferences, previews and personal unread markers."""
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from messenger_core import allowed_pair, chat_user, event, get_message, member, person, rate_limit

api = APIRouter()
DEFAULTS = {
    "enabled": True, "sound_enabled": True, "preview": True,
    "sound": "default", "custom_name": "",
    "private_enabled": True, "groups_enabled": True, "channels_enabled": True,
    "stories_enabled": False, "reactions_enabled": True,
    "private_exceptions": {}, "groups_exceptions": {},
    "channels_exceptions": {}, "stories_exceptions": {},
    "call_vibration": "default", "call_sound": "default",
    "show_badge": True, "include_muted": False, "count_unread": True,
    "in_app_sound": True, "in_app_vibration": True, "in_app_preview": True,
    "in_chat_sound": True, "on_screen_notifications": True,
    "contact_joined": True, "pinned_messages": True,
    "keep_app_active": True, "background_connection": True,
    "repeat_interval_minutes": 60,
}


class NotificationSettingsIn(BaseModel):
    enabled: bool | None = None
    sound_enabled: bool | None = None
    preview: bool | None = None
    sound: Literal["default", "chime", "bell", "soft", "bright", "bubble", "pulse", "marimba", "custom"] | None = None
    sound_private: Literal["default", "chime", "bell", "soft", "bright", "bubble", "pulse", "marimba", "custom"] | None = None
    sound_group: Literal["default", "chime", "bell", "soft", "bright", "bubble", "pulse", "marimba", "custom"] | None = None
    custom_name: str | None = Field(default=None, max_length=120)
    inherit: bool | None = None
    private_enabled: bool | None = None
    groups_enabled: bool | None = None
    channels_enabled: bool | None = None
    stories_enabled: bool | None = None
    reactions_enabled: bool | None = None
    private_exceptions: dict[str, bool] | None = Field(default=None, max_length=200)
    groups_exceptions: dict[str, bool] | None = Field(default=None, max_length=200)
    channels_exceptions: dict[str, bool] | None = Field(default=None, max_length=200)
    stories_exceptions: dict[str, bool] | None = Field(default=None, max_length=200)
    call_vibration: Literal["default", "on", "off"] | None = None
    call_sound: Literal["default", "chime", "bell", "soft", "bright", "bubble", "pulse", "marimba", "custom"] | None = None
    show_badge: bool | None = None
    include_muted: bool | None = None
    count_unread: bool | None = None
    in_app_sound: bool | None = None
    in_app_vibration: bool | None = None
    in_app_preview: bool | None = None
    in_chat_sound: bool | None = None
    on_screen_notifications: bool | None = None
    contact_joined: bool | None = None
    pinned_messages: bool | None = None
    keep_app_active: bool | None = None
    background_connection: bool | None = None
    repeat_interval_minutes: Literal[0, 5, 10, 15, 30, 60, 120] | None = None


async def validate_notification_exceptions(db, uid, changes):
    categories = {
        "private_exceptions": "private",
        "groups_exceptions": "group",
        "channels_exceptions": "channel",
    }
    for field, kind in categories.items():
        overrides = changes.get(field)
        if overrides is None or not overrides:
            continue
        ids = list(overrides)
        rows = await db.spv_conversations.find({
            "id": {"$in": ids}, "members": uid, "kind": kind,
            "is_saved": {"$ne": True},
        }).to_list(len(ids))
        if len(rows) != len(ids):
            raise HTTPException(400, "Une exception ne correspond pas à une conversation de cette catégorie.")

    overrides = changes.get("stories_exceptions")
    if overrides:
        ids = list(overrides)
        contacts = await db.spv_contacts.find({
            "user_id": uid, "peer_id": {"$in": ids}, "status": "accepted",
        }).to_list(len(ids))
        known = {row["peer_id"] for row in contacts}
        # Existing private conversations are also valid story recipients.
        conversations = await db.spv_conversations.find({
            "members": {"$all": [uid]}, "kind": "private",
        }).to_list(300)
        for conversation in conversations:
            known.update(member_id for member_id in conversation.get("members", []) if member_id != uid)
        if not set(ids).issubset(known):
            raise HTTPException(400, "Une exception de story ne correspond pas à un contact connu.")


async def notification_settings(db, uid, cid=None):
    global_row = await db.spv_settings.find_one({"user_id": uid}) or {}
    general = DEFAULTS | global_row.get("notifications", {})
    # Existing users keep their former general sound until they choose
    # separate defaults for private chats and groups/channels.
    general["sound_private"] = general.get("sound_private", general["sound"])
    general["sound_group"] = general.get("sound_group", general["sound"])
    if not cid:
        return general
    conversation = await db.spv_conversations.find_one({"id": cid}, {"kind": 1}) or {}
    pref = await db.spv_preferences.find_one({"user_id": uid, "conversation_id": cid}) or {}
    custom = pref.get("notifications", {})
    inherited = custom.get("inherit", True)
    effective = general if inherited else DEFAULTS | custom
    if inherited:
        sound_key = "sound_private" if conversation.get("kind") in ("private", "saved") else "sound_group"
        effective = {**effective, "sound": general[sound_key]}
    return {**effective, "inherit": inherited}


async def effective_notifications(db, uid, cid):
    global_settings = await notification_settings(db, uid)
    settings = await notification_settings(db, uid, cid)
    conversation = await db.spv_conversations.find_one({"id": cid}, {"kind": 1}) or {}
    pref = await db.spv_preferences.find_one({"user_id": uid, "conversation_id": cid}) or {}
    kind = conversation.get("kind")
    category = {
        "private": "private",
        "group": "groups",
        "channel": "channels",
    }.get(kind)
    category_enabled = True
    if category:
        category_enabled = bool(global_settings.get(f"{category}_enabled", True))
        overrides = global_settings.get(f"{category}_exceptions") or {}
        if cid in overrides:
            category_enabled = bool(overrides[cid])
    # A global off switch and legacy conversation mute always take precedence.
    settings["enabled"] = (
        global_settings["enabled"] and category_enabled and settings["enabled"]
        and not pref.get("muted", False)
    )
    settings["category_enabled"] = category_enabled
    settings["scope"] = "global" if settings.get("inherit", True) else cid
    return settings


@api.get("/notification-settings")
async def get_settings(request: Request, user=Depends(chat_user)):
    return await notification_settings(request.app.state.db, user["id"])


@api.patch("/notification-settings")
async def patch_settings(body: NotificationSettingsIn, request: Request, user=Depends(chat_user)):
    changes = body.model_dump(exclude_none=True, exclude={"inherit"})
    db, uid = request.app.state.db, user["id"]
    if changes:
        await validate_notification_exceptions(db, uid, changes)
        await db.spv_settings.update_one({"user_id": uid}, {
            "$set": {f"notifications.{key}": value for key, value in changes.items()},
        }, upsert=True)
        await event(db, [uid], {"type": "notification_preferences"})
    return await notification_settings(db, uid)


@api.post("/notification-settings/reset")
async def reset_settings(request: Request, user=Depends(chat_user)):
    db, uid = request.app.state.db, user["id"]
    await db.spv_settings.update_one({"user_id": uid}, {"$unset": {"notifications": ""}})
    await db.spv_preferences.update_many({"user_id": uid}, {"$unset": {"notifications": ""}})
    await event(db, [uid], {"type": "notification_preferences"})
    return await notification_settings(db, uid)


@api.get("/conversations/{cid}/notification-settings")
async def get_conversation_settings(cid: str, request: Request, user=Depends(chat_user)):
    await member(request.app.state.db, cid, user)
    return await notification_settings(request.app.state.db, user["id"], cid)


@api.patch("/conversations/{cid}/notification-settings")
async def patch_conversation_settings(cid: str, body: NotificationSettingsIn, request: Request, user=Depends(chat_user)):
    db, uid = request.app.state.db, user["id"]
    await member(db, cid, user)
    changes = body.model_dump(exclude_none=True)
    if changes:
        await db.spv_preferences.update_one({"user_id": uid, "conversation_id": cid}, {
            "$set": {f"notifications.{key}": value for key, value in changes.items()},
        }, upsert=True)
        await event(db, [uid], {"type": "notification_preferences", "conversation_id": cid})
    return await notification_settings(db, uid, cid)


@api.get("/conversations/{cid}/messages/{mid}/notification")
async def notification_preview(cid: str, mid: str, request: Request, user=Depends(chat_user)):
    db, uid = request.app.state.db, user["id"]
    conv = await member(db, cid, user)
    message = await get_message(db, conv, mid)
    if message.get("deleted") or message["sender_id"] == uid or message.get("silent"):
        raise HTTPException(404, "Notification indisponible.")
    await allowed_pair(db, uid, message["sender_id"])
    settings = await effective_notifications(db, uid, cid)
    if not settings["enabled"]:
        return {"enabled": False}
    sender = await db.users.find_one({"id": message["sender_id"]})
    if not sender:
        raise HTTPException(404, "Notification indisponible.")
    profile = await person(db, sender, uid)
    attachments = message.get("attachments") or []
    text = message.get("text") or ("Message vocal" if any(
        file.get("mime", "").startswith("audio/") for file in attachments
    ) else "Photo" if any(file.get("mime", "").startswith("image/") for file in attachments)
        else "Pièce jointe" if attachments else "Nouveau message")
    return {
        "enabled": True, "conversation_id": cid, "message_id": mid,
        "title": profile["username"] if settings["preview"] else "SPILOVEURE Chat",
        "body": text[:300] if settings["preview"] else "Vous avez reçu un nouveau message.",
        "avatar": profile.get("avatar") if settings["preview"] else None,
        "conversation_title": conv.get("title") if conv["kind"] != "private" and settings["preview"] else None,
        "settings": settings,
    }


@api.post("/conversations/{cid}/unread")
async def mark_unread(cid: str, request: Request, user=Depends(chat_user)):
    db, uid = request.app.state.db, user["id"]
    await member(db, cid, user)
    await rate_limit(db, uid, "spv_unread", 60)
    await db.spv_preferences.update_one({"user_id": uid, "conversation_id": cid}, {
        "$set": {"force_unread": True},
    }, upsert=True)
    # Personal reminder only: never revoke the recipient's actual read receipts.
    await event(db, [uid], {"type": "updated", "conversation_id": cid})
    return {"ok": True}
