from time import perf_counter

from fastapi import APIRouter, HTTPException, Request, status

from app.models.extraction import ResumeTextExtractionRequest, ResumeTextExtractionResponse
from app.services.llm import LLMServiceDependency

router = APIRouter(tags=["extract"])

@router.post("/extract/resume/text", response_model=ResumeTextExtractionResponse)
async def extraction(
    payload: ResumeTextExtractionRequest, request: Request, service: LLMServiceDependency
) -> ResumeTextExtractionResponse:
    try:
        started_at = perf_counter()
        response = await service.extract_resume(payload.text)
        latency_ms = round((perf_counter() - started_at) * 1000)
    except Exception as error:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="The language model is currently unavailable.",
        ) from error    
    return ResumeTextExtractionResponse(
        data=response,
        model=request.app.state.settings.gemini_model, 
        latency_ms=latency_ms
    )
