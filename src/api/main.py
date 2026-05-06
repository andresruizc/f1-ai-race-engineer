"""FastAPI application — F1 AI Race Engineer API."""

from contextlib import asynccontextmanager

import fastf1
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from loguru import logger
from pydantic import BaseModel

from src.api.llm_usage_middleware import LLMUsageSessionMiddleware
from src.api.routes import chat, dashboard, race
from src.llm.llm_factory import get_llm, is_llm_runtime_enabled
from src.utils.config import get_settings
from src.utils.prompts import get_direct_system_prompt

settings = get_settings()


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Startup/shutdown events."""
    logger.info("Starting F1 AI Race Engineer API")

    # Enable FastF1 cache on startup
    cache_dir = settings.get("fastf1", {}).get("cache_dir", "data/.fastf1_cache")
    fastf1.Cache.enable_cache(cache_dir)
    logger.info("FastF1 cache enabled at {}", cache_dir)

    yield

    logger.info("Shutting down F1 AI Race Engineer API")


app = FastAPI(
    title="F1 AI Race Engineer API",
    description="AI-powered F1 race engineer with real historical data",
    version="0.1.0",
    lifespan=lifespan,
)

# CORS — allow frontend to call the API
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings["api"]["cors_origins"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.add_middleware(LLMUsageSessionMiddleware)

# Routes
app.include_router(race.router, prefix="/api/race", tags=["race"])
app.include_router(chat.router, prefix="/api/chat", tags=["chat"])
app.include_router(dashboard.router, prefix="/api/dashboard", tags=["dashboard"])


@app.get("/health")
async def health():
    """Health check endpoint."""
    return {"status": "ok"}


class LLMQueryResponse(BaseModel):
    query: str
    answer: str
    mode: str = "llm_only"


@app.get("/api/v1/llm/query", response_model=LLMQueryResponse)
async def llm_query(query: str) -> LLMQueryResponse:
    """Minimal local endpoint for validating LLM wiring.
    """
    if not is_llm_runtime_enabled():
        raise HTTPException(
            status_code=503,
            detail=(
                "LLM API key not configured. Set ANTHROPIC_API_KEY or OPENAI_API_KEY "
                "in the API environment."
            ),
        )
    messages = [
        {"role": "system", "content": get_direct_system_prompt()},
        {"role": "user", "content": query},
    ]
    answer = await get_llm(profile="direct").invoke_async(messages)
    return LLMQueryResponse(query=query, answer=answer)


def cli() -> None:
    """CLI entry point for running the API via `uv run f1-api`."""
    import uvicorn

    host = settings.get("api", {}).get("host", "0.0.0.0")
    port = settings.get("api", {}).get("port", 8000)
    uvicorn.run(
        "src.api.main:app",
        host=host,
        port=port,
        reload=True,
        reload_dirs=["src"],
        timeout_keep_alive=120,
    )
