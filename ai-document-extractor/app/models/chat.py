from pydantic import BaseModel, Field


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=8_000, examples=["What can you do?"])


class ChatResponse(BaseModel):
    message: str
    model: str
    latency_ms: int = Field(ge=0)

