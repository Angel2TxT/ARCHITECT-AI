"""Registro, login, perfil y Google OAuth."""

from __future__ import annotations

from calendar import monthrange
from datetime import datetime
from typing import Annotated
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, HTTPException, Request, UploadFile
from fastapi.responses import RedirectResponse
from sqlalchemy.orm import Session

from api.db_errors import http_db_error
from api.deps import get_current_user
from api.schemas import (
    AuthResponse,
    ChangePasswordRequest,
    DeleteAccountRequest,
    ForgotPasswordRequest,
    LoginRequest,
    RegisterRequest,
    ResendVerificationRequest,
    ResetPasswordRequest,
    UpdateProfileRequest,
    UpdateUnverifiedEmailRequest,
    UserOut,
    VerifyEmailRequest,
)
from db.database import get_db
from db.models import Plan, Subscription, SubscriptionStatus, User, UserRole
from services.account_service import change_password, delete_own_account, update_profile
from services.auth_service import create_access_token, hash_password, verify_password
from services.rate_limit_service import enforce_rate_limit
from services.avatar_service import delete_user_avatar, save_user_avatar
from services.google_oauth_service import (
    app_frontend_base,
    build_google_authorize_url,
    create_oauth_state,
    exchange_google_code,
    google_oauth_configured,
    normalize_google_profile,
    verify_oauth_state,
)
from services.subscription_service import subscription_payload
from services.user_oauth_service import find_or_create_google_user
from services.email_verification_service import (
    get_verification_status,
    issue_verification_code,
    update_unverified_email,
    verify_email_code,
)
from services.password_reset_service import (
    request_password_reset,
    reset_password_with_token,
    validate_reset_token,
)

router = APIRouter(prefix="/api/auth", tags=["auth"])


def _period_bounds(now: datetime | None = None) -> tuple[datetime, datetime]:
    now = now or datetime.utcnow()
    start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    last_day = monthrange(start.year, start.month)[1]
    end = start.replace(day=last_day, hour=23, minute=59, second=59)
    return start, end


def _user_out(user: User) -> UserOut:
    return UserOut(
        id=user.id,
        email=user.email,
        full_name=user.full_name,
        role=user.role.value,
        avatar_url=user.avatar_url,
        has_password=bool(user.password_hash),
        oauth_provider=user.oauth_provider,
        email_verified=bool(user.email_verified),
    )


def _auth_response(db: Session, user: User) -> AuthResponse:
    token = create_access_token(user.id, user.email, user.role.value)
    return AuthResponse(
        access_token=token,
        user=_user_out(user),
        subscription=subscription_payload(db, user),
    )


@router.post("/register", response_model=AuthResponse)
def register(body: RegisterRequest, request: Request, db: Annotated[Session, Depends(get_db)]):
    enforce_rate_limit(
        request,
        scope="auth_register",
        env_var="RATE_LIMIT_REGISTER",
        default_limit=5,
        default_window=300,
        subject=body.email,
        db=db,
        message="Demasiados intentos de registro.",
    )
    try:
        email = body.email.strip().lower()
        existing = db.query(User).filter(User.email == email).first()
        if existing:
            if existing.oauth_provider == "google" and not existing.password_hash:
                raise HTTPException(
                    400,
                    "Este correo ya está registrado con Google. Usa «Continuar con Google».",
                )
            raise HTTPException(400, "Este correo ya está registrado")

        free = db.query(Plan).filter(Plan.slug == "free").first()
        if not free:
            raise HTTPException(503, "Base de datos sin planes. Ejecuta: python scripts/init_db.py")

        user = User(
            email=email,
            password_hash=hash_password(body.password),
            full_name=body.full_name.strip() or email.split("@")[0],
            role=UserRole.user,
            email_verified=False,
        )
        db.add(user)
        db.flush()

        start, end = _period_bounds()
        db.add(
            Subscription(
                user_id=user.id,
                plan_id=free.id,
                status=SubscriptionStatus.active,
                current_period_start=start,
                current_period_end=end,
            )
        )
        db.commit()
        db.refresh(user)
        meta = issue_verification_code(db, user, enforce_cooldown=False)
        return AuthResponse(
            access_token="",
            user=_user_out(user),
            subscription=subscription_payload(db, user),
            requires_verification=True,
            verification_expires_in_seconds=meta["expires_in_seconds"],
            verification_cooldown_seconds=meta["cooldown_seconds"],
        )
    except HTTPException:
        raise
    except Exception as exc:
        db.rollback()
        raise http_db_error(exc) from exc


@router.post("/login", response_model=AuthResponse)
def login(body: LoginRequest, request: Request, db: Annotated[Session, Depends(get_db)]):
    enforce_rate_limit(
        request,
        scope="auth_login",
        env_var="RATE_LIMIT_LOGIN",
        default_limit=10,
        default_window=60,
        subject=body.email,
        db=db,
        message="Demasiados intentos de inicio de sesión.",
    )
    try:
        email = body.email.strip().lower()
        user = db.query(User).filter(User.email == email).first()
        if not user:
            raise HTTPException(401, "Correo o contraseña incorrectos")
        if not user.password_hash:
            raise HTTPException(
                401,
                "Esta cuenta usa Google. Inicia sesión con «Continuar con Google».",
            )
        if not verify_password(body.password, user.password_hash):
            raise HTTPException(401, "Correo o contraseña incorrectos")
        if not user.is_active:
            raise HTTPException(403, "Cuenta desactivada")
        if not user.email_verified:
            status = get_verification_status(db, email=user.email)
            raise HTTPException(
                403,
                {
                    "code": "EMAIL_NOT_VERIFIED",
                    "message": "Tu correo aún no está verificado. Ingresa el código enviado a tu correo.",
                    "expires_in_seconds": status["expires_in_seconds"],
                    "resend_available_in_seconds": status["resend_available_in_seconds"],
                },
            )
        return _auth_response(db, user)
    except HTTPException:
        raise
    except Exception as exc:
        raise http_db_error(exc) from exc


@router.post("/verify-email", response_model=AuthResponse)
def verify_email(body: VerifyEmailRequest, request: Request, db: Annotated[Session, Depends(get_db)]):
    enforce_rate_limit(
        request,
        scope="auth_verify",
        env_var="RATE_LIMIT_VERIFICATION",
        default_limit=10,
        default_window=300,
        subject=body.email,
        db=db,
    )
    user = verify_email_code(db, email=body.email, code=body.code)
    return _auth_response(db, user)


@router.post("/resend-verification")
def resend_verification(
    body: ResendVerificationRequest, request: Request, db: Annotated[Session, Depends(get_db)]
):
    enforce_rate_limit(
        request,
        scope="auth_resend",
        env_var="RATE_LIMIT_VERIFICATION",
        default_limit=10,
        default_window=300,
        subject=body.email,
        db=db,
    )
    user = db.query(User).filter(User.email == body.email).first()
    if not user:
        raise HTTPException(404, "Usuario no encontrado")
    meta = issue_verification_code(db, user, enforce_cooldown=True)
    return {"ok": True, **meta}


@router.post("/update-unverified-email")
def update_unverified_email_route(
    body: UpdateUnverifiedEmailRequest, request: Request, db: Annotated[Session, Depends(get_db)]
):
    enforce_rate_limit(
        request,
        scope="auth_update_unverified",
        env_var="RATE_LIMIT_VERIFICATION",
        default_limit=10,
        default_window=300,
        subject=body.current_email,
        db=db,
    )
    user = update_unverified_email(
        db,
        current_email=body.current_email,
        new_email=body.new_email,
        password=body.password,
    )
    status = get_verification_status(db, email=user.email)
    return {
        "ok": True,
        "email": user.email,
        "expires_in_seconds": status["expires_in_seconds"],
        "cooldown_seconds": status["cooldown_seconds"],
    }


@router.get("/verification-status")
def verification_status_route(
    email: str, request: Request, db: Annotated[Session, Depends(get_db)]
):
    enforce_rate_limit(
        request,
        scope="auth_verif_status",
        env_var="RATE_LIMIT_VERIFICATION",
        default_limit=20,
        default_window=60,
        subject=email,
        db=db,
    )
    return get_verification_status(db, email=email)


@router.get("/google/enabled")
def google_enabled():
    return {"enabled": google_oauth_configured()}


@router.get("/google")
def google_login_start(request: Request):
    if not google_oauth_configured():
        raise HTTPException(503, "Google OAuth no configurado en el servidor")
    origin = str(request.base_url).rstrip("/")
    state = create_oauth_state(return_url=origin)
    return RedirectResponse(build_google_authorize_url(state), status_code=302)


@router.get("/google/callback")
async def google_login_callback(
    db: Annotated[Session, Depends(get_db)],
    code: str = "",
    state: str = "",
    error: str = "",
):
    base = app_frontend_base()
    state_data: dict = {}
    if state:
        try:
            state_data = verify_oauth_state(state)
            if state_data.get("return_url"):
                base = state_data["return_url"]
        except Exception:
            pass

    if error:
        return RedirectResponse(
            f"{base}/login?oauth_error={quote(error)}",
            status_code=302,
        )
    if not code or not state:
        return RedirectResponse(
            f"{base}/login?oauth_error={quote('Faltan parámetros de Google')}",
            status_code=302,
        )
    try:
        if not state_data:
            state_data = verify_oauth_state(state)
        profile_raw = await exchange_google_code(code)
        profile = normalize_google_profile(profile_raw)
        user = find_or_create_google_user(db, profile)
        token = create_access_token(user.id, user.email, user.role.value)
        return RedirectResponse(
            f"{base}/login?access_token={quote(token)}",
            status_code=302,
        )
    except HTTPException as exc:
        return RedirectResponse(
            f"{base}/login?oauth_error={quote(str(exc.detail))}",
            status_code=302,
        )
    except Exception as exc:
        return RedirectResponse(
            f"{base}/login?oauth_error={quote('Error al iniciar con Google')}",
            status_code=302,
        )


@router.get("/me")
def me(
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
):
    return {
        "user": _user_out(user),
        "subscription": subscription_payload(db, user),
    }


@router.patch("/me")
def patch_me(
    body: UpdateProfileRequest,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
):
    try:
        updated = update_profile(db, user, full_name=body.full_name)
        return {"ok": True, "user": _user_out(updated)}
    except HTTPException:
        raise
    except Exception as exc:
        raise http_db_error(exc) from exc


@router.post("/me/password")
def post_change_password(
    body: ChangePasswordRequest,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
):
    try:
        updated = change_password(
            db,
            user,
            current_password=body.current_password,
            new_password=body.new_password,
        )
        return {"ok": True, "user": _user_out(updated)}
    except HTTPException:
        raise
    except Exception as exc:
        raise http_db_error(exc) from exc


@router.delete("/me")
def delete_me(
    body: DeleteAccountRequest,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
):
    try:
        delete_own_account(
            db,
            user,
            password=body.password,
            confirm_email=body.confirm_email,
        )
        return {"ok": True, "deleted": True}
    except HTTPException:
        raise
    except Exception as exc:
        raise http_db_error(exc) from exc


@router.post("/me/avatar")
async def upload_avatar(
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    file: UploadFile = File(...),
):
    """Sube o reemplaza la foto de perfil (JPG/PNG/WEBP, máx. 3 MB)."""
    try:
        url = await save_user_avatar(user.id, file)
        # cache-bust para que el navegador recargue la imagen
        stamped = f"{url}?v={int(datetime.utcnow().timestamp())}"
        user.avatar_url = stamped
        db.add(user)
        db.commit()
        db.refresh(user)
        return {"ok": True, "avatar_url": user.avatar_url, "user": _user_out(user)}
    except HTTPException:
        raise
    except Exception as exc:
        raise http_db_error(exc) from exc


@router.delete("/me/avatar")
def remove_avatar(
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
):
    """Quita la foto de perfil y vuelve a las iniciales."""
    try:
        delete_user_avatar(user.id)
        user.avatar_url = None
        db.add(user)
        db.commit()
        db.refresh(user)
        return {"ok": True, "avatar_url": None, "user": _user_out(user)}
    except Exception as exc:
        raise http_db_error(exc) from exc


@router.post("/forgot-password")
def forgot_password(
    body: ForgotPasswordRequest,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
):
    """Envía enlace de recuperación al correo (cuentas con contraseña local)."""
    enforce_rate_limit(
        request,
        scope="auth_forgot_password",
        env_var="RATE_LIMIT_PASSWORD_RESET",
        default_limit=5,
        default_window=300,
        subject=body.email,
        db=db,
        message="Demasiadas solicitudes de recuperación de contraseña.",
    )
    try:
        return request_password_reset(db, body.email)
    except HTTPException:
        raise
    except Exception as exc:
        raise http_db_error(exc) from exc


@router.get("/reset-password/validate")
def reset_password_validate(
    token: str, request: Request, db: Annotated[Session, Depends(get_db)]
):
    """Comprueba si el token del enlace sigue siendo válido."""
    enforce_rate_limit(
        request,
        scope="auth_reset_validate",
        env_var="RATE_LIMIT_PASSWORD_RESET",
        default_limit=10,
        default_window=300,
        db=db,
    )
    try:
        return validate_reset_token(db, token)
    except HTTPException:
        raise
    except Exception as exc:
        raise http_db_error(exc) from exc


@router.post("/reset-password")
def reset_password(
    body: ResetPasswordRequest, request: Request, db: Annotated[Session, Depends(get_db)]
):
    """Establece nueva contraseña con token del correo."""
    enforce_rate_limit(
        request,
        scope="auth_reset_password",
        env_var="RATE_LIMIT_PASSWORD_RESET",
        default_limit=5,
        default_window=300,
        db=db,
    )
    try:
        return reset_password_with_token(db, body.token, body.password)
    except HTTPException:
        raise
    except Exception as exc:
        raise http_db_error(exc) from exc
