"""Chat endpoint for routed LLM conversations."""

from typing import Any

from fastapi import APIRouter, HTTPException
from loguru import logger
from pydantic import BaseModel, Field

from src.agents.router_agent import RouterAgent
from src.api.services import RaceService
from src.llm.llm_factory import is_llm_runtime_enabled

router = APIRouter()

_LLM_DISABLED_DETAIL = (
    "LLM API key not configured. Set ANTHROPIC_API_KEY or OPENAI_API_KEY in the API "
    "server environment, then restart the API."
)
router_agent = RouterAgent()


class ChatRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=2000)
    driver_code: str = Field(..., min_length=2, max_length=4)
    current_lap: int = Field(..., ge=1)
    conversation_history: list[dict] = Field(default_factory=list)
    debug: bool = Field(default=False)
    live_replay_snapshot: dict[str, Any] | None = Field(
        default=None,
        description="Optional playhead snapshot from dashboard replay (sectors, gaps).",
    )


class ChatResponse(BaseModel):
    reply: str
    tools_used: list[str]
    route: str
    lap_used: int | None = None
    debug: dict | None = None


@router.post("/", response_model=ChatResponse)
async def chat(request: ChatRequest) -> ChatResponse:
    """Send a message to the AI race engineer and get a response.

    The agent builds the system prompt, applies conversation history, then one user turn with
    lap binding plus a single DRIVER_FEATURES row from the lap feature store (minimal context).
    """
    service = RaceService.get_instance()

    if not is_llm_runtime_enabled():
        raise HTTPException(status_code=503, detail=_LLM_DISABLED_DETAIL)

    try:
        result = await router_agent.chat(
            message=request.message,
            driver_code=request.driver_code,
            current_lap=request.current_lap,
            conversation_history=request.conversation_history,
            race_state=service.race_state if service.is_loaded else None,
            debug=request.debug,
            live_replay_snapshot=request.live_replay_snapshot,
        )
        return ChatResponse(
            reply=result["reply"],
            tools_used=result["tools_used"],
            route=result["route"],
            lap_used=result.get("lap_used"),
            debug=result.get("debug"),
        )
    except Exception as e:
        logger.error("Chat agent error: {}", e)
        raise HTTPException(status_code=500, detail=f"Agent error: {e}") from e
