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


if __name__ == "__main__":
    unittest.main()
