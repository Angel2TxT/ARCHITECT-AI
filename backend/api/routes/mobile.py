"""Endpoints móviles para autenticación, estado, análisis y casa hogar."""

from __future__ import annotations

from typing import Annotated, Literal

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from api.deps import get_current_user
from api.routes.analyze import analyze as analyze_endpoint
from api.routes.auth import (
    _auth_response,
    _user_out,
    login as login_endpoint,
    patch_me as patch_me_endpoint,
    register as register_endpoint,
)
from api.schemas import LoginRequest, RegisterRequest, UpdateProfileRequest
from db.database import get_db
from db.models import User
from services.fcm_service import (
    fcm_configured,
    register_device_token,
    unregister_device_token,
)
from services.google_oauth_service import verify_google_id_token
from services.subscription_service import (
    assert_can_use_mobile_app,
    subscription_payload,
)
from services.user_oauth_service import find_or_create_google_user

router = APIRouter(prefix="/api/mobile", tags=["mobile"])


class DeviceTokenBody(BaseModel):
    token: str = Field(..., min_length=10, max_length=512)
    platform: Literal["android", "ios", "web"] = "android"


class GoogleLoginBody(BaseModel):
    id_token: str = Field(..., min_length=20)


@router.get("/health")
def mobile_health():
    """Endpoint de comprobación para la app móvil."""
    return {
        "ok": True,
        "service": "mobile",
        "message": "API móvil lista",
        "version": "1.2",
        "fcm_configured": fcm_configured(),
        "endpoints": [
            "/api/mobile/health",
            "/api/mobile/register",
            "/api/mobile/login",
            "/api/mobile/me",
            "/api/mobile/analyze",
            "/api/mobile/device-token",
            "/api/mobile/home-projects",
            "/api/mobile/home-projects/catalog",
            "/api/mobile/home-projects/{id}/stages/{n}/ai-reviews",
            "/api/mobile/home-projects/{id}/sections/{sid}/slots",
        ],
    }


@router.post("/register")
def mobile_register(
    body: RegisterRequest,
    db: Annotated[Session, Depends(get_db)],
):
    """Crea una cuenta nueva y la guarda en la base de datos."""
    result = register_endpoint(body, db)
    return {
        "ok": True,
        "access_token": result.access_token,
        "token_type": result.token_type,
        "user": result.user,
        "subscription": result.subscription,
    }


@router.post("/login")
def mobile_login(
    body: LoginRequest,
    db: Annotated[Session, Depends(get_db)],
):
    """Inicia sesión y devuelve JWT para la app móvil."""
    result = login_endpoint(body, db)
    user_id = (result.user or {}).get("id")
    if user_id:
        user = db.query(User).filter(User.id == user_id).first()
        if user:
            assert_can_use_mobile_app(db, user)
    return {
        "ok": True,
        "access_token": result.access_token,
        "token_type": result.token_type,
        "user": result.user,
        "subscription": result.subscription,
    }


@router.post("/google-login")
async def mobile_google_login(
    body: GoogleLoginBody,
    db: Annotated[Session, Depends(get_db)],
):
    """Inicia sesión o registra con Google Sign-In nativo usando id_token."""
    profile = await verify_google_id_token(body.id_token)
    user = find_or_create_google_user(db, profile)
    assert_can_use_mobile_app(db, user)
    result = _auth_response(db, user)
    return {
        "ok": True,
        "access_token": result.access_token,
        "token_type": result.token_type,
        "user": result.user,
        "subscription": result.subscription,
    }


@router.get("/me")
def mobile_me(
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
):
    """Devuelve el perfil del usuario autenticado para la app móvil."""
    assert_can_use_mobile_app(db, user)
    return {
        "ok": True,
        "user": _user_out(user),
        "subscription": subscription_payload(db, user),
    }


@router.patch("/me")
def mobile_patch_me(
    body: UpdateProfileRequest,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
):
    """Actualiza el nombre del perfil."""
    assert_can_use_mobile_app(db, user)
    result = patch_me_endpoint(body, user, db)
    return {"ok": True, "user": result.get("user")}


@router.post("/device-token")
def mobile_register_device_token(
    body: DeviceTokenBody,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
):
    """Registra el token FCM del dispositivo para recibir push."""
    assert_can_use_mobile_app(db, user)
    try:
        row = register_device_token(
            db, user.id, body.token, platform=body.platform
        )
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    return {
        "ok": True,
        "id": row.id,
        "platform": row.platform,
        "fcm_configured": fcm_configured(),
    }


@router.delete("/device-token")
def mobile_unregister_device_token(
    body: DeviceTokenBody,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
):
    """Elimina el token FCM (p. ej. al cerrar sesión)."""
    ok = unregister_device_token(db, user.id, body.token)
    return {"ok": ok}


@router.post("/analyze")
async def mobile_analyze(
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    file: UploadFile = File(...),
    auto_calibrate: str = Form("1"),
    ppm: float = Form(0.0),
    conf: float = Form(0.0),
    weights: str = Form(""),
    message: str = Form(""),
    chat_id: str = Form(""),
    jurisdiction: str = Form(""),
):
    """Sube un plano desde la app móvil y devuelve el resultado de análisis."""
    assert_can_use_mobile_app(db, user)
    return await analyze_endpoint(
        user=user,
        db=db,
        file=file,
        auto_calibrate=auto_calibrate,
        ppm=ppm,
        conf=conf,
        weights=weights,
        message=message,
        chat_id=chat_id,
        jurisdiction=jurisdiction,
    )
