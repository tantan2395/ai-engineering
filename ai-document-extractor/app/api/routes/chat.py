from time import perf_counter

from fastapi import APIRouter, HTTPException, Request, status

from app.models.chat import ChatRequest, ChatResponse
from app.services.llm import LLMServiceDependency

router = APIRouter(tags=["chat"])


@router.post("/chat", response_model=ChatResponse)
async def chat(
    payload: ChatRequest, request: Request, service: LLMServiceDependency
) -> ChatResponse:
    try:
        started_at = perf_counter()
        response = await service.chat(payload.message)
        latency_ms = round((perf_counter() - started_at) * 1000)
    except Exception as error:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="The language model is currently unavailable.",
        ) from error

    return ChatResponse(message=response, 
        model=request.app.state.settings.gemini_model, 
        latency_ms=latency_ms)

