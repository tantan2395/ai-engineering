# AI Document Extractor

A production-oriented FastAPI service that will extract validated, structured data from documents.

## Current milestone

The first milestone provides a testable LLM API foundation:

- `GET /health` verifies that the service is running.
- `POST /chat` validates a user message and sends it to an LLM.
- The HTTP route depends on an interface, so tests use a fake LLM without an API key or network call.

## Architecture

```text
Client -> FastAPI route -> LLMService interface -> Gemini API
```

The next milestone replaces free-form chat with PDF ingestion and a Pydantic-validated resume schema.

## Local setup

```bash
cp .env.example .env
# Set GEMINI_API_KEY in .env
uv sync --all-groups
uv run uvicorn app.main:app --reload
```

Open `http://127.0.0.1:8000/docs` for the interactive API documentation.

## Test and lint

```bash
uv run pytest
uv run ruff check .
```

## API

```bash
curl http://127.0.0.1:8000/health

curl -X POST http://127.0.0.1:8000/chat \
  -H 'Content-Type: application/json' \
  -d '{"message":"Explain structured LLM output in one sentence."}'
```
