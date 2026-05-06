"""Markdown-first conversation loop for the AI race engineer."""

import json
import re
from typing import Any

from loguru import logger

from src.context.driver_markdown_context import load_engineer_lap_context_for_prompt
from src.llm.llm_factory import get_llm
from src.race_state import RaceState
from src.utils.config import settings
from src.utils.prompts import get_race_engineer_system_prompt_template


def _rival_codes_from_live_snapshot(snap: dict[str, Any] | None) -> list[str]:
    """Car ahead / behind from replay UI (two extra DRIVER_FEATURES rows max)."""
    if not isinstance(snap, dict):
        return []
    out: list[str] = []
    for key in ("driver_ahead_code", "driver_behind_code"):
        v = snap.get(key)
        if isinstance(v, str) and v.strip():
            out.append(v.strip().upper())
    return out


def _compact_live_playhead_snapshot(snap: dict[str, Any] | None) -> dict[str, Any] | None:
    """Trim replay JSON: key timing fields + last 5 race-control lines (short msg)."""
    if not isinstance(snap, dict):
        return None

    slim: dict[str, Any] = {}
    scalar_keys = (
        "timing_lap",
        "frame_lap",
        "session_elapsed_seconds",
        "lap_complete",
        "lap_elapsed_seconds",
        "position",
        "gap_to_leader",
        "interval_to_car_ahead",
        "interval_car_behind_to_us",
        "driver_ahead_code",
        "driver_behind_code",
        "compound",
        "tyre_age_laps",
        "in_pit",
        "track_status",
    )
    for k in scalar_keys:
        if k in snap and snap[k] is not None:
            slim[k] = snap[k]

    st = snap.get("sector_times_seconds")
    if isinstance(st, dict):
        secs = {x: st.get(x) for x in ("s1", "s2", "s3") if st.get(x) is not None}
        if secs:
            slim["sector_times_seconds"] = secs

    rc = snap.get("recent_race_control")
    rc_out: list[dict[str, Any]] = []
    if isinstance(rc, list):
        for item in rc[-5:]:
            if not isinstance(item, dict):
                continue
            msg = str(item.get("msg", ""))
            if len(msg) > 96:
                msg = msg[:96] + "…"
            rc_out.append({"t": item.get("t"), "lap": item.get("lap"), "msg": msg})
    if rc_out:
        slim["recent_race_control"] = rc_out

    return slim if slim else None


def _extract_lap_mentions(query: str, *, cap: int) -> list[int]:
    text = query.lower()
    laps: set[int] = set()
    for start_str, end_str in re.findall(r"laps?\s*(\d{1,3})\s*[-to]+\s*(\d{1,3})", text):
        start = int(start_str)
        end = int(end_str)
        lo, hi = (start, end) if start <= end else (end, start)
        for lap in range(lo, hi + 1):
            if 1 <= lap <= cap:
                laps.add(lap)
    for lap_str in re.findall(r"\bl(?:ap)?\s*[-:]?\s*(\d{1,3})\b", text):
        lap = int(lap_str)
        if 1 <= lap <= cap:
            laps.add(lap)
    return sorted(laps)


def _relational_rival_query(text: str) -> bool:
    """True if the user is asking about gaps/position vs another car (allowed alongside focus driver)."""
    t = text.lower()
    patterns = [
        r"\bgap\b",
        r"\bgaps\b",
        r"\binterval\b",
        r"\bbehind\b",
        r"\bahead\b",
        r"\bin front\b",
        r"\bto p\d\b",
        r"\bclosing\b",
        r"\bpressure\b",
        r"\bdefend\b",
        r"\battack\b",
        r"\bversus\b",
        r"\bvs\.?\b",
        r"\bdistance\b",
        r"\bcar (ahead|behind)\b",
        r"\btime to\b",
        r"\bcatch(?:ing)?\b",
    ]
    return any(re.search(p, t) for p in patterns)


def _extract_explicit_driver_mentions(message: str, race_state: RaceState) -> set[str]:
    mentions: set[str] = set()
    text = message.lower()
    known_codes = {str(code).upper() for code in race_state.drivers.keys()}
    for token in re.findall(r"\b[A-Za-z]{2,4}\b", message):
        code = token.upper()
        if code in known_codes:
            mentions.add(code)

    for code, info in race_state.drivers.items():
        name = str((info or {}).get("name", "")).strip()
        if not name:
            continue
        parts = [p for p in re.split(r"\s+", name.lower()) if p]
        for part in parts[-2:]:
            if len(part) >= 3 and re.search(rf"\b{re.escape(part)}\b", text):
                mentions.add(str(code).upper())
                break
    return mentions


def build_system_prompt(
    driver_code: str, race_state: RaceState
) -> str:
    """Build the system prompt with race context injected."""
    driver_info = race_state.drivers.get(driver_code, {})
    driver_name = driver_info.get("name", driver_code)
    team_name = driver_info.get("team", "Unknown")

    tpl = get_race_engineer_system_prompt_template()
    return tpl.format(
        driver_name=driver_name,
        driver_code=driver_code,
        team_name=team_name,
        total_laps=race_state.total_laps,
        circuit_name=race_state.circuit_name,
        country=race_state.country,
        event_name=race_state.event_name,
        year=race_state.year,
    )


async def run_agent(
    message: str,
    driver_code: str,
    current_lap: int,
    conversation_history: list[dict[str, str]],
    race_state: RaceState,
    debug: bool = False,
    live_replay_snapshot: dict[str, Any] | None = None,
) -> dict[str, object]:
    """Race engineer turn: system prompt + compact structured context + small markdown + optional live JSON.

    Uses one DRIVER_FEATURES row for the focused driver plus up to two rival rows (ahead/behind from replay),
    a duplicate JSON copy of the focused row for parsing, and a trimmed live playhead snapshot when provided.
    """
    temperature = settings["llm"]["temperature"]
    max_tokens = settings["llm"]["max_tokens"]
    dc = driver_code.strip().upper()
    effective_lap = min(max(current_lap, 1), race_state.total_laps)
    tools_used: list[str] = []

    explicit_mentions = _extract_explicit_driver_mentions(message, race_state)
    off_driver_mentions = sorted(code for code in explicit_mentions if code != dc)
    if off_driver_mentions and not _relational_rival_query(message):
        return {
            "reply": (
                f"This console is locked to {dc}. "
                f"Switch the focused driver to {off_driver_mentions[0]} to ask that question."
            ),
            "tools_used": tools_used,
            "lap_used": effective_lap,
            "debug": {
                "effective_lap": effective_lap,
                "selected_driver": dc,
                "blocked_reason": "off_driver_query",
                "off_driver_mentions": off_driver_mentions,
            }
            if debug
            else None,
        }

    lap_mentions = _extract_lap_mentions(message, cap=race_state.total_laps)
    future_laps = [lap for lap in lap_mentions if lap > effective_lap]
    if future_laps:
        return {
            "reply": (
                f"I only know data up to lap {effective_lap}. "
                f"Lap {future_laps[0]} is in the future from this point."
            ),
            "tools_used": tools_used,
            "lap_used": effective_lap,
            "debug": {
                "effective_lap": effective_lap,
                "selected_driver": dc,
                "blocked_reason": "future_lap_query",
                "future_laps": future_laps,
            }
            if debug
            else None,
        }

    rivals = _rival_codes_from_live_snapshot(live_replay_snapshot)
    lap_ctx = load_engineer_lap_context_for_prompt(
        race_state, effective_lap, dc, rivals
    )
    compact_live = _compact_live_playhead_snapshot(live_replay_snapshot)

    system_prompt = build_system_prompt(dc, race_state)
    messages: list[dict[str, Any]] = [{"role": "system", "content": system_prompt}]

    for msg in conversation_history:
        messages.append({"role": msg["role"], "content": msg["content"]})

    lap_context = f"[Race Update — Lap {effective_lap}/{race_state.total_laps}]\n\n"
    blocks: list[str] = [lap_context]

    if lap_ctx.get("loaded"):
        feat = lap_ctx.get("focused_features") or {}
        blocks.append(
            "[Structured — focused driver (JSON, same lap as excerpt below)]\n"
            + json.dumps(feat, ensure_ascii=True)
        )
        blocks.append(
            "[DRIVER_FEATURES excerpt — markdown; may include car ahead/behind rows]\n"
            + str(lap_ctx["markdown"])
        )
    else:
        blocks.append(
            "[DRIVER_FEATURES excerpt]\n"
            f"unavailable=true reason={lap_ctx.get('reason')}\n"
            "No lap feature row for this lap/driver."
        )

    if compact_live is not None:
        blocks.append(
            "[Live playhead — compact JSON]\n"
            "Prefer for partial lap / live sectors; lap file row is completed-lap snapshot.\n"
            + json.dumps(compact_live, ensure_ascii=True)
        )

    blocks.append(f"[User Query]\n{message}")
    user_content = "\n\n".join(blocks)
    messages.append({"role": "user", "content": user_content})

    debug_trace: dict[str, Any] | None = None
    if debug:
        debug_trace = {
            "effective_lap": effective_lap,
            "selected_driver": dc,
            "lap_row_loaded": bool(lap_ctx.get("loaded")),
            "lap_row_path": lap_ctx.get("path"),
            "lap_row_reason": lap_ctx.get("reason"),
            "rows_included": lap_ctx.get("rows_included"),
            "rival_codes_from_snapshot": rivals,
            "compact_live_included": compact_live is not None,
            "mode": "engineer_compact_context",
        }

    try:
        reply, _meta = await get_llm(profile=None).invoke_async_with_metadata(
            messages,
            temperature=temperature,
            max_tokens=max_tokens,
        )
    except Exception as e:
        logger.error("LiteLLM completion failed: {}", e)
        return {
            "reply": "Sorry, I'm having trouble connecting to the AI service right now.",
            "tools_used": tools_used,
            "lap_used": effective_lap,
        }
    result_payload: dict[str, object] = {
        "reply": reply,
        "tools_used": tools_used,
        "lap_used": effective_lap,
    }
    if debug_trace is not None:
        result_payload["debug"] = debug_trace
    return result_payload
