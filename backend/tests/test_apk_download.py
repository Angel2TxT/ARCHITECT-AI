from fastapi.testclient import TestClient
from api.server import app

client = TestClient(app)

def test_apk_info_endpoint():
    response = client.get("/api/download/apk/info")
    assert response.status_code == 200
    data = response.json()
    assert "available" in data
    assert "download_url" in data
    if data["available"]:
        assert data["filename"] == "ARCHITECT.apk"
        assert data["size_bytes"] > 0
        assert data["size_mb"] > 0

def test_apk_download_endpoint():
    response = client.get("/api/download/apk")
    # If the APK exists on the filesystem, it should return 200 and APK content-type
    if response.status_code == 200:
        assert response.headers["content-type"] == "application/vnd.android.package-archive"
        assert 'attachment; filename="ARCHITECT.apk"' in response.headers["content-disposition"]
        assert response.headers.get("x-content-type-options") == "nosniff"
    else:
        assert response.status_code == 404
