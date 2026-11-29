"""Pruebas de regresión de seguridad para la Fase P0."""

from __future__ import annotations

import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException
from sqlalchemy import BigInteger, create_engine
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from db.database import Base
from db.models import (
    HomeProject,
    HomeProjectDocument,
    HomeProjectMember,
    HomeProjectSection,
    HomeProjectStage,
    User,
)
from services.auth_service import _load_jwt_secret, hash_password
from services.home_project_service import (
    delete_stage_document,
    get_project_budget,
    update_project_budget,
)


@compiles(BigInteger, "sqlite")
def _compile_big_int_sqlite(type_, compiler, **kw):
    return "INTEGER"


class P0SecurityRegressionTests(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = create_engine(
            "sqlite://",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        Base.metadata.create_all(bind=self.engine)
        self.SessionLocal = sessionmaker(
            bind=self.engine, autoflush=False, autocommit=False
        )

    def tearDown(self) -> None:
        self.engine.dispose()

    def test_cfg_001_rejects_missing_or_default_jwt_secret(self) -> None:
        for bad_val in ("", "short-secret", "cambia-esto-en-produccion-plano-ia-2024", "genera-un-secreto-largo-y-aleatorio"):
            with patch.dict(os.environ, {"JWT_SECRET_KEY": bad_val}, clear=False):
                with self.assertRaises(RuntimeError):
                    _load_jwt_secret()

        with patch.dict(
            os.environ,
            {"JWT_SECRET_KEY": "a-very-strong-random-test-secret-with-32-plus-chars"},
            clear=False,
        ):
            self.assertGreaterEqual(len(_load_jwt_secret()), 32)

    def test_api_002_delete_stage_document_preserves_file_on_403(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            doc_path = Path(tmpdir) / "plano_privado.pdf"
            doc_path.write_bytes(b"%PDF-1.4\n%test\n")

            with self.SessionLocal() as db:
                owner = User(
                    email="owner@example.com",
                    password_hash=hash_password("Pass1234!"),
                    full_name="Owner",
                    role="user",
                    email_verified=True,
                )
                editor = User(
                    email="editor@example.com",
                    password_hash=hash_password("Pass1234!"),
                    full_name="Editor",
                    role="user",
                    email_verified=True,
                )
                db.add_all([owner, editor])
                db.flush()

                project = HomeProject(
                    id="proj-p0-002",
                    user_id=owner.id,
                    name="Proyecto Seguro",
                )
                db.add(project)
                db.flush()

                db.add(
                    HomeProjectMember(
                        project_id=project.id, user_id=editor.id, role="editor"
                    )
                )
                stage = HomeProjectStage(
                    project_id=project.id,
                    stage_number=1,
                    slug="preliminares",
                    title="Preliminares",
                )
                db.add(stage)
                db.flush()

                # Sección sin asignar (assigned_to_user_id is None): solo owner/admin puede borrar
                section = HomeProjectSection(
                    project_id=project.id,
                    stage_number=1,
                    title="Levantamiento",
                    assigned_to_user_id=None,
                )
                db.add(section)
                db.flush()

                doc = HomeProjectDocument(
                    project_id=project.id,
                    stage_number=1,
                    section_id=section.id,
                    user_id=owner.id,
                    original_filename="plano_privado.pdf",
                    stored_path=str(doc_path),
                    mime_type="application/pdf",
                    file_size=doc_path.stat().st_size,
                )
                db.add(doc)
                db.commit()
                doc_id = doc.id

            with self.SessionLocal() as db:
                editor_user = db.query(User).filter(User.email == "editor@example.com").first()
                with self.assertRaises(HTTPException) as ctx:
                    delete_stage_document(db, editor_user, "proj-p0-002", doc_id)
                self.assertEqual(ctx.exception.status_code, 403)

            # El archivo físico y el registro en BD deben seguir intactos
            self.assertTrue(doc_path.is_file())
            with self.SessionLocal() as db:
                still_there = (
                    db.query(HomeProjectDocument)
                    .filter(HomeProjectDocument.id == doc_id)
                    .first()
                )
                self.assertIsNotNone(still_there)

    def test_api_001_budget_uses_real_project_access_and_enforces_roles(self) -> None:
        with self.SessionLocal() as db:
            owner = User(
                email="owner.b@example.com",
                password_hash=hash_password("Pass1234!"),
                full_name="Owner B",
                role="user",
                email_verified=True,
            )
            viewer = User(
                email="viewer.b@example.com",
                password_hash=hash_password("Pass1234!"),
                full_name="Viewer B",
                role="user",
                email_verified=True,
            )
            outsider = User(
                email="outsider.b@example.com",
                password_hash=hash_password("Pass1234!"),
                full_name="Outsider B",
                role="user",
                email_verified=True,
            )
            db.add_all([owner, viewer, outsider])
            db.flush()

            project = HomeProject(
                id="proj-p0-budget",
                user_id=owner.id,
                name="Proyecto Presupuesto",
            )
            db.add(project)
            db.flush()
            db.add(
                HomeProjectMember(
                    project_id=project.id, user_id=viewer.id, role="viewer"
                )
            )
            db.commit()

        with self.SessionLocal() as db:
            owner_u = db.query(User).filter(User.email == "owner.b@example.com").first()
            viewer_u = db.query(User).filter(User.email == "viewer.b@example.com").first()
            outsider_u = db.query(User).filter(User.email == "outsider.b@example.com").first()

            res_viewer = get_project_budget(db, viewer_u, "proj-p0-budget")
            self.assertEqual(res_viewer["my_role"], "viewer")

            with self.assertRaises(HTTPException) as ctx_v:
                update_project_budget(
                    db,
                    viewer_u,
                    "proj-p0-budget",
                    {"total_estimated": 1000.0, "stages": []},
                )
            self.assertEqual(ctx_v.exception.status_code, 403)

            with self.assertRaises(HTTPException) as ctx_o:
                get_project_budget(db, outsider_u, "proj-p0-budget")
            self.assertEqual(ctx_o.exception.status_code, 404)

            res_owner = update_project_budget(
                db,
                owner_u,
                "proj-p0-budget",
                {"currency": "MXN", "total_estimated": 50000.0, "stages": []},
            )
            self.assertEqual(res_owner["total_estimated"], 50000.0)


if __name__ == "__main__":
    unittest.main()
