from pydantic import BaseModel, Field

from app.models.resume import ResumeExtraction


class ResumeTextExtractionRequest(BaseModel):
    text: str = Field(min_length=1, max_length=50_000)


class ResumeTextExtractionResponse(BaseModel):
    data: ResumeExtraction
    model: str
    latency_ms: int = Field(ge=0)

