from fastapi.testclient import TestClient

from api.server import app


def test_mobile_health_endpoint():
    client = TestClient(app)
    response = client.get("/api/mobile/health")

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert payload["service"] == "mobile"
    assert "/api/mobile/register" in payload["endpoints"]
    assert "/api/mobile/device-token" in payload["endpoints"]
    assert "fcm_configured" in payload


def test_mobile_register_requires_valid_body():
    client = TestClient(app)
    response = client.post("/api/mobile/register", json={})

    assert response.status_code == 422


def test_safe_form_helpers_prevent_form_object_attribute_error():
    from fastapi import Form
    from api.routes.analyze import _safe_str, _safe_float, _safe_int

    form_default_str = Form("")
    form_default_val = Form("test_val")
    form_default_float = Form(0.0)
    form_default_int = Form(123)

    assert _safe_str(form_default_str).strip() == ""
    assert _safe_str(form_default_val).strip() == "test_val"
    assert _safe_float(form_default_float) == 0.0
    assert _safe_int(form_default_int) == 123


def test_mobile_app_blocks_free_and_starter_allows_pro_enterprise(monkeypatch):
    from types import SimpleNamespace
    import pytest
    from fastapi import HTTPException
    from db.models import UserRole
    from services import subscription_service

    def _make_sub(slug: str, name: str, allow_mobile: bool):
        plan = SimpleNamespace(
            slug=slug,
            name=name,
            features={"mobile_app": allow_mobile},
            allow_real_model=slug != "free",
            max_file_mb=10,
            analyses_limit_monthly=30,
        )
        return SimpleNamespace(plan=plan)

    regular_user = SimpleNamespace(id=10, email="u@test.com", role=UserRole.user)
    admin_user = SimpleNamespace(id=1, email="admin@architect.local", role=UserRole.admin)

    monkeypatch.setattr(subscription_service, "get_effective_operator", lambda _u: None)
    monkeypatch.setattr(subscription_service, "is_admin_user", lambda u: u.role == UserRole.admin)

    for slug, name in (("free", "Gratis"), ("starter", "Starter")):
        monkeypatch.setattr(
            subscription_service,
            "ensure_subscription",
            lambda _db, _u, s=slug, n=name: _make_sub(s, n, False),
        )
        with pytest.raises(HTTPException) as exc:
            subscription_service.assert_can_use_mobile_app(None, regular_user)
        assert exc.value.status_code == 402
        assert "Pro y Enterprise" in exc.value.detail

    for slug, name in (("pro", "Pro"), ("enterprise", "Enterprise")):
        monkeypatch.setattr(
            subscription_service,
            "ensure_subscription",
            lambda _db, _u, s=slug, n=name: _make_sub(s, n, True),
        )
        subscription_service.assert_can_use_mobile_app(None, regular_user)

    # Admin siempre tiene acceso aunque su suscripción base no tenga mobile_app
    monkeypatch.setattr(
        subscription_service,
        "ensure_subscription",
        lambda _db, _u: _make_sub("free", "Gratis", False),
    )
    subscription_service.assert_can_use_mobile_app(None, admin_user)


def test_google_enabled_endpoint():
    client = TestClient(app)
    response = client.get("/api/auth/google/enabled")
    assert response.status_code == 200
    payload = response.json()
    assert "enabled" in payload
    assert "client_id" in payload


def test_google_callback_mobile_redirects_to_app_scheme():
    from services.google_oauth_service import create_oauth_state

    state = create_oauth_state(return_url="https://architect-ia.tech", mobile=True)
    client = TestClient(app)
    response = client.get(
        f"/api/auth/google/callback?state={state}&error=access_denied",
        follow_redirects=False,
    )
    assert response.status_code == 302
    assert response.headers["location"] == "architect://auth/callback?oauth_error=access_denied"


def test_mobile_google_login_requires_valid_body():
    client = TestClient(app)
    response = client.post("/api/mobile/google-login", json={"id_token": "short"})
    assert response.status_code == 422


def test_mobile_google_login_success(monkeypatch):
    from types import SimpleNamespace
    from api.routes import mobile as mobile_routes
    from db.database import get_db

    async def _fake_verify(_token: str):
        return {
            "email": "google.user@test.com",
            "oauth_subject": "sub-123",
            "full_name": "Google User",
            "avatar_url": None,
        }

    fake_user = SimpleNamespace(id=77, email="google.user@test.com")
    monkeypatch.setattr(mobile_routes, "verify_google_id_token", _fake_verify)
    monkeypatch.setattr(mobile_routes, "find_or_create_google_user", lambda _db, _p: fake_user)
    monkeypatch.setattr(mobile_routes, "assert_can_use_mobile_app", lambda _db, _u: None)
    monkeypatch.setattr(
        mobile_routes,
        "_auth_response",
        lambda _db, _u: SimpleNamespace(
            access_token="jwt-token-abc",
            token_type="bearer",
            user={"id": 77, "email": "google.user@test.com"},
            subscription={"plan": "pro"},
        ),
    )
    app.dependency_overrides[get_db] = lambda: None
    try:
        client = TestClient(app)
        response = client.post(
            "/api/mobile/google-login",
            json={"id_token": "x" * 30},
        )
        assert response.status_code == 200
        payload = response.json()
        assert payload["ok"] is True
        assert payload["access_token"] == "jwt-token-abc"
        assert payload["user"]["email"] == "google.user@test.com"
    finally:
        app.dependency_overrides.clear()


