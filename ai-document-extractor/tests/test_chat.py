from fastapi.testclient import TestClient

from app.main import create_app
from app.models.resume import ResumeExtraction
from app.services.llm import get_llm_service


class FakeLLMService:
    async def chat(self, message: str) -> str:
        return f"Echo: {message}"
    async def extract_resume(self, text: str) -> ResumeExtraction:
        return ResumeExtraction(
            name="Maria Santos",
            skills=["Python", "FastAPI"]
        )


def create_test_client() -> TestClient:
    app = create_app()
    app.dependency_overrides[get_llm_service] = lambda: FakeLLMService()
    return TestClient(app, raise_server_exceptions=True)


def test_chat_returns_llm_response() -> None:
    with create_test_client() as client:
        response = client.post("/chat", json={"message": "Hello"})

    assert response.status_code == 200
    body = response.json()
    assert body["message"] == "Echo: Hello"
    assert body["model"] == "gemini-3.8-flash"
    assert body["latency_ms"] >= 0


def test_chat_rejects_an_empty_message() -> None:
    with create_test_client() as client:
        response = client.post("/chat", json={"message": ""})

    assert response.status_code == 422

