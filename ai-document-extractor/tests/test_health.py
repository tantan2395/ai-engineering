from fastapi.testclient import TestClient

from app.main import create_app


def test_health_check_returns_ok() -> None:
    app = create_app()
    app.state.settings = None
    app.state.llm_service = None

    with TestClient(app, raise_server_exceptions=True) as client:
        response = client.get("/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}

