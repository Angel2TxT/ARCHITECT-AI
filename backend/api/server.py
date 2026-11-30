"""
API Plano IA — FastAPI + MySQL + auth + suscripciones.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parents[1]
WORKSPACE_ROOT = ROOT.parent
_in_docker = Path("/.dockerenv").exists()
_original_db_url = os.environ.get("DATABASE_URL")
load_dotenv(ROOT / ".env", override=not _in_docker)
load_dotenv(WORKSPACE_ROOT / ".env", override=False)
if _in_docker and _original_db_url:
    os.environ["DATABASE_URL"] = _original_db_url
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
if str(WORKSPACE_ROOT) not in sys.path:
    sys.path.insert(0, str(WORKSPACE_ROOT))

from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException  # noqa: E402
from fastapi.middleware.cors import CORSMiddleware  # noqa: E402
from fastapi.responses import FileResponse  # noqa: E402
from fastapi.staticfiles import StaticFiles  # noqa: E402
from sqlalchemy import text  # noqa: E402
from starlette.middleware.base import BaseHTTPMiddleware  # noqa: E402
from starlette.requests import Request  # noqa: E402

from api.routes import (  # noqa: E402
    admin,
    analyses,
    analyze,
    ask,
    auth,
    billing,
    chats,
    feedback,
    guest,
    home_projects,
    knowledge,
    mobile,
    mobile_home_projects,
    norms,
    notifications,
    support,
)
from core.pipeline import find_default_weights  # noqa: E402
from db.database import engine  # noqa: E402
from db.migrations import apply_pending_migrations  # noqa: E402
from services.cad_service import cad_support_status  # noqa: E402
from services.email_service import mail_config_status  # noqa: E402
from services.knowledge_service import knowledge_stats  # noqa: E402

WEB_DIR = WORKSPACE_ROOT / "frontend" / "web" if (WORKSPACE_ROOT / "frontend" / "web").is_dir() else ROOT / "web"
STATIC_DIR = WEB_DIR / "static"
FRONTEND_DIST = WORKSPACE_ROOT / "frontend" / "dist"
AVATAR_DIR = ROOT / "data" / "avatars"


@asynccontextmanager
async def lifespan(_app: FastAPI):
    try:
        apply_pending_migrations()
    except Exception as exc:
        print(f"[ARCHITECT] Migraciones omitidas al arranque: {exc}")
    yield


app = FastAPI(title="ARCHITECT", version="2.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


class NoCacheHTML(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        response = await call_next(request)
        if (
            request.url.path
            in (
                "/",
                "/app",
                "/login",
                "/welcome",
                "/privacidad",
                "/privacy",
                "/terminos",
                "/terms",
                "/checkout",
                "/checkout/success",
                "/index.html",
                "/legacy-app",
                "/casa-hogar",
                "/proyectos",
            )
            or request.url.path.startswith("/static/")
            or request.url.path.startswith("/app/")
            or request.url.path.startswith("/casa-hogar/")
            or request.url.path.startswith("/proyectos/")
        ):
            response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
        return response


app.add_middleware(NoCacheHTML)

app.include_router(guest.router)
app.include_router(auth.router)
app.include_router(chats.router)
app.include_router(billing.router)
app.include_router(admin.router)
app.include_router(support.router)
app.include_router(notifications.router)
app.include_router(analyze.router)
app.include_router(feedback.router)
app.include_router(analyses.router)
app.include_router(ask.router)
app.include_router(knowledge.router)
app.include_router(mobile.router)
app.include_router(mobile_home_projects.router)
app.include_router(norms.router)
app.include_router(home_projects.router)


def _all_weights() -> list[Path]:
    runs = ROOT / "runs" / "detect"
    if not runs.exists():
        return []
    return sorted(runs.rglob("best.pt"), key=lambda p: p.stat().st_mtime, reverse=True)


def _weights_public_path(path: Path) -> str:
    try:
        return path.resolve().relative_to(ROOT.resolve()).as_posix()
    except ValueError:
        return str(path).replace("\\", "/")


def _model_label(path: Path) -> str:
    parts = path.parts
    try:
        idx = parts.index("detect")
        run_name = parts[idx + 1] if idx + 1 < len(parts) else path.parent.parent.name
    except ValueError:
        run_name = path.parent.parent.name
    labels = {
        "plano_resplan_s": "ResPlan — 8 clases (puertas, ventanas, muros, baño…)",
        "plano_elementos": "CubiCasa — 4 clases (puertas, ventanas, muros, room)",
        "demo_planos": "Demo — modelo de prueba",
    }
    return labels.get(run_name, run_name.replace("_", " "))


def _db_ok() -> tuple[bool, str | None]:
    try:
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
        return True, None
    except Exception as exc:
        return False, str(exc)


@app.get("/api/health")
def health():
    """Estado de MySQL, CAD, manuales y modelo."""
    db_ok, db_err = _db_ok()
    cad = cad_support_status()
    k = knowledge_stats()
    weights = find_default_weights()

    hints: list[str] = []
    if not db_ok:
        hints.append(
            "MySQL no conectado: revisa .env, enciende el servicio y ejecuta "
            "python scripts/init_db.py"
        )
    if not weights or not weights.is_file():
        hints.append("Modelo best.pt no encontrado; entrena o configura la ruta en Ajustes.")
    if not cad.get("pdf"):
        hints.append("Para PDF en análisis: pip install pymupdf")
    if k.get("pages", 0) == 0:
        hints.append(
            "Sin manuales indexados; opcional: python scripts/ingest_knowledge_docs.py"
        )
    mail = mail_config_status()
    if not mail.get("configured"):
        hints.append(
            "Correo Brevo no configurado: completa MAIL_* en .env para tickets y recuperación de contraseña. "
            "Ver docs/MAIL_BREVO_SETUP.md"
        )

    return {
        "ok": db_ok,
        "database": db_ok,
        "database_error": db_err,
        "cad": cad,
        "knowledge": k,
        "model_weights": _weights_public_path(weights) if weights else None,
        "model_ready": bool(weights and weights.is_file()),
        "mail": mail,
        "hints": hints,
    }


@app.get("/api/config")
def get_config():
    """Config pública del modelo (sin auth)."""
    candidates = _all_weights()
    weights = candidates[0] if candidates else None
    default = (
        _weights_public_path(weights)
        if weights
        else "runs/detect/demo_planos/weights/best.pt"
    )
    wpath = Path(default)
    if not wpath.is_absolute():
        wpath = ROOT / wpath
    demo_ready = (ROOT / "runs/detect/demo_planos/weights/best.pt").is_file()
    available = []
    for p in candidates:
        available.append(
            {
                "id": p.parent.parent.name,
                "label": _model_label(p),
                "path": _weights_public_path(p),
                "mtime": int(p.stat().st_mtime),
                "size_mb": round(p.stat().st_size / (1024 * 1024), 1),
                "recommended": bool(candidates) and p == candidates[0],
            }
        )
    return {
        "weights": default,
        "weights_exists": wpath.is_file(),
        "available_models": available,
        "demo_ready": demo_ready,
        "default_ppm": 100,
        "default_conf": 0.05,
        "auto_calibrate_default": True,
        "auth_required": True,
        "database_url_set": bool(os.getenv("DATABASE_URL")),
    }


def _react_index() -> Path | None:
    index_file = FRONTEND_DIST / "index.html"
    return index_file if index_file.is_file() else None


def _frontend_page(fallback: Path):
    react = _react_index()
    return FileResponse(react or fallback, headers={"Cache-Control": "no-store"})


def _legacy_page(path: Path):
    """HTML estático en web/ (no el index del build React)."""
    return FileResponse(path, headers={"Cache-Control": "no-store"})


@app.get("/")
def index():
    return _legacy_page(WEB_DIR / "welcome.html")


@app.get("/app")
def app_page():
    return _frontend_page(WEB_DIR / "index.html")


@app.get("/app/admin")
def admin_app_page():
    return _legacy_page(WEB_DIR / "admin.html")


@app.get("/app/{spa_path:path}")
def app_spa_routes(spa_path: str):
    """Rutas del React SPA: /app/projects, etc."""
    return _frontend_page(WEB_DIR / "index.html")


@app.get("/login")
def login_page():
    return _legacy_page(WEB_DIR / "login.html")


@app.get("/privacidad")
@app.get("/privacy")
def privacy_page():
    return _legacy_page(WEB_DIR / "privacy.html")


@app.get("/terminos")
@app.get("/terms")
def terms_page():
    return _legacy_page(WEB_DIR / "terms.html")


@app.get("/welcome")
def welcome_page():
    return _legacy_page(WEB_DIR / "welcome.html")


@app.get("/checkout")
def checkout_page():
    return _legacy_page(WEB_DIR / "checkout.html")


@app.get("/checkout/success")
def checkout_success_page():
    return _legacy_page(WEB_DIR / "checkout-success.html")


@app.get("/legacy-app")
@app.get("/app")
@app.get("/casa-hogar")
@app.get("/casa-hogar/{project_id}")
@app.get("/proyectos")
@app.get("/proyectos/{project_id}")
def legacy_app_page(project_id: str | None = None):
    return FileResponse(WEB_DIR / "index.html", headers={"Cache-Control": "no-store"})


@app.get("/manifest.webmanifest")
def web_manifest():
    return FileResponse(
        STATIC_DIR / "manifest.webmanifest",
        media_type="application/manifest+json",
        headers={"Cache-Control": "no-cache"},
    )


@app.get("/sw.js")
def service_worker():
    """Service worker en la raíz para scope=/ (instalación PWA en escritorio)."""
    return FileResponse(
        STATIC_DIR / "sw.js",
        media_type="application/javascript; charset=utf-8",
        headers={
            "Cache-Control": "no-cache",
            "Service-Worker-Allowed": "/",
        },
    )


def _resolve_apk_path() -> Path | None:
    candidates = [
        WORKSPACE_ROOT / "mobile" / "apk" / "app-release.apk",
        ROOT.parent / "mobile" / "apk" / "app-release.apk",
        Path("/mobile/apk/app-release.apk"),
        Path("/app/downloads/app-release.apk"),
        ROOT / "data" / "downloads" / "app-release.apk",
        STATIC_DIR / "downloads" / "app-release.apk",
    ]
    for c in candidates:
        if c.is_file():
            return c

    for folder in [
        WORKSPACE_ROOT / "mobile" / "apk",
        ROOT.parent / "mobile" / "apk",
        Path("/mobile/apk"),
        ROOT / "data" / "downloads",
    ]:
        if folder.is_dir():
            apks = sorted(folder.glob("*.apk"), key=lambda p: p.stat().st_mtime, reverse=True)
            if apks:
                return apks[0]
    return None


@app.get("/api/download/apk/info")
def get_apk_info():
    """Retorna metadatos y disponibilidad del instalador APK para Android."""
    apk = _resolve_apk_path()
    if not apk or not apk.is_file():
        return {
            "available": False,
            "filename": None,
            "size_bytes": 0,
            "size_mb": 0.0,
            "version": "1.0.0",
            "download_url": "/api/download/apk",
            "message": "Instalador APK no disponible actualmente.",
        }
    size = apk.stat().st_size
    return {
        "available": True,
        "filename": "ARCHITECT.apk",
        "size_bytes": size,
        "size_mb": round(size / (1024 * 1024), 1),
        "version": "1.0.0",
        "download_url": "/api/download/apk",
        "message": "Instalador oficial listo para descargar.",
    }


@app.get("/api/download/apk")
@app.get("/download/apk")
@app.get("/descargar/app")
def download_apk():
    """Descarga segura y directa del instalador APK oficial de ARCHITECT."""
    apk = _resolve_apk_path()
    if not apk or not apk.is_file():
        raise HTTPException(
            status_code=404,
            detail="El archivo APK de ARCHITECT no se encuentra disponible en el servidor.",
        )
    file_size = apk.stat().st_size
    return FileResponse(
        path=apk,
        media_type="application/vnd.android.package-archive",
        filename="ARCHITECT.apk",
        headers={
            "Content-Disposition": 'attachment; filename="ARCHITECT.apk"',
            "Content-Length": str(file_size),
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "public, max-age=3600",
        },
    )


app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
AVATAR_DIR.mkdir(parents=True, exist_ok=True)
app.mount("/media/avatars", StaticFiles(directory=AVATAR_DIR), name="avatars")
if (FRONTEND_DIST / "assets").is_dir():
    app.mount("/assets", StaticFiles(directory=FRONTEND_DIST / "assets"), name="assets")
