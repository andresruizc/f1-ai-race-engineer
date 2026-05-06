"""Reference $/1M token prices for UI + fallback when LiteLLM cost is unavailable.

Figures are approximate public list prices; verify against your provider.
Order: first substring match wins (list is longest-match first).
"""

from __future__ import annotations

from typing import Any

def _provider_for_substring(sub: str) -> str:
    s = sub.lower()
    if s.startswith("claude"):
        return "Anthropic"
    if s.startswith("gpt"):
        return "OpenAI"
    if s.startswith("gemini"):
        return "Google"
    return "Other"


_PROVIDER_SORT_RANK: dict[str, int] = {
    "Anthropic": 0,
    "OpenAI": 1,
    "Google": 2,
    "Other": 99,
}

# Substrings listed in Settings → Reference pricing only (same model ids as the dashboard pickers;
# ``_PRICING_TABLE`` may list more rows for ``estimate_cost_usd`` on arbitrary YAML models).
_PRICING_REFERENCE_UI_SUBSTRINGS: frozenset[str] = frozenset(
    {
        "claude-sonnet-4-20250514",
        "claude-sonnet-4-6",
        "gpt-4o",
        "gpt-5-mini",
    }
)


# (substring, display_name, input_usd_per_1m, output_usd_per_1m)
# Order matters: first substring match wins — list longer/specific ids before shorter prefixes (e.g. claude-sonnet-4-6 before claude-sonnet-4).
_PRICING_TABLE: tuple[tuple[str, str, float, float], ...] = (
    ("claude-sonnet-4-20250514", "Claude Sonnet 4 (2025-05)", 3.0, 15.0),
    ("claude-sonnet-4-6", "Claude Sonnet 4.6", 3.0, 15.0),
    ("claude-sonnet-4", "Claude Sonnet 4", 3.0, 15.0),
    ("claude-3-5-sonnet", "Claude 3.5 Sonnet", 3.0, 15.0),
    ("claude-3-5-haiku", "Claude 3.5 Haiku", 0.8, 4.0),
    ("claude-3-opus", "Claude 3 Opus", 15.0, 75.0),
    ("claude-3-sonnet", "Claude 3 Sonnet", 3.0, 15.0),
    ("gpt-5-mini", "GPT-5 mini", 0.25, 2.0),
    ("gpt-5-nano", "GPT-5 nano", 0.05, 0.4),
    ("gpt-4o-mini", "GPT-4o mini", 0.15, 0.6),
    ("gpt-4o", "GPT-4o", 2.5, 10.0),
    ("gpt-4-turbo", "GPT-4 Turbo", 10.0, 30.0),
    ("gpt-3.5-turbo", "GPT-3.5 Turbo", 0.5, 1.5),
    ("gemini-2.0-flash", "Gemini 2.0 Flash", 0.1, 0.4),
    ("gemini-1.5-pro", "Gemini 1.5 Pro", 1.25, 5.0),
)


def pricing_reference_list() -> list[dict[str, Any]]:
    """Reference rows shown in Settings (picker-aligned); cost matching still uses full ``_PRICING_TABLE``."""
    seen: set[str] = set()
    out: list[dict[str, Any]] = []
    for sub, name, inp, outp in _PRICING_TABLE:
        if sub not in _PRICING_REFERENCE_UI_SUBSTRINGS:
            continue
        if sub in seen:
            continue
        seen.add(sub)
        prov = _provider_for_substring(sub)
        out.append(
            {
                "provider": prov,
                "match": sub,
                "display": name,
                "input_usd_per_1m_tokens": inp,
                "output_usd_per_1m_tokens": outp,
            }
        )
    out.sort(key=lambda r: (_PROVIDER_SORT_RANK.get(str(r["provider"]), 99), str(r["display"]).lower()))
    return out


def estimate_cost_usd(model: str, prompt_tokens: int, completion_tokens: int) -> float | None:
    """Return estimated spend from the reference table, or None if unknown."""
    m = (model or "").lower()
    for sub, _name, inp, outp in _PRICING_TABLE:
        if sub in m:
            return (prompt_tokens / 1_000_000.0) * inp + (completion_tokens / 1_000_000.0) * outp
    return None
