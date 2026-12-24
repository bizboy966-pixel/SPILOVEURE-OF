"""OTP-protected email and phone changes for account settings."""
from __future__ import annotations

import asyncio
import secrets
import re
from datetime import timedelta

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, EmailStr, Field, field_validator
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError

from auth import get_current_user
from email_delivery import VerificationEmailSender
from identity_core import digest, now, rate_limit, remote_key

router = APIRouter(prefix="/profile-security")
INVALID_CODE = "Code incorrect, expiré ou déjà utilisé. Demandez un nouveau code si nécessaire."
INVALID_FLOW = "Cette demande a expiré ou n’est plus valide. Recommencez."


class ChangeEmailIn(BaseModel):
    new_email: EmailStr


class ChangePhoneIn(BaseModel):
    phone: str = Field(min_length=6, max_length=20)

    @field_validator("phone")
    @classmethod
    def valid_phone(cls, value):
        value = value.strip()
        if not re.fullmatch(r"\+?[0-9][0-9\s().-]{4,19}", value):
            raise ValueError("Saisissez un numéro de téléphone valide.")
        return value


class FlowCodeIn(BaseModel):
    flow_id: str = Field(min_length=20, max_length=100)
    code: str = Field(pattern=r"^[0-9]{6}$")


class FlowIn(BaseModel):
    flow_id: str = Field(min_length=20, max_length=100)


async def _check_request_limits(db, request, user_id, purpose, destination):
    await rate_limit(db, f"profile-code-ip:{purpose}:{remote_key(request)}", 30, 600)
    await rate_limit(db, f"profile-code-user:{user_id}:{purpose}", 5, 3600)
    cooldown_id = "profile-code-cooldown:" + digest(f"{purpose}:{user_id}:{destination}")
    try:
        await db.identity_rate_limits.find_one_and_update(
            {"_id": cooldown_id, "next_at": {"$lte": now()}},
            {"$set": {"next_at": now() + timedelta(seconds=60),
                      "expires_at": now() + timedelta(hours=1)}},
            upsert=True,
            return_document=ReturnDocument.AFTER,
        )
    except DuplicateKeyError:
        raise HTTPException(429, "Patientez 60 secondes avant de demander un nouveau code.") from None


async def _issue_code(request, *, user_id, flow_id, purpose, recipient):
    db = request.app.state.db
    await _check_request_limits(db, request, user_id, purpose, recipient.lower())
    sender = getattr(request.app.state, "email_sender", None) or VerificationEmailSender()
    if not await asyncio.to_thread(sender.configured):
        raise HTTPException(503, "L’envoi des e-mails est indisponible. Veuillez réessayer plus tard.")

    challenge_id = secrets.token_urlsafe(24)
    code = f"{secrets.randbelow(1_000_000):06d}"
    timestamp = now()
    await db.identity_profile_codes.update_many(
        {"user_id": user_id, "purpose": purpose, "used": False},
        {"$set": {"status": "superseded"}},
    )
    await db.identity_profile_codes.insert_one({
        "id": challenge_id,
        "user_id": user_id,
        "flow_id": flow_id,
        "purpose": purpose,
        "email_digest": digest(recipient.lower()),
        "code_digest": digest(challenge_id + ":" + code),
        "attempts": 0,
        "used": False,
        "status": "pending",
        "created_at": timestamp,
        "expires_at": timestamp + timedelta(minutes=10),
    })
    try:
        await asyncio.to_thread(sender.send_verification, recipient, code)
    except Exception:
        await db.identity_profile_codes.update_one(
            {"id": challenge_id}, {"$set": {"status": "failed"}},
        )
        raise HTTPException(503, "L’e-mail n’a pas pu être envoyé. Veuillez réessayer plus tard.") from None
    await db.identity_profile_codes.update_one(
        {"id": challenge_id, "status": "pending"}, {"$set": {"status": "sent"}},
    )
    return challenge_id


async def _claim_code(db, *, challenge_id, flow_id, user_id, purpose, code):
    row = await db.identity_profile_codes.find_one_and_update(
        {"id": challenge_id, "flow_id": flow_id, "user_id": user_id,
         "purpose": purpose, "status": "sent", "used": False,
         "attempts": {"$lt": 5}, "expires_at": {"$gt": now()}},
        {"$inc": {"attempts": 1}},
        return_document=ReturnDocument.AFTER,
    )
    if not row or not secrets.compare_digest(
        row["code_digest"], digest(challenge_id + ":" + code),
    ):
        raise HTTPException(400, INVALID_CODE)
    claimed = await db.identity_profile_codes.update_one(
        {"id": challenge_id, "flow_id": flow_id, "user_id": user_id,
         "purpose": purpose, "status": "sent", "used": False,
         "attempts": row["attempts"], "expires_at": {"$gt": now()}},
        {"$set": {"used": True}},
    )
    if claimed.modified_count != 1:
        raise HTTPException(400, INVALID_CODE)


async def _current_flow(request, flow_id, user_id, kind):
    flow = await request.app.state.db.identity_profile_changes.find_one({
        "id": flow_id, "user_id": user_id, "kind": kind, "status": "pending",
        "expires_at": {"$gt": now()},
    })
    if not flow:
        raise HTTPException(400, INVALID_FLOW)
    return flow


async def _ensure_email_available(db, email, user_id):
    matches = await db.users.find({
        "email": {"$regex": "^" + re.escape(email) + "$", "$options": "i"},
        "id": {"$ne": user_id},
    }).limit(1).to_list(1)
    if matches:
        raise HTTPException(400, "Cet e-mail est déjà utilisé.")


@router.post("/email/request-old", status_code=202)
async def request_old_email_code(data: ChangeEmailIn, request: Request,
                                 user=Depends(get_current_user)):
    db = request.app.state.db
    current_email = user["email"].strip().lower()
    new_email = str(data.new_email).strip().lower()
    if new_email == current_email:
        raise HTTPException(400, "Saisissez une adresse e-mail différente.")
    await _ensure_email_available(db, new_email, user["id"])
    await db.identity_profile_changes.update_many(
        {"user_id": user["id"], "kind": "email", "status": "pending"},
        {"$set": {"status": "superseded"}},
    )
    flow_id = secrets.token_urlsafe(24)
    timestamp = now()
    await db.identity_profile_changes.insert_one({
        "id": flow_id, "user_id": user["id"], "kind": "email",
        "current_email": current_email, "new_email": new_email,
        "old_verified": False, "status": "pending",
        "created_at": timestamp, "expires_at": timestamp + timedelta(minutes=20),
    })
    challenge_id = await _issue_code(
        request, user_id=user["id"], flow_id=flow_id, purpose="email_change_old",
        recipient=current_email,
    )
    await db.identity_profile_changes.update_one(
        {"id": flow_id, "status": "pending"}, {"$set": {"old_challenge_id": challenge_id}},
    )
    return {"flow_id": flow_id, "expires_in": 1200, "resend_after": 60}


@router.post("/email/verify-old")
async def verify_old_email_code(data: FlowCodeIn, request: Request,
                                user=Depends(get_current_user)):
    db = request.app.state.db
    flow = await _current_flow(request, data.flow_id, user["id"], "email")
    if flow.get("old_verified"):
        return {"ok": True}
    current = await db.users.find_one({"id": user["id"]}, {"email": 1})
    if not current or current.get("email", "").lower() != flow["current_email"]:
        raise HTTPException(400, INVALID_FLOW)
    await _claim_code(
        db, challenge_id=flow.get("old_challenge_id", ""), flow_id=flow["id"],
        user_id=user["id"], purpose="email_change_old", code=data.code,
    )
    result = await db.identity_profile_changes.update_one(
        {"id": flow["id"], "user_id": user["id"], "status": "pending",
         "old_verified": False, "expires_at": {"$gt": now()}},
        {"$set": {"old_verified": True, "old_verified_at": now()}},
    )
    if result.modified_count != 1:
        raise HTTPException(400, INVALID_FLOW)
    return {"ok": True}


@router.post("/email/request-new", status_code=202)
async def request_new_email_code(data: FlowIn, request: Request,
                                user=Depends(get_current_user)):
    flow = await _current_flow(request, data.flow_id, user["id"], "email")
    if not flow.get("old_verified"):
        raise HTTPException(400, "Confirmez d’abord votre adresse e-mail actuelle.")
    challenge_id = await _issue_code(
        request, user_id=user["id"], flow_id=flow["id"], purpose="email_change_new",
        recipient=flow["new_email"],
    )
    await request.app.state.db.identity_profile_changes.update_one(
        {"id": flow["id"], "user_id": user["id"], "status": "pending",
         "old_verified": True, "expires_at": {"$gt": now()}},
        {"$set": {"new_challenge_id": challenge_id}},
    )
    return {"ok": True, "resend_after": 60}


@router.post("/email/verify-new")
async def verify_new_email_code(data: FlowCodeIn, request: Request,
                                user=Depends(get_current_user)):
    db = request.app.state.db
    flow = await _current_flow(request, data.flow_id, user["id"], "email")
    if not flow.get("old_verified") or not flow.get("new_challenge_id"):
        raise HTTPException(400, INVALID_FLOW)
    current = await db.users.find_one({"id": user["id"]}, {"email": 1})
    if not current or current.get("email", "").lower() != flow["current_email"]:
        raise HTTPException(400, INVALID_FLOW)
    await _claim_code(
        db, challenge_id=flow["new_challenge_id"], flow_id=flow["id"],
        user_id=user["id"], purpose="email_change_new", code=data.code,
    )
    await _ensure_email_available(db, flow["new_email"], user["id"])

    # The existing registration reservation index serializes email claims
    # against concurrent sign-ups and other profile changes.
    reservation = {"key": "email:" + flow["new_email"], "owner": flow["id"],
                   "expires_at": now() + timedelta(minutes=10)}
    try:
        await db.identity_registration_keys.insert_one(reservation)
    except DuplicateKeyError:
        raise HTTPException(400, "Cet e-mail est déjà utilisé.") from None
    try:
        result = await db.users.update_one(
            {"id": user["id"], "email": current["email"],
             "status": {"$nin": ["banned", "blocked", "deleted"]}},
            {"$set": {"email": flow["new_email"], "email_verified": True,
                      "email_verified_address": flow["new_email"], "email_verified_at": now()}},
        )
        if result.modified_count != 1:
            raise HTTPException(400, INVALID_FLOW)
    except DuplicateKeyError:
        raise HTTPException(400, "Cet e-mail est déjà utilisé.") from None
    finally:
        await db.identity_registration_keys.delete_one({"key": reservation["key"], "owner": flow["id"]})
    await db.identity_profile_changes.update_one(
        {"id": flow["id"], "status": "pending"},
        {"$set": {"status": "complete", "completed_at": now()}},
    )
    return {"ok": True, "email": flow["new_email"]}


@router.post("/phone/request", status_code=202)
async def request_phone_code(data: ChangePhoneIn, request: Request,
                             user=Depends(get_current_user)):
    db = request.app.state.db
    if data.phone == user.get("phone", ""):
        raise HTTPException(400, "Saisissez un numéro de téléphone différent.")
    await db.identity_profile_changes.update_many(
        {"user_id": user["id"], "kind": "phone", "status": "pending"},
        {"$set": {"status": "superseded"}},
    )
    flow_id = secrets.token_urlsafe(24)
    timestamp = now()
    current_email = user["email"].strip().lower()
    await db.identity_profile_changes.insert_one({
        "id": flow_id, "user_id": user["id"], "kind": "phone",
        "phone": data.phone, "email": current_email, "status": "pending",
        "created_at": timestamp, "expires_at": timestamp + timedelta(minutes=10),
    })
    challenge_id = await _issue_code(
        request, user_id=user["id"], flow_id=flow_id, purpose="phone_change",
        recipient=current_email,
    )
    await db.identity_profile_changes.update_one(
        {"id": flow_id, "status": "pending"}, {"$set": {"challenge_id": challenge_id}},
    )
    return {"flow_id": flow_id, "expires_in": 600, "resend_after": 60}


@router.post("/phone/verify")
async def verify_phone_code(data: FlowCodeIn, request: Request,
                            user=Depends(get_current_user)):
    db = request.app.state.db
    flow = await _current_flow(request, data.flow_id, user["id"], "phone")
    current = await db.users.find_one({"id": user["id"]}, {"email": 1})
    if not current or current.get("email", "").lower() != flow["email"]:
        raise HTTPException(400, INVALID_FLOW)
    await _claim_code(
        db, challenge_id=flow.get("challenge_id", ""), flow_id=flow["id"],
        user_id=user["id"], purpose="phone_change", code=data.code,
    )
    result = await db.users.update_one(
        {"id": user["id"], "email": current["email"],
         "status": {"$nin": ["banned", "blocked", "deleted"]}},
        {"$set": {"phone": flow["phone"]}},
    )
    if result.modified_count != 1:
        raise HTTPException(400, INVALID_FLOW)
    await db.identity_profile_changes.update_one(
        {"id": flow["id"], "status": "pending"},
        {"$set": {"status": "complete", "completed_at": now()}},
    )
    return {"ok": True, "phone": flow["phone"]}
