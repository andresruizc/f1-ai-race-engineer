"""LiteLLM factory and thin wrapper used across the backend."""

from __future__ import annotations

import asyncio
import functools
import os
from typing import Any

from loguru import logger

from src.llm.model_pricing import estimate_cost_usd
from src.llm.request_llm_overrides import get_llm_request_overrides
from src.llm.usage_context import get_llm_usage_session_id
from src.llm.usage_store import record_llm_call
from src.utils.config import get_llm_config

try:
    from litellm import completion, completion_cost
except ImportError:
    completion = None
    completion_cost = None

PROVIDER_API_KEY_MAP = {
    "anthropic": "ANTHROPIC_API_KEY",
    "openai": "OPENAI_API_KEY",
    "google": "GOOGLE_API_KEY",
    "groq": "GROQ_API_KEY",
}

# Values copied from .env.example or tutorials — non-empty but not real keys (Docker/local pain).
_PLACEHOLDER_API_KEY_VALUES = frozenset(
    {
        "...",
        "xxx",
        "changeme",
        "placeholder",
        "your-api-key",
        "your_api_key",
        "replace_me",
        "todo",
        "none",
        "null",
        "sk-xxx",
        "sk-...",
    }
)


def _meaningful_api_key_value(raw: str | None) -> bool:
    """True when the env value looks like a real secret, not empty or a tutorial placeholder."""
    v = (raw or "").strip()
    if not v:
        return False
    if v.startswith("#"):
        return False
    if v.lower() in _PLACEHOLDER_API_KEY_VALUES:
        return False
    return True


def detect_provider_from_model(model_name: str) -> str | None:
    """Infer provider from model name when not explicitly set."""
    model = (model_name or "").lower()
    if model.startswith("anthropic/") or "claude" in model:
        return "anthropic"
    if model.startswith("openai/") or "gpt" in model:
        return "openai"
    if model.startswith("google/") or "gemini" in model:
        return "google"
    if model.startswith("groq/"):
        return "groq"
    return None


def format_model_name(model_name: str, provider: str | None) -> str:
    """Ensure model name is in a LiteLLM-compatible format."""
    if "/" in model_name:
        return model_name
    if provider == "openai" and model_name.startswith("gpt"):
        return model_name
    if provider:
        return f"{provider}/{model_name}"
    return model_name


def _model_base_id(model: str) -> str:
    m = (model or "").lower().strip()
    if "/" in m:
        return m.split("/", 1)[-1]
    return m


def resolve_completion_temperature(model: str, requested: float) -> float:
    """LiteLLM/OpenAI: GPT-5 family models only support ``temperature=1`` (other values raise UnsupportedParamsError)."""
    if _model_base_id(model).startswith("gpt-5"):
        return 1.0
    return float(requested)


def completion_output_cap_kwargs(model: str, limit: int) -> dict[str, Any]:
    """OpenAI GPT-5 rejects ``max_tokens``; the API expects ``max_completion_tokens`` instead."""
    if _model_base_id(model).startswith("gpt-5"):
        return {"max_completion_tokens": max(1, int(limit))}
    return {"max_tokens": max(1, int(limit))}


def normalize_llm_message_content(raw: Any) -> str:
    """Coerce ``message.content`` to str — OpenAI GPT-5 may return a list of structured parts."""
    if raw is None:
        return ""
    if isinstance(raw, str):
        return raw
    if isinstance(raw, list):
        parts: list[str] = []
        for item in raw:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, dict):
                txt = item.get("text")
                if isinstance(txt, str):
                    parts.append(txt)
        return "".join(parts)
    return str(raw)


class LiteLLMWrapper:
    """Small utility around `litellm.completion`."""

    def __init__(
        self,
        model: str,
        provider: str | None = None,
        api_key: str | None = None,
        temperature: float = 0.2,
        max_tokens: int = 4096,
        *,
        usage_profile: str = "main",
    ) -> None:
        if completion is None:
            raise ImportError("litellm is not installed. Install it to use LLM features.")

        self.provider = provider or detect_provider_from_model(model)
        self.model = format_model_name(model, self.provider)
        self.temperature = temperature
        self.max_tokens = max_tokens
        self.usage_profile = usage_profile
        self._api_key = (api_key or "").strip() or None

        logger.info(
            "Initialized LLM wrapper | profile={} provider={} model={}",
            self.usage_profile,
            self.provider or "auto",
            self.model,
        )

    def _complete_sync(self, messages: list[dict[str, str]], session_id: str, **kwargs: Any) -> tuple[str, dict[str, Any]]:
        req_temp = kwargs.get("temperature", self.temperature)
        eff_temp = resolve_completion_temperature(self.model, float(req_temp))
        cap = int(kwargs.get("max_tokens", self.max_tokens))
        call_kw: dict[str, Any] = {
            "model": self.model,
            "messages": messages,
            "temperature": eff_temp,
            **completion_output_cap_kwargs(self.model, cap),
        }
        if self._api_key:
            call_kw["api_key"] = self._api_key
        # GPT-5 is strict about Chat Completions params; let LiteLLM drop unsupported extras.
        if _model_base_id(self.model).startswith("gpt-5"):
            call_kw["drop_params"] = True
        response = completion(**call_kw)
        choices = getattr(response, "choices", None) or []
        if not choices:
            logger.warning("LLM completion returned no choices | model={}", self.model)
            return "", {
                "model": self.model,
                "usage": {},
                "cost_usd": None,
                "cost_source": "none",
            }
        raw_content = getattr(choices[0].message, "content", None)
        content = normalize_llm_message_content(raw_content)

        usage_obj = getattr(response, "usage", None)
        usage: dict[str, Any] = {}
        if usage_obj is not None:
            if isinstance(usage_obj, dict):
                usage = {**usage_obj}
            else:
                usage = {
                    "prompt_tokens": getattr(usage_obj, "prompt_tokens", None),
                    "completion_tokens": getattr(usage_obj, "completion_tokens", None),
                    "total_tokens": getattr(usage_obj, "total_tokens", None),
                }

        resolved_model = str(getattr(response, "model", None) or self.model)
        pt = int(usage.get("prompt_tokens") or 0)
        ct = int(usage.get("completion_tokens") or 0)

        cost_usd: float | None = None
        cost_source = "unknown"
        if completion_cost is not None:
            try:
                c = completion_cost(completion_response=response)
                if c is not None and c >= 0:
                    cost_usd = float(c)
                    cost_source = "litellm"
            except Exception:
                pass
        if cost_usd is None:
            est = estimate_cost_usd(resolved_model, pt, ct)
            if est is not None:
                cost_usd = round(est, 8)
                cost_source = "estimated"

        record_llm_call(
            session_id,
            profile=self.usage_profile,
            model=resolved_model,
            prompt_tokens=pt,
            completion_tokens=ct,
            cost_usd=cost_usd,
            cost_source=cost_source,
        )

        meta = {
            "model": resolved_model,
            "usage": usage,
            "cost_usd": cost_usd,
            "cost_source": cost_source,
        }
        return content, meta

    def invoke(self, messages: list[dict[str, str]], **kwargs: Any) -> str:
        """Blocking completion call."""
        sid = kwargs.pop("_session_id", None) or get_llm_usage_session_id()
        content, _meta = self._complete_sync(messages, sid, **kwargs)
        return content

    def invoke_with_metadata(self, messages: list[dict[str, str]], **kwargs: Any) -> tuple[str, dict[str, Any]]:
        """Blocking completion call that also returns provider metadata/usage."""
        sid = kwargs.pop("_session_id", None) or get_llm_usage_session_id()
        return self._complete_sync(messages, sid, **kwargs)

    async def invoke_async(self, messages: list[dict[str, str]], **kwargs: Any) -> str:
        """Async wrapper for non-blocking use in FastAPI endpoints."""
        sid = get_llm_usage_session_id()
        loop = asyncio.get_running_loop()
        fn = functools.partial(self._complete_sync, messages, sid, **kwargs)
        content, _meta = await loop.run_in_executor(None, fn)
        return content

    async def invoke_async_with_metadata(
        self,
        messages: list[dict[str, str]],
        **kwargs: Any,
    ) -> tuple[str, dict[str, Any]]:
        """Async wrapper returning completion plus provider metadata/usage."""
        sid = get_llm_usage_session_id()
        loop = asyncio.get_running_loop()
        fn = functools.partial(self._complete_sync, messages, sid, **kwargs)
        return await loop.run_in_executor(None, fn)


def is_llm_api_key_configured() -> bool:
    """True when Anthropic or OpenAI API key is set (the only providers supported in Settings / this app).

    YAML may default to one provider while only the other key is set; the browser override picks
    the active provider.
    """
    return provider_env_key_configured("anthropic") or provider_env_key_configured("openai")


def provider_env_key_configured(provider: str) -> bool:
    """True when the provider's API key is set in the process environment (e.g. .env on the API server)."""
    env_name = PROVIDER_API_KEY_MAP.get((provider or "").strip().lower())
    if not env_name:
        return False
    return _meaningful_api_key_value(os.getenv(env_name))


def provider_api_keys_status() -> dict[str, bool]:
    """Per-provider env key presence for the dashboard (never exposes secret values)."""
    return {p: provider_env_key_configured(p) for p in PROVIDER_API_KEY_MAP}


def is_llm_runtime_enabled() -> bool:
    """True when Anthropic or OpenAI API key is present on the API process.

    Browser overrides (Settings) may target one provider while only the other key is set — we still
    expose AI tabs so users can switch provider; ``get_llm`` uses the override at call time.
    """
    return is_llm_api_key_configured()


def get_llm(
    profile: str | None = None,
    provider: str | None = None,
    model: str | None = None,
    api_key: str | None = None,
    **kwargs: Any,
) -> LiteLLMWrapper:
    """Create an LLM wrapper from config profile and optional overrides."""
    cfg = get_llm_config(profile)
    ov = get_llm_request_overrides()
    ov_prov = (ov.provider or "").strip().lower()
    ov_model = (ov.model or "").strip()
    override_requested = bool(ov_prov and ov_model)
    # Stale browser headers (e.g. OpenAI from an old session) must not win if that key is missing;
    # otherwise we call the wrong vendor and get AuthenticationError.
    override_usable = override_requested and provider_env_key_configured(ov_prov)
    if override_requested and not override_usable:
        logger.warning(
            "Ignoring X-LLM-Provider={!r} (no API key for that vendor); using YAML profile={!r} defaults",
            ov_prov,
            profile or "main",
        )

    if override_usable:
        selected_model = model or ov_model or cfg.get("model", "claude-sonnet-4-20250514")
        selected_provider = (
            provider
            or ov_prov
            or cfg.get("provider")
            or detect_provider_from_model(str(selected_model))
        )
    else:
        selected_model = model or cfg.get("model", "claude-sonnet-4-20250514")
        selected_provider = (
            provider
            or cfg.get("provider")
            or detect_provider_from_model(str(selected_model))
        )
    selected_temp = kwargs.get("temperature", cfg.get("temperature", 0.2))
    selected_max_tokens = kwargs.get("max_tokens", cfg.get("max_tokens", 4096))

    selected_api_key = api_key
    if not selected_api_key:
        env_var = PROVIDER_API_KEY_MAP.get(selected_provider or "")
        selected_api_key = os.getenv(env_var) if env_var else None

    usage_profile = profile if profile else "main"

    return LiteLLMWrapper(
        model=selected_model,
        provider=selected_provider,
        api_key=selected_api_key,
        temperature=selected_temp,
        max_tokens=selected_max_tokens,
        usage_profile=usage_profile,
    )
