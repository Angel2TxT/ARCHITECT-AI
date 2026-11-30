"""Pruebas de validación de campos obligatorios y geolocalización al registrar proyectos en Casa Hogar."""

import unittest
from fastapi.testclient import TestClient

from api.server import app
from api.routes.home_projects import _require_home_access
from db.models import User
from api.deps import get_current_user


class HomeProjectMandatoryFieldsApiTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)

    def test_create_project_requires_auth(self):
        res = self.client.post("/api/home-projects", json={"name": "Obra Test"})
        self.assertIn(res.status_code, [401, 403])

    def test_create_project_rejects_missing_mandatory_fields(self):
        mock_user = User(id=1, email="test@example.com", role="user")
        app.dependency_overrides[get_current_user] = lambda: mock_user
        app.dependency_overrides[_require_home_access] = lambda: None
        try:
            # 1. Missing client_name
            res = self.client.post(
                "/api/home-projects",
                json={
                    "name": "Casa López",
                    "client_name": "",
                    "location": "Ocosingo, Chiapas",
                    "latitude": 16.9056,
                    "longitude": -92.0945,
                    "description": "Construcción residencial",
                },
            )
            self.assertEqual(res.status_code, 400)
            self.assertIn("cliente", res.json()["detail"].lower())

            # 2. Missing location
            res = self.client.post(
                "/api/home-projects",
                json={
                    "name": "Casa López",
                    "client_name": "Juan López",
                    "location": "",
                    "latitude": 16.9056,
                    "longitude": -92.0945,
                    "description": "Construcción residencial",
                },
            )
            self.assertEqual(res.status_code, 400)
            self.assertIn("ubicación", res.json()["detail"].lower())

            # 3. Missing latitude / longitude (geolocation mandatory)
            res = self.client.post(
                "/api/home-projects",
                json={
                    "name": "Casa López",
                    "client_name": "Juan López",
                    "location": "Ocosingo, Chiapas",
                    "description": "Construcción residencial",
                },
            )
            self.assertEqual(res.status_code, 400)
            self.assertIn("geolocalización", res.json()["detail"].lower())

            # 4. Missing description
            res = self.client.post(
                "/api/home-projects",
                json={
                    "name": "Casa López",
                    "client_name": "Juan López",
                    "location": "Ocosingo, Chiapas",
                    "latitude": 16.9056,
                    "longitude": -92.0945,
                    "description": "",
                },
            )
            self.assertEqual(res.status_code, 400)
            self.assertIn("descripción", res.json()["detail"].lower())
        finally:
            app.dependency_overrides.pop(get_current_user, None)
            app.dependency_overrides.pop(_require_home_access, None)


if __name__ == "__main__":
    unittest.main()
