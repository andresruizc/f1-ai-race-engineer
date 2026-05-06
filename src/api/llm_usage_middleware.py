"""Attach X-LLM-Session-Id to a context var for the request lifetime."""

from __future__ import annotations

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import Response

from src.llm.request_llm_overrides import (
    parse_llm_override_headers,
    reset_llm_request_overrides,
    set_llm_request_overrides,
)
from src.llm.usage_context import reset_llm_usage_session_id, set_llm_usage_session_id

_HEADER = "x-llm-session-id"
_HEADER_PROVIDER = "x-llm-provider"
_HEADER_MODEL = "x-llm-model"


class LLMUsageSessionMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next) -> Response:
        raw = request.headers.get(_HEADER) or ""
        sid = raw.strip() or "default"
        session_token = set_llm_usage_session_id(sid)
        overrides = parse_llm_override_headers(
            request.headers.get(_HEADER_PROVIDER),
            request.headers.get(_HEADER_MODEL),
        )
        override_token = set_llm_request_overrides(overrides)
        try:
            return await call_next(request)
        finally:
            reset_llm_request_overrides(override_token)
            reset_llm_usage_session_id(session_token)
