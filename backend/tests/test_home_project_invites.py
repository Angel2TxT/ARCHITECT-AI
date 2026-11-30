"""Pruebas para invitaciones y unión con código a proyectos Casa Hogar."""

import unittest
from unittest.mock import MagicMock
from fastapi.testclient import TestClient

from api.server import app
from db.models import User
from api.deps import get_current_user, get_db


class HomeProjectInvitesApiTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)

    def test_routes_registered_in_fastapi(self):
        paths = app.openapi()["paths"]
        self.assertIn("/api/home-projects/invites/accept", paths)
        self.assertIn("/api/home-projects/{project_id}/members/invite", paths)

    def test_accept_invite_validates_token(self):
        mock_user = User(id=99, email="collaborator@example.com", role="user")
        mock_db = MagicMock()
        # Mock de consulta de invite vacía
        mock_db.query.return_value.filter.return_value.first.return_value = None

        app.dependency_overrides[get_current_user] = lambda: mock_user
        app.dependency_overrides[get_db] = lambda: mock_db
        try:
            # Token de 6 dígitos debe ser aceptado por el validador (no 422) y llegar al servicio (404 si no existe)
            res = self.client.post("/api/home-projects/invites/accept", json={"token": "123456"})
            self.assertEqual(res.status_code, 404)

            # Token muy corto (< 4) debe dar 422
            res_empty = self.client.post("/api/home-projects/invites/accept", json={"token": "12"})
            self.assertEqual(res_empty.status_code, 422)
        finally:
            app.dependency_overrides.pop(get_current_user, None)
            app.dependency_overrides.pop(get_db, None)

    def test_invite_member_optional_email(self):
        mock_user = User(id=99, email="owner@example.com", role="user")
        mock_db = MagicMock()
        mock_db.query.return_value.filter.return_value.first.return_value = None

        app.dependency_overrides[get_current_user] = lambda: mock_user
        app.dependency_overrides[get_db] = lambda: mock_db
        try:
            # Invitación con email vacío (código de obra abierto) debe pasar validación Pydantic
            res = self.client.post("/api/home-projects/nonexistent-id/members/invite", json={"email": "", "role": "editor"})
            # Proyecto no existe en mock_db -> 404 (no 422)
            self.assertEqual(res.status_code, 404)
        finally:
            app.dependency_overrides.pop(get_current_user, None)
            app.dependency_overrides.pop(get_db, None)

    def test_invite_registered_user_creates_pending_invite_and_notifies(self):
        from unittest.mock import patch
        from db.models import HomeProject, HomeProjectInvite
        from services import home_project_service

        owner = User(id=1, email="owner@example.com", full_name="Owner", role="user")
        target = User(id=2, email="collab@example.com", full_name="Collab", role="user")
        project = HomeProject(id="proj-1", user_id=1, name="Casa Norte")

        mock_db = MagicMock()
        # 1) User query -> target, 2) HomeProjectMember query -> None, 3) HomeProjectInvite conflict -> None
        q_user = MagicMock()
        q_user.filter.return_value.first.return_value = target
        q_member = MagicMock()
        q_member.filter.return_value.first.return_value = None
        q_invite = MagicMock()
        q_invite.filter.return_value.first.return_value = None
        mock_db.query.side_effect = [q_user, q_member, q_invite]

        with (
            patch.object(home_project_service, "get_home_project", return_value=project),
            patch.object(home_project_service, "_require_project_owner_or_admin"),
            patch.object(home_project_service, "assert_can_invite_members"),
            patch.object(home_project_service, "send_project_invite_email", return_value=True) as mock_mail,
            patch.object(home_project_service, "notify") as mock_notify,
            patch.object(home_project_service, "_log_event"),
        ):
            res = home_project_service.invite_project_member(
                mock_db, owner, "proj-1", email="collab@example.com", role="editor"
            )

        self.assertEqual(res["status"], "invite_created")
        self.assertTrue(res["email_sent"])
        self.assertEqual(len(res["token"]), 6)
        mock_mail.assert_called_once()
        mock_notify.assert_called_once()
        added_objs = [call.args[0] for call in mock_db.add.call_args_list]
        self.assertTrue(any(isinstance(obj, HomeProjectInvite) for obj in added_objs))

    def test_accept_invite_rejects_different_email(self):
        from datetime import datetime, timedelta
        from fastapi import HTTPException
        from db.models import HomeProjectInvite
        from services import home_project_service

        other_user = User(id=55, email="otro@example.com", role="user")
        invite = HomeProjectInvite(
            project_id="proj-1",
            email="destinatario@example.com",
            token="123456",
            invited_by=1,
            expires_at=datetime.utcnow() + timedelta(days=7),
        )
        mock_db = MagicMock()
        mock_db.query.return_value.filter.return_value.first.return_value = invite

        with self.assertRaises(HTTPException) as ctx:
            home_project_service.accept_project_invite(mock_db, other_user, "123456")
        self.assertEqual(ctx.exception.status_code, 403)
        self.assertIn("destinatario@example.com", str(ctx.exception.detail))


if __name__ == "__main__":
    unittest.main()
