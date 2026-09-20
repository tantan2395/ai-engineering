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


def test_extract_resume_returns_llm_response() -> None:
    resume_text = (
        "Maria Santos\n"
        "Backend Developer\n"
        "maria@example.com\n\n"
        "Skills: Python, FastAPI, PostgreSQL\n\n"
        "Experience\n"
        "Acme Corp — Backend Developer (2023-present)\n"
        "Built REST APIs and improved PostgreSQL query performance.\n\n"
        "Education\n"
        "BS Computer Science, University of the Philippines, 2022"
    )
    
    with create_test_client() as client:
        response = client.post("/extract/resume/text", json={"text": resume_text})

    assert response.status_code == 200
    body = response.json()
    assert body["data"]["name"] == "Maria Santos"
    assert body["data"]["skills"] == ["Python", "FastAPI"]
    assert body["model"] == "gemini-3.8-flash"
    assert body["latency_ms"] >= 0
    
def test_extract_resume_with_empty_text_returns_validation_error() -> None:
    with create_test_client() as client:
        response = client.post("/extract/resume/text", json={"text": ""})
    
    assert response.status_code == 422


