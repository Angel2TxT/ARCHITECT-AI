"""Pruebas para eliminación de documentos en proyectos Casa Hogar."""

import unittest
from unittest.mock import MagicMock, patch
from fastapi.testclient import TestClient

from api.server import app
from db.models import User, HomeProject, HomeProjectDocument, HomeProjectStage
from api.deps import get_current_user, get_db
from services.home_project_service import _documents_for_stage


class HomeProjectDocumentDeleteTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)

    def test_delete_route_registered(self):
        paths = app.openapi()["paths"]
        self.assertIn("/api/home-projects/{project_id}/documents/{document_id}", paths)

    @patch("api.routes.home_projects.delete_stage_document")
    @patch("api.routes.home_projects.get_home_project")
    @patch("api.routes.home_projects._payload")
    def test_remove_document_returns_updated_project_payload(
        self, mock_payload, mock_get_proj, mock_del_doc
    ):
        mock_user = User(id=1, email="test@example.com", role="user")
        mock_db = MagicMock()
        mock_payload.return_value = {"id": "p1", "name": "Obra Test", "stages": []}
        mock_get_proj.return_value = MagicMock(id="p1")

        app.dependency_overrides[get_current_user] = lambda: mock_user
        app.dependency_overrides[get_db] = lambda: mock_db
        try:
            res = self.client.delete("/api/home-projects/p1/documents/42")
            self.assertEqual(res.status_code, 200)
            data = res.json()
            self.assertTrue(data.get("ok"))
            self.assertEqual(data.get("deleted_id"), 42)
            self.assertIn("project", data)
            mock_del_doc.assert_called_once_with(mock_db, mock_user, "p1", 42)
            mock_db.expire_all.assert_called()
        finally:
            app.dependency_overrides.pop(get_current_user, None)
            app.dependency_overrides.pop(get_db, None)

    def test_documents_for_stage_with_db_query(self):
        mock_db = MagicMock()
        mock_doc = MagicMock()
        mock_doc.id = 10
        mock_doc.original_filename = "plano.pdf"
        mock_doc.mime_type = "application/pdf"
        mock_doc.file_size = 1024
        mock_doc.section_id = None
        mock_doc.slot_key = None
        mock_doc.created_at = None

        mock_db.query.return_value.filter.return_value.order_by.return_value.all.return_value = [mock_doc]
        mock_proj = MagicMock(id="p1")

        docs = _documents_for_stage(mock_proj, stage_number=1, db=mock_db)
        self.assertEqual(len(docs), 1)
        self.assertEqual(docs[0]["id"], 10)


if __name__ == "__main__":
    unittest.main()
