"""Request-scoped LLM usage session id (set by ASGI middleware)."""

from __future__ import annotations

from contextvars import ContextVar

_llm_usage_session_id: ContextVar[str] = ContextVar("llm_usage_session_id", default="default")


def get_llm_usage_session_id() -> str:
    return _llm_usage_session_id.get()


def set_llm_usage_session_id(value: str) -> object:
    return _llm_usage_session_id.set(value)


def reset_llm_usage_session_id(token: object) -> None:
    _llm_usage_session_id.reset(token)
