"""Rate limiting configurable por IP, cuenta/sesión y endpoint (memory o BD multi-worker)."""

from __future__ import annotations

import hashlib
import ipaddress
import os
import threading
import time
from collections import deque
from dataclasses import dataclass

from fastapi import HTTPException, Request
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session


def _env_bool(name: str, default: bool = True) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    return raw.strip().lower() not in ("0", "false", "no", "off", "")


def _parse_limit(env_name: str, default_count: int, default_window: int) -> tuple[int, int]:
    raw = (os.getenv(env_name) or "").strip()
    if not raw:
        return default_count, default_window
    if "/" in raw:
        parts = raw.split("/", 1)
        try:
            c = max(1, int(parts[0].strip()))
            w = max(1, int(parts[1].strip()))
            return c, w
        except ValueError:
            return default_count, default_window
    try:
        return max(1, int(raw)), default_window
    except ValueError:
        return default_count, default_window


def _trusted_proxy_networks() -> list[ipaddress._BaseNetwork]:
    raw = os.getenv("RATE_LIMIT_TRUSTED_PROXIES", "127.0.0.1,::1")
    nets: list[ipaddress._BaseNetwork] = []
    for item in raw.split(","):
        token = item.strip()
        if not token:
            continue
        try:
            nets.append(ipaddress.ip_network(token, strict=False))
        except ValueError:
            continue
    return nets


def _is_trusted_proxy(ip_str: str) -> bool:
    if not ip_str:
        return False
    try:
        addr = ipaddress.ip_address(ip_str)
    except ValueError:
        return False
    return any(addr in net for net in _trusted_proxy_networks())


def extract_client_ip(request: Request) -> str:
    """Obtiene la IP del cliente sin confiar en cabeceras de proxies no autorizados."""
    direct_ip = (request.client.host if request.client else "") or ""
    if not _is_trusted_proxy(direct_ip):
        return direct_ip or "unknown"

    cf_ip = (request.headers.get("CF-Connecting-IP") or "").strip()
    if cf_ip:
        try:
            ipaddress.ip_address(cf_ip)
            return cf_ip
        except ValueError:
            pass

    xff = (request.headers.get("X-Forwarded-For") or "").strip()
    if xff:
        # Tomar la IP más a la derecha que no pertenezca a un proxy confiable
        parts = [p.strip() for p in xff.split(",") if p.strip()]
        for candidate in reversed(parts):
            try:
                ipaddress.ip_address(candidate)
            except ValueError:
                continue
            if not _is_trusted_proxy(candidate):
                return candidate
        if parts:
            return parts[0]

    return direct_ip or "unknown"


@dataclass
class _MemoryStore:
    lock: threading.Lock
    buckets: dict[str, deque[float]]


_MEMORY = _MemoryStore(lock=threading.Lock(), buckets={})


def reset_memory_limits() -> None:
    """Limpia los contadores en memoria (útil para aislamiento de pruebas)."""
    with _MEMORY.lock:
        _MEMORY.buckets.clear()


def _check_memory(key: str, limit: int, window_seconds: int) -> tuple[bool, int]:
    now = time.monotonic()
    cutoff = now - window_seconds
    with _MEMORY.lock:
        dq = _MEMORY.buckets.get(key)
        if dq is None:
            dq = deque()
            _MEMORY.buckets[key] = dq
        while dq and dq[0] <= cutoff:
            dq.popleft()
        if len(dq) >= limit:
            retry_after = max(1, int(dq[0] + window_seconds - now) + 1)
            return False, retry_after
        dq.append(now)
        return True, 0


def _check_db(db: Session, key: str, limit: int, window_seconds: int) -> tuple[bool, int]:
    """Contador fijo por ventana compartido entre múltiples workers vía SQLAlchemy."""
    now_epoch = int(time.time())
    window_start = now_epoch - (now_epoch % window_seconds)
    bucket_id = hashlib.sha256(f"{key}:{window_start}".encode("utf-8")).hexdigest()

    row = db.execute(
        text("SELECT count FROM rate_limit_buckets WHERE bucket_id = :bid"),
        {"bid": bucket_id},
    ).fetchone()
    if row is None:
        try:
            db.execute(
                text(
                    "INSERT INTO rate_limit_buckets (bucket_id, window_start, count) "
                    "VALUES (:bid, :ws, 1)"
                ),
                {"bid": bucket_id, "ws": window_start},
            )
            db.commit()
            return True, 0
        except IntegrityError:
            db.rollback()
            row = db.execute(
                text("SELECT count FROM rate_limit_buckets WHERE bucket_id = :bid"),
                {"bid": bucket_id},
            ).fetchone()
            if row is None:
                raise

    current = int(row[0])
    if current >= limit:
        retry_after = max(1, (window_start + window_seconds) - now_epoch)
        return False, retry_after

    res = db.execute(
        text(
            "UPDATE rate_limit_buckets SET count = count + 1 "
            "WHERE bucket_id = :bid AND count < :lim"
        ),
        {"bid": bucket_id, "lim": limit},
    )
    db.commit()
    if res.rowcount == 0:
        retry_after = max(1, (window_start + window_seconds) - now_epoch)
        return False, retry_after
    return True, 0


def enforce_rate_limit(
    request: Request,
    *,
    scope: str,
    env_var: str,
    default_limit: int,
    default_window: int,
    subject: str | None = None,
    db: Session | None = None,
    message: str = "Demasiadas solicitudes. Intenta de nuevo en unos momentos.",
) -> None:
    """Aplica límite por IP y, opcionalmente, por sujeto (email/usuario/invitado)."""
    if not _env_bool("RATE_LIMIT_ENABLED", True):
        return

    limit, window = _parse_limit(env_var, default_limit, default_window)
    ip = extract_client_ip(request)
    backend = (os.getenv("RATE_LIMIT_BACKEND") or "memory").strip().lower()

    keys = [f"rl:{scope}:ip:{ip}"]
    if subject:
        norm = subject.strip().lower()
        if norm:
            keys.append(f"rl:{scope}:subj:{norm}")

    for key in keys:
        if backend == "db" and db is not None:
            allowed, retry_after = _check_db(db, key, limit, window)
        else:
            allowed, retry_after = _check_memory(key, limit, window)
        if not allowed:
            raise HTTPException(
                status_code=429,
                detail={
                    "code": "rate_limited",
                    "message": f"{message} (Espera {retry_after}s)",
                    "retry_after": retry_after,
                },
                headers={"Retry-After": str(retry_after)},
            )
