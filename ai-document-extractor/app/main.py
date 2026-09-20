from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI

from app.api.routes.chat import router as chat_router
from app.api.routes.extraction import router as extraction_router
from app.api.routes.health import router as health_router
from app.config import get_settings


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    settings = get_settings()
    app.state.settings = settings
    app.state.llm_service = None
    yield


def create_app() -> FastAPI:
    app = FastAPI(
        title="AI Document Extractor",
        version="0.1.0",
        lifespan=lifespan,
    )
    app.include_router(health_router)
    app.include_router(chat_router)
    app.include_router(extraction_router)
    return app


app = create_app()

