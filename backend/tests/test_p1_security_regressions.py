"""Pruebas de regresión de seguridad para la Fase P1 (AUTH-003, AUTH-004, API-004, API-006)."""

from __future__ import annotations

import os
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import BigInteger, create_engine
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from api.server import app
from db.database import Base, get_db
from db.models import (
    HomeProject,
    HomeProjectMember,
    HomeProjectSection,
    Plan,
    Subscription,
    SubscriptionStatus,
    User,
)
from services.auth_service import hash_password
from services.billing_checkout_service import (
    checkout_session_preview,
    complete_demo_checkout,
    create_checkout_token,
)
from services.guest_trial_service import (
    GUEST_COOKIE,
    _verify_guest_cookie,
    reserve_guest_ask,
)
from services.home_project_service import (
    _permissions_for_role,
    get_home_project,
    remove_project_member,
    update_home_project,
)
from services.rate_limit_service import extract_client_ip, reset_memory_limits
from services.subscription_service import ensure_subscription


@compiles(BigInteger, "sqlite")
def _compile_big_int_sqlite(type_, compiler, **kw):
    return "INTEGER"


class P1SecurityRegressionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.engine = create_engine(
            "sqlite://",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        Base.metadata.create_all(bind=cls.engine)
        cls.SessionLocal = sessionmaker(
            bind=cls.engine, autoflush=False, autocommit=False
        )
        with cls.SessionLocal() as db:
            db.add_all(
                [
                    Plan(
                        slug="free",
                        name="Gratis",
                        price_monthly_cents=0,
                        analyses_limit_monthly=5,
                        allow_real_model=False,
                        max_file_mb=5,
                    ),
                    Plan(
                        slug="pro",
                        name="Pro",
                        price_monthly_cents=29900,
                        analyses_limit_monthly=100,
                        allow_real_model=True,
                        max_file_mb=25,
                    ),
                ]
            )
            db.commit()

        def override_get_db():
            db = cls.SessionLocal()
            try:
                yield db
            finally:
                db.close()

        app.dependency_overrides[get_db] = override_get_db
        cls.client = TestClient(app)

    @classmethod
    def tearDownClass(cls) -> None:
        app.dependency_overrides.clear()
        cls.engine.dispose()

    def setUp(self) -> None:
        reset_memory_limits()

    # --- AUTH-003: Rate limiting ---

    def test_auth_003_login_rate_limit_returns_429_and_retry_after(self) -> None:
        with patch.dict(
            os.environ,
            {"RATE_LIMIT_ENABLED": "1", "RATE_LIMIT_LOGIN": "2/60"},
            clear=False,
        ):
            for _ in range(2):
                res = self.client.post(
                    "/api/auth/login",
                    json={"email": "nobody@example.com", "password": "wrongpassword"},
                )
                self.assertEqual(res.status_code, 401)

            blocked = self.client.post(
                "/api/auth/login",
                json={"email": "nobody@example.com", "password": "wrongpassword"},
            )
            self.assertEqual(blocked.status_code, 429)
            self.assertIn("Retry-After", blocked.headers)
            self.assertEqual(blocked.json()["detail"]["code"], "rate_limited")

    def test_auth_003_ignores_untrusted_forwarded_headers(self) -> None:
        untrusted_req = SimpleNamespace(
            client=SimpleNamespace(host="198.51.100.10"),
            headers={"X-Forwarded-For": "1.2.3.4", "CF-Connecting-IP": "5.6.7.8"},
        )
        self.assertEqual(extract_client_ip(untrusted_req), "198.51.100.10")

        trusted_req = SimpleNamespace(
            client=SimpleNamespace(host="127.0.0.1"),
            headers={"X-Forwarded-For": "203.0.113.9, 127.0.0.1"},
        )
        self.assertEqual(extract_client_ip(trusted_req), "203.0.113.9")

    # --- AUTH-004: Guest security ---

    def test_auth_004_rejects_forged_guest_cookie_and_sets_signed_cookie(self) -> None:
        self.client.cookies.set(GUEST_COOKIE, "forged-guest-id-12345678")
        res = self.client.get("/api/guest/status")
        self.assertEqual(res.status_code, 200)
        cookie_val = res.cookies.get(GUEST_COOKIE)
        self.assertIsNotNone(cookie_val)
        self.assertIsNotNone(_verify_guest_cookie(cookie_val))
        self.assertNotIn("forged-guest-id", cookie_val or "")

    def test_auth_004_concurrent_guest_ask_enforces_atomic_quota(self) -> None:
        import tempfile
        from pathlib import Path

        gid = "11111111-1111-4111-8111-111111111111"
        with tempfile.TemporaryDirectory() as tmpdir:
            db_file = Path(tmpdir) / "conc.db"
            conc_engine = create_engine(
                f"sqlite:///{db_file}",
                connect_args={"check_same_thread": False, "timeout": 15},
            )
            Base.metadata.create_all(bind=conc_engine)
            ConcSession = sessionmaker(bind=conc_engine, autoflush=False, autocommit=False)

            def attempt(_idx: int) -> int:
                with ConcSession() as db:
                    try:
                        reserve_guest_ask(db, gid)
                        return 200
                    except HTTPException as exc:
                        return exc.status_code

            with ThreadPoolExecutor(max_workers=4) as pool:
                statuses = list(pool.map(attempt, range(4)))
            conc_engine.dispose()

        self.assertEqual(statuses.count(200), 1)
        self.assertEqual(statuses.count(402), 3)

    def test_auth_004_ip_budget_blocks_cookie_reset_bypass(self) -> None:
        with patch.dict(
            os.environ,
            {"GUEST_IP_MAX_ASKS": "1/86400", "RATE_LIMIT_GUEST": "50/60"},
            clear=False,
        ):
            with patch("api.routes.guest.answer_construction_question", return_value={"answer": "ok", "sources": []}):
                self.client.cookies.clear()
                r1 = self.client.post("/api/guest/ask", data={"message": "Altura minima de losa?"})
                self.assertEqual(r1.status_code, 200, r1.text)

                # Simula borrar cookies y reiniciar sesion
                self.client.cookies.clear()
                r2 = self.client.post("/api/guest/ask", data={"message": "Otra pregunta valida"})
                self.assertEqual(r2.status_code, 429)

    def test_auth_004_guest_preview_rejects_oversized_file(self) -> None:
        with patch("api.routes.guest.MAX_FILE_MB", 1):
            big_bytes = b"A" * (1024 * 1024 + 32)
            res = self.client.post(
                "/api/guest/preview",
                files={"file": ("plano.png", big_bytes, "image/png")},
            )
            self.assertEqual(res.status_code, 413)

    # --- API-004: Billing & Checkout ---

    def test_api_004_demo_checkout_blocked_in_production_and_replay_prevented(self) -> None:
        with self.SessionLocal() as db:
            u1 = User(
                email="payer1@example.com",
                password_hash=hash_password("Pass1234!"),
                full_name="Payer 1",
                role="user",
                email_verified=True,
            )
            u2 = User(
                email="payer2@example.com",
                password_hash=hash_password("Pass1234!"),
                full_name="Payer 2",
                role="user",
                email_verified=True,
            )
            db.add_all([u1, u2])
            db.commit()
            db.refresh(u1)
            db.refresh(u2)
            u1_id, u2_id = u1.id, u2.id

        token = create_checkout_token(
            user_id=u1_id,
            plan_slug="pro",
            return_url="/legacy-app",
            amount_due_cents=29900,
        )

        # Bloqueado en produccion
        with patch.dict(os.environ, {"APP_ENV": "production"}, clear=False):
            with self.SessionLocal() as db:
                user1 = db.get(User, u1_id)
                with self.assertRaises(HTTPException) as ctx_prod:
                    complete_demo_checkout(db, user1, token)
                self.assertEqual(ctx_prod.exception.status_code, 403)
                with self.assertRaises(HTTPException) as ctx_prev:
                    checkout_session_preview(db, token)
                self.assertEqual(ctx_prev.exception.status_code, 403)

        # Bloqueado para otro usuario
        with self.SessionLocal() as db:
            user2 = db.get(User, u2_id)
            with self.assertRaises(HTTPException) as ctx_other:
                complete_demo_checkout(db, user2, token)
            self.assertEqual(ctx_other.exception.status_code, 403)

        # Primer uso OK; replay rechazado con 409
        with patch("services.billing_checkout_service._issue_purchase_receipt", return_value={"id": 1}):
            with self.SessionLocal() as db:
                user1 = db.get(User, u1_id)
                done = complete_demo_checkout(db, user1, token)
                self.assertEqual(done["status"], "completed")

            with self.SessionLocal() as db:
                user1 = db.get(User, u1_id)
                with self.assertRaises(HTTPException) as ctx_replay:
                    complete_demo_checkout(db, user1, token)
                self.assertEqual(ctx_replay.exception.status_code, 409)

    def test_api_004_canceled_or_expired_paid_subscription_downgrades_to_free(self) -> None:
        with self.SessionLocal() as db:
            pro = db.query(Plan).filter(Plan.slug == "pro").first()
            u = User(
                email="expired.pro@example.com",
                password_hash=hash_password("Pass1234!"),
                full_name="Expired Pro",
                role="user",
                email_verified=True,
            )
            db.add(u)
            db.flush()
            db.add(
                Subscription(
                    user_id=u.id,
                    plan_id=pro.id,
                    status=SubscriptionStatus.canceled,
                    current_period_start=datetime.utcnow() - timedelta(days=30),
                    current_period_end=datetime.utcnow() - timedelta(days=1),
                )
            )
            db.commit()

        with self.SessionLocal() as db:
            u = db.query(User).filter(User.email == "expired.pro@example.com").first()
            sub = ensure_subscription(db, u)
            self.assertEqual(sub.plan.slug, "free")
            self.assertFalse(sub.plan.allow_real_model)

    # --- API-006: Project Authorization ---

    def test_api_006_viewer_cannot_rename_and_removed_member_loses_access(self) -> None:
        self.assertFalse(_permissions_for_role("viewer")["can_rename_project"])
        self.assertTrue(_permissions_for_role("editor")["can_rename_project"])
        self.assertTrue(_permissions_for_role("owner")["can_rename_project"])

        with self.SessionLocal() as db:
            owner = User(
                email="p1.owner@example.com",
                password_hash=hash_password("Pass1234!"),
                full_name="Owner",
                role="user",
                email_verified=True,
            )
            viewer = User(
                email="p1.viewer@example.com",
                password_hash=hash_password("Pass1234!"),
                full_name="Viewer",
                role="user",
                email_verified=True,
            )
            editor = User(
                email="p1.editor@example.com",
                password_hash=hash_password("Pass1234!"),
                full_name="Editor",
                role="user",
                email_verified=True,
            )
            outsider = User(
                email="p1.outsider@example.com",
                password_hash=hash_password("Pass1234!"),
                full_name="Outsider",
                role="user",
                email_verified=True,
            )
            db.add_all([owner, viewer, editor, outsider])
            db.flush()

            project = HomeProject(
                id="proj-p1-authz",
                user_id=owner.id,
                name="Proyecto Original",
            )
            db.add(project)
            db.flush()
            db.add_all(
                [
                    HomeProjectMember(project_id=project.id, user_id=viewer.id, role="viewer"),
                    HomeProjectMember(project_id=project.id, user_id=editor.id, role="editor"),
                ]
            )
            sec = HomeProjectSection(
                project_id=project.id,
                stage_number=1,
                title="Apartado Editor",
                assigned_to_user_id=editor.id,
            )
            db.add(sec)
            db.commit()
            sec_id = sec.id
            editor_id = editor.id

        with self.SessionLocal() as db:
            owner_u = db.query(User).filter(User.email == "p1.owner@example.com").first()
            viewer_u = db.query(User).filter(User.email == "p1.viewer@example.com").first()
            editor_u = db.query(User).filter(User.email == "p1.editor@example.com").first()
            outsider_u = db.query(User).filter(User.email == "p1.outsider@example.com").first()

            # Viewer no puede renombrar (403)
            with self.assertRaises(HTTPException) as ctx_v:
                update_home_project(db, viewer_u, "proj-p1-authz", name="Hackeado")
            self.assertEqual(ctx_v.exception.status_code, 403)

            # Ajeno recibe 404
            with self.assertRaises(HTTPException) as ctx_o:
                update_home_project(db, outsider_u, "proj-p1-authz", name="Ajeno")
            self.assertEqual(ctx_o.exception.status_code, 404)

            # Editor y Owner sí pueden renombrar
            updated = update_home_project(db, editor_u, "proj-p1-authz", name="Nombre Editor")
            self.assertEqual(updated.name, "Nombre Editor")

            # Al eliminar al editor, pierde acceso y se limpia assigned_to_user_id
            remove_project_member(db, owner_u, "proj-p1-authz", editor_id)
            with self.assertRaises(HTTPException) as ctx_removed:
                get_home_project(db, editor_u.id, "proj-p1-authz")
            self.assertEqual(ctx_removed.exception.status_code, 404)

            refreshed_sec = db.get(HomeProjectSection, sec_id)
            self.assertIsNone(refreshed_sec.assigned_to_user_id)


if __name__ == "__main__":
    unittest.main()
