"""Biz-transPay live catalog helpers (doc https://biz-transpay.com/integration/docs).

Operators, currencies and payment flows (USSD / OTP / push) come from
GET /mobile-money/operators?direction=deposit|payout. Activation price in a
non-FCFA currency = BTP exchange quote of 2 650 XOF."""
from __future__ import annotations

import asyncio
import logging
import math
import time
import uuid
from datetime import datetime, timezone
from typing import Optional

log = logging.getLogger("biztranspay.catalog")

CATALOG_TTL = 300
RATE_TTL = 3600
FCFA = {"XOF", "XAF"}
_CATALOG: dict[str, tuple[float, list]] = {}
_RATES: dict[str, tuple[float, int]] = {}


def _norm_flow(raw: dict) -> dict:
    pf = raw.get("payment_flow") if isinstance(raw.get("payment_flow"), dict) else {}

    def g(k):
        return pf.get(k) if k in pf else raw.get(k)

    tpl = g("ussd_template") or ""
    return {
        "kind": str(g("kind") or ("ussd" if tpl else "push")).lower(),
        "before_submit": bool(g("before_submit")),
        "otp_required": bool(g("otp_required") or g("requires_otp")),
        "otp_request_before_submit": bool(g("otp_request_before_submit")),
        "ussd_template": tpl,
        "address_required": bool(g("address_required")),
    }


def _catalog_rows(payload) -> list[dict]:
    """Unwrap common API envelopes without assuming a fixed provider payload."""
    if isinstance(payload, list):
        rows = []
        for row in payload:
            if not isinstance(row, dict):
                continue
            nested = row.get("operators")
            if isinstance(nested, list):
                country = row.get("code") or row.get("country_code") or row.get("country")
                rows.extend({
                    **operator,
                    "country": operator.get("country") or operator.get("country_code") or country,
                    "currency": operator.get("currency") or row.get("currency"),
                } for operator in nested if isinstance(operator, dict))
            else:
                rows.append(row)
        return rows
    if not isinstance(payload, dict):
        return []

    for key in ("operators", "items", "results", "routes"):
        value = payload.get(key)
        if isinstance(value, list):
            return _catalog_rows(value)
        if isinstance(value, dict):
            rows = _catalog_rows(value)
            if rows:
                return rows

    countries = payload.get("countries")
    if isinstance(countries, list):
        return _catalog_rows(countries)

    for key in ("data", "result", "response", "payload"):
        value = payload.get(key)
        if isinstance(value, (dict, list)):
            rows = _catalog_rows(value)
            if rows:
                return rows
    return []


def parse_catalog(jd) -> list[dict]:
    items = _catalog_rows(jd)
    out = []
    for o in items:
        if not isinstance(o, dict):
            continue
        code = o.get("code") or o.get("operator") or o.get("operator_code")
        cc = o.get("country") or o.get("country_code") or ""
        if isinstance(cc, dict):
            cc = cc.get("code") or ""
        if not code or not cc:
            continue
        if o.get("active") is False or o.get("enabled") is False or o.get("available") is False:
            continue
        out.append({
            "code": str(code),
            "country": str(cc).upper()[:2],
            "currency": str(o.get("currency") or "XOF").upper(),
            "label": str(o.get("name") or o.get("label") or o.get("operator_name")
                         or o.get("display_name") or code),
            "flow": _norm_flow(o),
        })
    return out


async def fetch_catalog(db, direction: str, force: bool = False, strict: bool = False) -> list[dict]:
    from biztranspay import _get, _get_public_key, _get_secret_key
    now = time.time()
    hit = _CATALOG.get(direction)
    if hit and not force and not strict and now - hit[0] < CATALOG_TTL:
        return hit[1]
    sk, pk = await _get_secret_key(db), await _get_public_key(db)
    if sk and pk:
        try:
            r = await _get(f"/mobile-money/operators?direction={direction}", sk, pk)
            if r.status_code < 400:
                items = parse_catalog(r.json())
                _CATALOG[direction] = (now, items)
                await db.app_settings.update_one(
                    {"key": f"btp_catalog:{direction}"},
                    {"$set": {"value": items, "raw_sample": r.text[:6000],
                              "updated_at": datetime.now(timezone.utc)}},
                    upsert=True)
                try:
                    from payment_providers import sync_btp_catalog_rows
                    await sync_btp_catalog_rows(db, items, direction=direction)
                except Exception as e:
                    log.warning("btp catalog admin sync failed (%s)", type(e).__name__)
                return items
            from biztranspay import _btp_error_diagnostic
            try:
                error_payload = r.json()
            except Exception:
                error_payload = {}
            code, _ = _btp_error_diagnostic(error_payload)
            log.warning(
                "biztranspay stage=catalog direction=%s http=%s provider_code=%s",
                direction, r.status_code, code or "-",
            )
            if strict:
                from fastapi import HTTPException
                suffix = f", code {code}" if code else ""
                raise HTTPException(
                    503,
                    f"Catalogue dépôt Biz-transPay indisponible (HTTP {r.status_code}{suffix}). "
                    "Aucun paiement n’a été lancé.",
                )
        except Exception as e:
            # HTTPException above is intentional and must not be hidden by the
            # cached-catalog fallback when strict=True.
            from fastapi import HTTPException
            if isinstance(e, HTTPException):
                raise
            log.warning(
                "biztranspay stage=catalog direction=%s error_type=%s",
                direction, type(e).__name__,
            )
    if strict:
        from fastapi import HTTPException
        raise HTTPException(503, "Catalogue Biz-transPay indisponible : vérifiez les deux clés et les autorisations. L’ancien catalogue n’a pas été remplacé.")
    doc = await db.app_settings.find_one({"key": f"btp_catalog:{direction}"}) or {}
    items = doc.get("value") or []
    _CATALOG[direction] = (now - CATALOG_TTL + 60, items)
    return items


_REFRESHING: dict[str, "asyncio.Task"] = {}


async def known_crypto_assets(db, direction: str) -> list[dict]:
    """For screens only: answer with the last known list, refresh it behind.

    Money operations keep using ``fetch_crypto_assets``, which asks the provider.
    """
    direction = "payout" if direction == "payout" else "deposit"
    cache_key = f"crypto_assets_{direction}"
    hit = _CATALOG.get(cache_key)
    if hit and time.time() - hit[0] < CATALOG_TTL:
        return hit[1]
    task = _REFRESHING.get(cache_key)
    if task is None or task.done():
        task = asyncio.create_task(fetch_crypto_assets(db, direction))
        task.add_done_callback(lambda done: done.cancelled() or done.exception())
        _REFRESHING[cache_key] = task
    if hit:
        return hit[1]
    stored = await db.app_settings.find_one({"key": f"btp_catalog:{cache_key}"}) or {}
    return stored.get("value") or []


async def fetch_crypto_assets(
    db, direction: str, force: bool = False, strict: bool = False,
) -> list[dict]:
    """Return only crypto assets actually returned by this merchant's live API.

    There is deliberately no environment/default asset fallback here: a stale
    or missing live catalog must not create a route that the merchant account
    does not support.
    """
    direction = "payout" if direction == "payout" else "deposit"
    # Keep this full asset list separate from biztranspay._resolve_crypto_asset,
    # which caches a single legacy activation asset under "crypto_deposit".
    cache_key = f"crypto_assets_{direction}"
    now = time.time()
    hit = _CATALOG.get(cache_key)
    if hit and not force and not strict and now - hit[0] < CATALOG_TTL:
        return hit[1]
    from biztranspay import _get, _get_public_key, _get_secret_key
    secret, public = await _get_secret_key(db), await _get_public_key(db)
    if secret and public:
        try:
            response = await _get(
                f"/crypto/assets?direction={direction}", secret, public,
            )
            if response.status_code < 400:
                payload = response.json()
                if isinstance(payload, list):
                    raw_assets = payload
                elif isinstance(payload, dict):
                    raw_assets = next(
                        (payload[key] for key in ("assets", "items", "results")
                         if isinstance(payload.get(key), list)),
                        [],
                    )
                    if not raw_assets and isinstance(payload.get("data"), dict):
                        raw_assets = next(
                            (payload["data"][key] for key in ("assets", "items", "results")
                             if isinstance(payload["data"].get(key), list)),
                            [],
                        )
                    if not raw_assets and isinstance(payload.get("data"), list):
                        raw_assets = payload["data"]
                else:
                    raw_assets = []
                assets = []
                seen = set()
                for row in raw_assets:
                    if not isinstance(row, dict):
                        continue
                    code = str(row.get("code") or row.get("asset_code") or "").strip()
                    if not code or code in seen:
                        continue
                    if any(row.get(key) is False for key in ("active", "enabled", "available")):
                        continue
                    seen.add(code)
                    network = str(
                        row.get("network") or row.get("network_code") or row.get("chain") or ""
                    ).upper()
                    coin = str(row.get("symbol") or row.get("coin") or code.split(".", 1)[0]).upper()
                    assets.append({
                        "code": code,
                        "asset_code": code,
                        "coin": coin,
                        "network": network,
                        "label": str(row.get("name") or row.get("label") or f"{coin} {network}").strip(),
                        "decimals": row.get("decimals"),
                    })
                _CATALOG[cache_key] = (now, assets)
                await db.app_settings.update_one(
                    {"key": f"btp_catalog:{cache_key}"},
                    {"$set": {
                        "value": assets, "raw_sample": response.text[:6000],
                        "updated_at": datetime.now(timezone.utc),
                    }},
                    upsert=True,
                )
                return assets
            log.warning("BTP crypto catalog %s HTTP %s", direction, response.status_code)
        except Exception as exc:
            log.warning("BTP crypto catalog %s error: %s", direction, type(exc).__name__)
    if strict:
        from fastapi import HTTPException
        raise HTTPException(
            503, f"Catalogue crypto Biz-transPay {direction} indisponible; aucune route nouvelle n’a été créée.",
        )
    stored = await db.app_settings.find_one({"key": f"btp_catalog:{cache_key}"}) or {}
    assets = stored.get("value") or []
    _CATALOG[cache_key] = (now - CATALOG_TTL + 60, assets)
    return assets


async def find_entry(db, direction: str, cc: str, code: str) -> Optional[dict]:
    cc = (cc or "").upper()
    return next((e for e in await fetch_catalog(db, direction)
                 if e["country"] == cc and e["code"] == code), None)


def _first_number(d, keys) -> Optional[float]:
    if not isinstance(d, dict):
        return None
    for k in keys:
        v = d.get(k)
        if isinstance(v, (int, float)) and v > 0:
            return float(v)
        if isinstance(v, str):
            try:
                f = float(v)
                if f > 0:
                    return f
            except ValueError:
                pass
    for nested in ("quote", "data", "exchange"):
        if isinstance(d.get(nested), dict):
            n = _first_number(d[nested], keys)
            if n:
                return n
    return None


async def activation_amount_for(db, currency: str) -> Optional[int]:
    from ashtec_activation import ACTIVATION_AMOUNT_BY_CURRENCY
    from biztranspay import _get, _get_public_key, _get_secret_key
    cur = (currency or "XOF").upper()
    base = int(ACTIVATION_AMOUNT_BY_CURRENCY["XOF"])
    if cur in FCFA:
        return base
    hit = _RATES.get(cur)
    if hit and time.time() - hit[0] < RATE_TTL:
        return hit[1]
    sk, pk = await _get_secret_key(db), await _get_public_key(db)
    if sk and pk:
        try:
            r = await _get(f"/exchanges/quote?from_currency=XOF&to_currency={cur}&amount={base}", sk, pk)
            if r.status_code < 400:
                v = _first_number(r.json(), ("to_amount", "amount_to", "converted_amount", "receive_amount",
                                             "target_amount", "output_amount", "amount_out", "result",
                                             "destination_amount", "net_amount"))
                if v:
                    amt = int(math.ceil(v))
                    _RATES[cur] = (time.time(), amt)
                    await db.app_settings.update_one(
                        {"key": f"btp_rate:{cur}"},
                        {"$set": {"value": amt, "raw": r.text[:1000], "updated_at": datetime.now(timezone.utc)}},
                        upsert=True)
                    return amt
            log.warning("btp exchange quote XOF->%s HTTP %s: %s", cur, r.status_code, r.text[:300])
        except Exception as e:
            log.warning("btp exchange quote XOF->%s error: %s", cur, e)
    doc = await db.app_settings.find_one({"key": f"btp_rate:{cur}"})
    if doc and doc.get("value"):
        return int(doc["value"])
    v = ACTIVATION_AMOUNT_BY_CURRENCY.get(cur)
    return int(v) if v else None


async def amount_for_xof(db, currency: str, amount_xof: float) -> Optional[int]:
    """Convert a service price using the same XOF rate as activation."""
    from ashtec_activation import ACTIVATION_AMOUNT_BY_CURRENCY
    try:
        amount = float(amount_xof)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(amount) or amount <= 0:
        return None
    base_xof = float(ACTIVATION_AMOUNT_BY_CURRENCY["XOF"])
    base = await activation_amount_for(db, currency)
    if not base or base_xof <= 0:
        return None
    return max(1, int(math.ceil(float(base) * amount / base_xof)))


def render_ussd(flow: dict, amount) -> str:
    tpl = (flow or {}).get("ussd_template") or ""
    return tpl.replace("{amount}", str(int(amount))) if tpl else ""


def flow_steps(flow: dict, amount_label: str, ussd: str) -> list[str]:
    f = flow or {}
    if f.get("otp_request_before_submit"):
        return [
            "Saisissez le numéro Mobile Money à débiter puis appuyez sur « Activer mon compte ».",
            "Vous recevez un code de confirmation par SMS sur ce numéro.",
            "Saisissez ce code dans le champ prévu puis validez : le paiement de "
            f"{amount_label} est lancé.",
            "Votre compte est activé automatiquement dès la confirmation.",
        ]
    if f.get("otp_required"):
        return [
            f"Composez {ussd or 'le code USSD de votre opérateur'} sur votre téléphone.",
            "Suivez le menu de votre opérateur pour générer votre code de paiement (OTP).",
            "Saisissez votre numéro et ce code ci-dessous, puis appuyez sur « Activer mon compte ».",
            "Votre compte est activé automatiquement dès la confirmation.",
        ]
    if f.get("kind") == "ussd" and ussd:
        return [
            "Saisissez le numéro Mobile Money à débiter puis appuyez sur « Activer mon compte ».",
            f"Composez ensuite {ussd} sur votre téléphone pour confirmer le paiement de {amount_label}.",
            "Votre compte est activé automatiquement dès la confirmation.",
        ]
    return [
        "Saisissez le numéro Mobile Money à débiter puis appuyez sur « Activer mon compte ».",
        f"Une demande de paiement de {amount_label} s'affiche sur votre téléphone.",
        "Validez-la avec votre code secret Mobile Money.",
        "Votre compte est activé automatiquement dès la confirmation.",
    ]


def currency_label(cur: str) -> str:
    cur = (cur or "").upper()
    return "FCFA" if cur in FCFA else {"CDF": "FC", "GNF": "GNF"}.get(cur, cur)


def idem() -> str:
    return uuid.uuid4().hex


def e164(phone: str, cc: str) -> str:
    from levels import COUNTRIES
    p = "".join(ch for ch in (phone or "") if ch.isdigit())
    dial = next((str(c.get("dial") or "").lstrip("+") for c in COUNTRIES if c.get("code") == (cc or "").upper()), "")
    if dial and not p.startswith(dial):
        p = dial + p.lstrip("0")
    return "+" + p if p else ""
