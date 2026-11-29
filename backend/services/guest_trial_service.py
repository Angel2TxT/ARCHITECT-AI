"""Prueba gratuita sin iniciar sesión (límite firmado por visitante, IP y presupuesto global)."""

from __future__ import annotations

import hashlib
import hmac
import os
import re
import uuid
from datetime import datetime

from fastapi import HTTPException, Request, Response
from sqlalchemy import update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from db.models import GuestTrial
from services.auth_service import SECRET_KEY
from services.rate_limit_service import enforce_rate_limit

GUEST_COOKIE = "plano_guest_id"
MAX_ANALYSES = int(os.getenv("GUEST_TRIAL_MAX_ANALYSES", "1"))
MAX_ASKS = int(os.getenv("GUEST_TRIAL_MAX_ASKS", "1"))
MAX_FILE_MB = int(os.getenv("GUEST_TRIAL_MAX_FILE_MB", "15"))

_UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")


def _sign_guest_id(gid: str) -> str:
    mac = hmac.new(
        SECRET_KEY.encode("utf-8"),
        f"guest:{gid}".encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()[:32]
    return f"{gid}.{mac}"


def _verify_guest_cookie(raw_cookie: str | None) -> str | None:
    if not raw_cookie or "." not in raw_cookie:
        return None
    gid, sig = raw_cookie.rsplit(".", 1)
    if not _UUID_RE.match(gid):
        return None
    expected = _sign_guest_id(gid).rsplit(".", 1)[1]
    if not hmac.compare_digest(sig, expected):
        return None
    return gid


def trial_exhausted_message() -> str:
    return (
        "Tu prueba gratuita terminó. Inicia sesión o crea una cuenta "
        "para seguir usando la IA sin límites de prueba."
    )


def raise_trial_exhausted() -> None:
    raise HTTPException(
        status_code=402,
        detail={
            "code": "trial_exhausted",
            "message": trial_exhausted_message(),
            "login_url": "/login",
        },
    )


def get_guest_id(request: Request, response: Response) -> str:
    gid = _verify_guest_cookie(request.cookies.get(GUEST_COOKIE))
    if not gid:
        gid = str(uuid.uuid4())
        is_https = request.url.scheme == "https"
        response.set_cookie(
            GUEST_COOKIE,
            _sign_guest_id(gid),
            max_age=365 * 24 * 3600,
            httponly=True,
            samesite="lax",
            secure=is_https,
            path="/",
        )
    return gid


def get_or_create_guest(db: Session, guest_id: str) -> GuestTrial:
    row = db.query(GuestTrial).filter(GuestTrial.id == guest_id).first()
    if row:
        row.last_seen_at = datetime.utcnow()
        return row
    row = GuestTrial(id=guest_id)
    try:
        with db.begin_nested():
            db.add(row)
            db.flush()
    except IntegrityError:
        row = db.query(GuestTrial).filter(GuestTrial.id == guest_id).first()
        if row is None:
            raise
    return row


def guest_trial_payload(row: GuestTrial) -> dict:
    analyses_left = max(0, MAX_ANALYSES - row.analyses_count)
    asks_left = max(0, MAX_ASKS - row.asks_count)
    return {
        "guest": True,
        "analyses_used": row.analyses_count,
        "analyses_limit": MAX_ANALYSES,
        "analyses_remaining": analyses_left,
        "asks_used": row.asks_count,
        "asks_limit": MAX_ASKS,
        "asks_remaining": asks_left,
        "trial_available": analyses_left > 0 or asks_left > 0,
        "trial_exhausted": analyses_left <= 0 and asks_left <= 0,
        "max_file_mb": MAX_FILE_MB,
    }


def _enforce_guest_abuse_budgets(
    request: Request | None, db: Session, kind: str
) -> None:
    if request is None:
        return
    if kind == "analyze":
        enforce_rate_limit(
            request,
            scope="guest_ip_daily_analyze",
            env_var="GUEST_IP_MAX_ANALYSES",
            default_limit=3,
            default_window=86400,
            db=db,
            message="Se alcanzó el límite diario de análisis de prueba para esta red.",
        )
        enforce_rate_limit(
            request,
            scope="guest_global_daily_analyze",
            env_var="GUEST_GLOBAL_DAILY_ANALYSES",
            default_limit=500,
            default_window=86400,
            subject="global",
            db=db,
            message="Presupuesto diario global de pruebas agotado. Inicia sesión para continuar.",
        )
    else:
        enforce_rate_limit(
            request,
            scope="guest_ip_daily_ask",
            env_var="GUEST_IP_MAX_ASKS",
            default_limit=5,
            default_window=86400,
            db=db,
            message="Se alcanzó el límite diario de consultas de prueba para esta red.",
        )
        enforce_rate_limit(
            request,
            scope="guest_global_daily_ask",
            env_var="GUEST_GLOBAL_DAILY_ASKS",
            default_limit=1000,
            default_window=86400,
            subject="global",
            db=db,
            message="Presupuesto diario global de consultas agotado. Inicia sesión para continuar.",
        )


def assert_guest_can_analyze(
    db: Session, guest_id: str, file_size_bytes: int
) -> GuestTrial:
    max_bytes = MAX_FILE_MB * 1024 * 1024
    if file_size_bytes > max_bytes:
        raise HTTPException(
            413,
            f"En la prueba gratuita el archivo máximo es {MAX_FILE_MB} MB.",
        )
    row = get_or_create_guest(db, guest_id)
    if row.analyses_count >= MAX_ANALYSES:
        raise_trial_exhausted()
    return row


def reserve_guest_analysis(
    db: Session,
    guest_id: str,
    file_size_bytes: int,
    request: Request | None = None,
) -> dict:
    """Reserva atómicamente una cuota de análisis antes de ejecutar la IA."""
    max_bytes = MAX_FILE_MB * 1024 * 1024
    if file_size_bytes > max_bytes:
        raise HTTPException(
            413,
            f"En la prueba gratuita el archivo máximo es {MAX_FILE_MB} MB.",
        )
    _enforce_guest_abuse_budgets(request, db, "analyze")
    get_or_create_guest(db, guest_id)
    db.flush()
    res = db.execute(
        update(GuestTrial)
        .where(GuestTrial.id == guest_id, GuestTrial.analyses_count < MAX_ANALYSES)
        .values(
            analyses_count=GuestTrial.analyses_count + 1,
            last_seen_at=datetime.utcnow(),
        )
    )
    if res.rowcount == 0:
        db.rollback()
        raise_trial_exhausted()
    db.commit()
    row = db.query(GuestTrial).filter(GuestTrial.id == guest_id).first()
    return guest_trial_payload(row)


def release_guest_analysis(db: Session, guest_id: str) -> None:
    db.execute(
        update(GuestTrial)
        .where(GuestTrial.id == guest_id, GuestTrial.analyses_count > 0)
        .values(analyses_count=GuestTrial.analyses_count - 1)
    )
    db.commit()


def assert_guest_can_ask(db: Session, guest_id: str) -> GuestTrial:
    row = get_or_create_guest(db, guest_id)
    if row.asks_count >= MAX_ASKS:
        raise_trial_exhausted()
    return row


def reserve_guest_ask(
    db: Session, guest_id: str, request: Request | None = None
) -> dict:
    """Reserva atómicamente una cuota de consulta antes de invocar el LLM."""
    _enforce_guest_abuse_budgets(request, db, "ask")
    get_or_create_guest(db, guest_id)
    db.flush()
    res = db.execute(
        update(GuestTrial)
        .where(GuestTrial.id == guest_id, GuestTrial.asks_count < MAX_ASKS)
        .values(
            asks_count=GuestTrial.asks_count + 1,
            last_seen_at=datetime.utcnow(),
        )
    )
    if res.rowcount == 0:
        db.rollback()
        raise_trial_exhausted()
    db.commit()
    row = db.query(GuestTrial).filter(GuestTrial.id == guest_id).first()
    return guest_trial_payload(row)


def release_guest_ask(db: Session, guest_id: str) -> None:
    db.execute(
        update(GuestTrial)
        .where(GuestTrial.id == guest_id, GuestTrial.asks_count > 0)
        .values(asks_count=GuestTrial.asks_count - 1)
    )
    db.commit()


def record_guest_analysis(db: Session, guest_id: str) -> dict:
    row = get_or_create_guest(db, guest_id)
    row.analyses_count += 1
    db.commit()
    db.refresh(row)
    return guest_trial_payload(row)


def record_guest_ask(db: Session, guest_id: str) -> dict:
    row = get_or_create_guest(db, guest_id)
    row.asks_count += 1
    db.commit()
    db.refresh(row)
    return guest_trial_payload(row)
