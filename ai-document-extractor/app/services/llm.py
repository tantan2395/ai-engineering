from typing import Annotated, Protocol

from fastapi import Depends, Request
from google import genai
from google.genai import types

from app.config import Settings
from app.models.resume import ResumeExtraction


class LLMService(Protocol):
    async def chat(self, message: str) -> str:
        """Return a text response for a user message."""
    async def extract_resume(self, text: str) -> ResumeExtraction:
        """Extract structured information from resume text."""

class GeminiService:
    def __init__(self, settings: Settings) -> None:
        if not settings.gemini_api_key:
            raise ValueError("GEMINI_API_KEY must be configured to use the chat endpoint.")

        self._client = genai.Client(api_key=settings.gemini_api_key)
        self._model = settings.gemini_model

    async def chat(self, message: str) -> str:
        response = await self._client.aio.models.generate_content(
            model=self._model,
            contents=message,
            config=types.GenerateContentConfig(
                system_instruction="You are a concise and helpful assistant."
            ),
        )
        if not response.text:
            raise RuntimeError("Gemini returned no text response.")
        return response.text
    
    async def extract_resume(self, text: str) -> ResumeExtraction:
        response = await self._client.aio.models.generate_content(
            model=self._model,
            contents=text,
            config=types.GenerateContentConfig(
                system_instruction=(
                    "Extract resume information faithfully. "
                    "Use null for unknown scalar fields and empty lists for unknown collections. "
                    "Do not invent facts."
                ),
                response_mime_type="application/json",
                response_schema=ResumeExtraction
            )
        )
        if not response.text:
            raise RuntimeError("Gemini returned no text response.")
        return ResumeExtraction.model_validate_json(response.text)
            
def get_llm_service(request: Request) -> LLMService:
    """Create the configured provider only when a route needs it."""
    service = getattr(request.app.state, "llm_service", None)
    if service is None:
        service = GeminiService(request.app.state.settings)
        request.app.state.llm_service = service
    return service

LLMServiceDependency = Annotated[LLMService, Depends(get_llm_service)]
