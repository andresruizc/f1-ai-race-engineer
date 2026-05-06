"""Detect LiteLLM / provider failures where heuristic API fallbacks must not run."""

from __future__ import annotations

try:
    from litellm.exceptions import AuthenticationError as _LiteLLMAuthenticationError
except ImportError:
    _LiteLLMAuthenticationError = ()  # type: ignore[misc, assignment]


def is_llm_authentication_error(exc: BaseException) -> bool:
    """True when the failure is invalid/rejected API credentials (not transient model errors)."""
    if _LiteLLMAuthenticationError and isinstance(exc, _LiteLLMAuthenticationError):
        return True
    tname = type(exc).__name__
    if "Authentication" in tname:
        return True
    raw = str(exc).lower()
    needles = (
        "authentication_error",
        "invalid x-api-key",
        "incorrect api key",
        "invalid_api_key",
        "invalid api key",
        "api key not valid",
        "unauthorized",
    )
    return any(n in raw for n in needles)
