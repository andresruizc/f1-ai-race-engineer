"""In-memory per-session LLM call log (tokens + estimated cost)."""

from __future__ import annotations

import threading
from collections import defaultdict
from datetime import UTC, datetime
from typing import Any

from src.llm.model_pricing import estimate_cost_usd, pricing_reference_list

_MAX_EVENTS_PER_SESSION = 250
_lock = threading.Lock()
# session_id -> list of event dicts
_events: dict[str, list[dict[str, Any]]] = defaultdict(list)


def record_llm_call(
    session_id: str,
    *,
    profile: str,
    model: str,
    prompt_tokens: int,
    completion_tokens: int,
    cost_usd: float | None,
    cost_source: str,
) -> None:
    sid = (session_id or "").strip() or "default"
    event = {
        "at": datetime.now(UTC).isoformat(),
        "profile": profile,
        "model": model,
        "prompt_tokens": int(prompt_tokens),
        "completion_tokens": int(completion_tokens),
        "total_tokens": int(prompt_tokens) + int(completion_tokens),
        "cost_usd": cost_usd,
        "cost_source": cost_source,
    }
    with _lock:
        bucket = _events[sid]
        bucket.append(event)
        overflow = len(bucket) - _MAX_EVENTS_PER_SESSION
        if overflow > 0:
            del bucket[0:overflow]


def clear_session(session_id: str) -> None:
    sid = (session_id or "").strip() or "default"
    with _lock:
        _events.pop(sid, None)


def _aggregate(events: list[dict[str, Any]]) -> dict[str, Any]:
    total_prompt = sum(int(e["prompt_tokens"]) for e in events)
    total_completion = sum(int(e["completion_tokens"]) for e in events)
    cost_sum = 0.0
    cost_known = 0
    for e in events:
        c = e.get("cost_usd")
        if c is not None:
            cost_sum += float(c)
            cost_known += 1
    by_profile: dict[str, dict[str, Any]] = {}
    for e in events:
        p = str(e["profile"])
        if p not in by_profile:
            by_profile[p] = {
                "calls": 0,
                "prompt_tokens": 0,
                "completion_tokens": 0,
                "cost_usd_sum": 0.0,
                "cost_known_calls": 0,
            }
        bp = by_profile[p]
        bp["calls"] += 1
        bp["prompt_tokens"] += int(e["prompt_tokens"])
        bp["completion_tokens"] += int(e["completion_tokens"])
        c = e.get("cost_usd")
        if c is not None:
            bp["cost_usd_sum"] += float(c)
            bp["cost_known_calls"] += 1
    return {
        "calls": len(events),
        "prompt_tokens": total_prompt,
        "completion_tokens": total_completion,
        "cost_usd_sum": round(cost_sum, 6) if cost_known else None,
        "cost_known_calls": cost_known,
        "by_profile": by_profile,
    }


def session_summary(session_id: str) -> dict[str, Any]:
    sid = (session_id or "").strip() or "default"
    with _lock:
        events = list(_events.get(sid, []))
    agg = _aggregate(events)
    # Fallback total from reference table when per-call costs were unknown
    ref_cost: float | None = None
    if agg["calls"] and agg["cost_usd_sum"] is None:
        ref_cost = 0.0
        for e in events:
            est = estimate_cost_usd(str(e["model"]), int(e["prompt_tokens"]), int(e["completion_tokens"]))
            if est is not None:
                ref_cost += est
            else:
                ref_cost = None
                break
        if ref_cost is not None:
            ref_cost = round(ref_cost, 6)
    display_total_cost_usd = agg["cost_usd_sum"] if agg["cost_usd_sum"] is not None else ref_cost
    return {
        "session_id": sid,
        "totals": agg,
        "display_total_cost_usd": display_total_cost_usd,
        "recent_calls": list(reversed(events[-50:])),
        "pricing_reference": pricing_reference_list(),
        "estimated_cost_usd_from_table": ref_cost,
        "disclaimer": (
            "Costs are estimates from LiteLLM or the reference table; use your provider invoice as source of truth."
        ),
    }
