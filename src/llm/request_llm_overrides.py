"""Per-request LLM overrides from HTTP headers (browser session preferences)."""

from __future__ import annotations

from contextvars import ContextVar
from dataclasses import dataclass

_KNOWN_PROVIDERS = frozenset({"anthropic", "openai", "google", "groq"})


@dataclass(frozen=True)
class LlmRequestOverrides:
    """Empty strings mean \"no override\" for that field. API keys are never accepted from the client."""

    provider: str = ""
    model: str = ""


_llm_request_overrides: ContextVar[LlmRequestOverrides | None] = ContextVar(
    "llm_request_overrides",
    default=None,
)


def get_llm_request_overrides() -> LlmRequestOverrides:
    v = _llm_request_overrides.get()
    return v if v is not None else LlmRequestOverrides()


def set_llm_request_overrides(value: LlmRequestOverrides) -> object:
    return _llm_request_overrides.set(value)


def reset_llm_request_overrides(token: object) -> None:
    _llm_request_overrides.reset(token)


def parse_llm_override_headers(
    raw_provider: str | None,
    raw_model: str | None,
) -> LlmRequestOverrides:
    """Build overrides from client headers; validates provider against known keys."""
    prov = (raw_provider or "").strip().lower()
    if prov and prov not in _KNOWN_PROVIDERS:
        prov = ""
    model = (raw_model or "").strip()
    if len(model) > 160:
        model = model[:160]
    return LlmRequestOverrides(provider=prov, model=model)
