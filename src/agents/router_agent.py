"""Router agent that chooses between race-engineer mode and direct mode."""

from __future__ import annotations

from typing import Any

from loguru import logger

from src.llm.llm_factory import get_llm
from src.utils.prompts import get_direct_system_prompt, get_router_prompt


class RouterAgent:
    """Routes chat requests to either tool-calling race mode or direct mode."""

    @staticmethod
    def _fallback_route(query: str) -> str:
        """Simple fallback when routing LLM is unavailable."""
        text = query.lower()
        direct_only = {"hi", "hello", "hey", "thanks", "thank you", "who are you"}
        if text.strip() in direct_only:
            return "DIRECT"
        return "TOOLS"

    async def route_query(self, query: str) -> str:
        """Return `TOOLS` or `DIRECT` for a user query."""
        prompt = get_router_prompt()
        messages = [
            {"role": "system", "content": prompt},
            {"role": "user", "content": f"Query: {query}\n\nAnswer with only: TOOLS or DIRECT"},
        ]
        try:
            route = (await get_llm(profile="router").invoke_async(messages)).strip().upper()
            if route not in {"TOOLS", "DIRECT"}:
                route = self._fallback_route(query)
            return route
        except Exception as exc:
            logger.warning("Router LLM failed; using fallback routing: {}", exc)
            return self._fallback_route(query)

    async def chat(
        self,
        message: str,
        driver_code: str,
        current_lap: int,
        conversation_history: list[dict[str, str]],
        race_state: Any | None,
        debug: bool = False,
        live_replay_snapshot: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Route a chat request and return response payload."""
        route = await self.route_query(message)
        logger.info("RouterAgent selected route: {}", route)

        if route == "DIRECT":
            direct_messages: list[dict[str, str]] = [
                {"role": "system", "content": get_direct_system_prompt()}
            ]
            for msg in conversation_history:
                role = msg.get("role")
                content = msg.get("content")
                if role in {"user", "assistant"} and isinstance(content, str):
                    direct_messages.append({"role": role, "content": content})
            direct_messages.append({"role": "user", "content": message})
            reply = await get_llm(profile="direct").invoke_async(direct_messages)
            return {
                "reply": reply,
                "tools_used": [],
                "route": "DIRECT",
                "lap_used": max(current_lap, 1),
                "debug": {
                    "route": "DIRECT",
                    "reason": "Router selected DIRECT path",
                } if debug else None,
            }

        if race_state is None:
            return {
                "reply": "No race loaded. Load a race first before asking race-engineer questions.",
                "tools_used": [],
                "route": "TOOLS",
                "lap_used": max(current_lap, 1),
                "debug": {
                    "route": "TOOLS",
                    "reason": "TOOLS route selected but race_state is not loaded",
                } if debug else None,
            }

        # Lazy import avoids circular dependency with existing agent module.
        from src.agent import run_agent

        result = await run_agent(
            message=message,
            driver_code=driver_code,
            current_lap=current_lap,
            conversation_history=conversation_history,
            race_state=race_state,
            debug=debug,
            live_replay_snapshot=live_replay_snapshot,
        )
        result["route"] = "TOOLS"
        if debug and result.get("debug") is not None:
            result["debug"]["route"] = "TOOLS"
        return result
