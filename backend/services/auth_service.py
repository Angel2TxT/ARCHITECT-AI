"""JWT y contraseñas (bcrypt directo, compatible con bcrypt 4.x)."""

from __future__ import annotations

import os
from pathlib import Path
from datetime import datetime, timedelta, timezone

import bcrypt
from dotenv import load_dotenv
from jose import JWTError, jwt

_BACKEND_ROOT = Path(__file__).resolve().parents[1]
load_dotenv(_BACKEND_ROOT / ".env", override=False)
load_dotenv(_BACKEND_ROOT.parent / ".env", override=False)

_INSECURE_JWT_DEFAULTS = frozenset(
    {
        "cambia-esto-en-produccion-plano-ia-2024",
        "genera-un-secreto-largo-y-aleatorio",
    }
)


def _load_jwt_secret() -> str:
    secret = os.getenv("JWT_SECRET_KEY", "").strip()
    if len(secret) < 32 or secret in _INSECURE_JWT_DEFAULTS:
        raise RuntimeError(
            "JWT_SECRET_KEY debe configurarse en el entorno con al menos 32 caracteres aleatorios."
        )
    return secret


SECRET_KEY = _load_jwt_secret()
ALGORITHM = "HS256"
ACCESS_TOKEN_EXPIRE_HOURS = int(os.getenv("JWT_EXPIRE_HOURS", "168"))


def hash_password(password: str) -> str:
    return bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")


def verify_password(plain: str, hashed: str) -> bool:
    try:
        return bcrypt.checkpw(plain.encode("utf-8"), hashed.encode("utf-8"))
    except (ValueError, TypeError):
        return False


def create_access_token(
    user_id: int,
    email: str,
    role: str,
    *,
    impersonator_id: int | None = None,
    expire_hours: int | None = None,
) -> str:
    hours = expire_hours if expire_hours is not None else ACCESS_TOKEN_EXPIRE_HOURS
    if impersonator_id is not None and expire_hours is None:
        hours = min(hours, 4)
    expire = datetime.now(timezone.utc) + timedelta(hours=hours)
    payload = {
        "sub": str(user_id),
        "email": email,
        "role": role,
        "exp": expire,
    }
    if impersonator_id is not None:
        payload["imp"] = str(impersonator_id)
        payload["impersonation"] = True
    return jwt.encode(payload, SECRET_KEY, algorithm=ALGORITHM)


def decode_token(token: str) -> dict | None:
    try:
        return jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
    except JWTError:
        return None
