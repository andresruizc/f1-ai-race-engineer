"""Dashboard API endpoints for the React frontend.

Exposes all data that the Streamlit dashboard computes, serialised as JSON
so the React frontend can render charts and the race replay animation.
"""

from __future__ import annotations

import asyncio
import functools
import json
import math
import re
import sys
from concurrent.futures import ProcessPoolExecutor
from datetime import UTC, datetime
from typing import Any

import pandas as pd
from fastapi import APIRouter, Header, HTTPException, Query
from fastapi.responses import Response
from loguru import logger
from pydantic import BaseModel, Field

from src.api.services import RaceService
from src.context.driver_markdown_context import (
    _resolve_race_export_dir,
    load_driver_markdown_context,
    load_race_markdown_context,
    load_race_summary_lap_corpus,
)
from src.dashboard.colors import team_color
from src.llm.llm_errors import is_llm_authentication_error
from src.llm.llm_factory import get_llm, is_llm_runtime_enabled, provider_api_keys_status
from src.utils.config import get_llm_config, get_replay_lap_summary_backward_window
from src.utils.driver_name_fix import fix_driver_name_typos_in_text
from src.utils.prompts import (
    format_ai_post_race_qa_user_prompt,
    format_lap_times_in_text,
    get_ai_insights_system_prompt,
    get_ai_post_race_qa_system_prompt,
    get_race_summary_system_prompt,
    get_race_summary_user_prompt_template,
    get_replay_lap_summary_system_prompt,
    get_replay_lap_summary_user_prompt_template,
    get_telemetry_insights_system_prompt,
    get_telemetry_insights_user_prompt_template,
)

router = APIRouter()

_LLM_DISABLED_DETAIL = (
    "LLM API key not configured. Set ANTHROPIC_API_KEY or OPENAI_API_KEY in the API "
    "server environment (see README), then restart the API."
)

_LLM_AUTH_HTTP_DETAIL = (
    "The LLM provider rejected this API key (authentication failed). "
    "Update OPENAI_API_KEY or ANTHROPIC_API_KEY on the API server and restart."
)


def _require_llm_runtime() -> None:
    """Fail closed so LLM routes do not return misleading heuristic/fallback copy without keys."""
    if not is_llm_runtime_enabled():
        raise HTTPException(status_code=503, detail=_LLM_DISABLED_DETAIL)


def _reraise_if_llm_auth(exc: BaseException) -> None:
    """Do not serve heuristic fallbacks when credentials are wrong."""
    if is_llm_authentication_error(exc):
        raise HTTPException(status_code=503, detail=_LLM_AUTH_HTTP_DETAIL) from exc


@router.get("/capabilities")
async def dashboard_capabilities() -> dict[str, Any]:
    """Expose whether LLM-backed features can run and which providers have env API keys set."""
    llm_base = get_llm_config(None)
    return {
        "ai_enabled": is_llm_runtime_enabled(),
        "provider_api_keys_configured": provider_api_keys_status(),
        "default_llm": {
            "provider": str(llm_base.get("provider") or ""),
            "model": str(llm_base.get("model") or ""),
        },
    }


@router.get("/llm-defaults")
async def dashboard_llm_defaults() -> dict[str, str]:
    """Base LLM provider/model from settings.yaml (plus env overrides), for UI defaults."""
    cfg = get_llm_config(None)
    return {
        "provider": str(cfg.get("provider") or ""),
        "model": str(cfg.get("model") or ""),
    }


@router.get("/llm-usage")
async def dashboard_llm_usage(
    x_llm_session_id: str | None = Header(None, alias="X-LLM-Session-Id"),
) -> dict[str, Any]:
    """Per-browser-session LLM token and cost totals (in-memory on the API process)."""
    from src.llm.usage_store import session_summary

    sid = (x_llm_session_id or "").strip() or "default"
    return session_summary(sid)


@router.post("/llm-usage/reset")
async def dashboard_llm_usage_reset(
    x_llm_session_id: str | None = Header(None, alias="X-LLM-Session-Id"),
) -> dict[str, str]:
    """Clear recorded usage for the session id sent by the UI."""
    from src.llm.usage_store import clear_session

    sid = (x_llm_session_id or "").strip() or "default"
    clear_session(sid)
    return {"status": "ok", "session_id": sid}


# Replay payload cache per loaded race + interval.
# Stores pre-serialised JSON bytes so the event loop never has to serialise the huge dict.
_REPLAY_CACHE: dict[tuple[int, str, str, float, int], bytes] = {}
_REPLAY_CACHE_VERSION = 5
# In-flight replay futures: prevents N concurrent requests from each spawning a subprocess.
_REPLAY_IN_FLIGHT: dict[tuple[int, str, str, float, int], "asyncio.Future[bytes]"] = {}

# Pre-built session snapshots keyed by (year, event_name, circuit_name).
# Built during /race/load so the subsequent replay build never runs the
# 5-second snapshot extraction on the event-loop's GIL.
_SNAPSHOT_CACHE: dict[tuple[int, str, str], "tuple[_SessionData, dict]"] = {}
_QUALIFYING_CACHE: dict[tuple[int, int], dict[str, Any]] = {}


def _snapshot_key(state: Any) -> tuple[int, str, str]:
    return (int(state.year), str(state.event_name), str(state.circuit_name))


def _warm_snapshot_cache(state: Any) -> None:
    """Build and cache the session snapshot (called from race/load in a thread)."""
    _SNAPSHOT_CACHE.clear()
    _QUALIFYING_CACHE.clear()
    _REPLAY_CACHE.clear()
    key = _snapshot_key(state)
    _SNAPSHOT_CACHE[key] = _build_session_snapshot(state.session)
_AI_INSIGHTS_CACHE: dict[tuple[int, str, str], dict[str, Any]] = {}
_RACE_SUMMARY_CACHE: dict[tuple[int, str, str], dict[str, Any]] = {}
_REPLAY_LAP_SUMMARY_CACHE: dict[tuple[int, str, str, int, int], dict[str, Any]] = {}

# ── ProcessPoolExecutor for GIL-free replay computation ──────────────────────
# Using a subprocess pool (max_workers=1) ensures the heavy replay computation
# runs in a completely separate OS process, freeing the uvicorn event loop's GIL
# so all other HTTP requests continue to be served normally.
_replay_process_pool: ProcessPoolExecutor | None = None


def _get_replay_pool() -> ProcessPoolExecutor:
    global _replay_process_pool
    if _replay_process_pool is None:
        _replay_process_pool = ProcessPoolExecutor(
            max_workers=1,
            initializer=_worker_init,
            initargs=(sys.path[:],),
        )
    return _replay_process_pool


def _worker_init(parent_sys_path: list[str]) -> None:
    """Ensure the project root is importable inside the subprocess worker."""
    for p in reversed(parent_sys_path):
        if p not in sys.path:
            sys.path.insert(0, p)


class _SessionData:
    """Picklable container holding all session DataFrames needed for replay.

    Strips FastF1 DataFrame subclasses down to plain pandas DataFrames so the
    object can safely cross the process boundary via pickle.
    """

    __slots__ = (
        "results", "laps", "pos_data", "car_data",
        "track_status", "weather_data", "race_control_messages",
        "t0_date",
    )

    def __init__(
        self,
        results: "pd.DataFrame",
        laps: "pd.DataFrame",
        pos_data: "dict[str, pd.DataFrame]",
        car_data: "dict[str, pd.DataFrame]",
        track_status: "pd.DataFrame",
        weather_data: "pd.DataFrame",
        race_control_messages: "pd.DataFrame",
        t0_date: Any,
    ) -> None:
        self.results = results
        self.laps = laps
        self.pos_data = pos_data
        self.car_data = car_data
        self.track_status = track_status
        self.weather_data = weather_data
        self.race_control_messages = race_control_messages
        self.t0_date = t0_date


def _as_plain_df(obj: Any) -> "pd.DataFrame":
    """Convert a FastF1/pandas DataFrame (or None) to a plain picklable DataFrame.

    Uses a dict-of-Series construction so column dtypes (including timedelta64)
    are preserved while the FastF1 DataFrame subclass is stripped away.
    """
    if obj is None or not hasattr(obj, "columns"):
        return pd.DataFrame()
    if obj.empty:
        return pd.DataFrame(columns=list(obj.columns))
    return pd.DataFrame({col: obj[col] for col in obj.columns}).reset_index(drop=True)


def _build_session_snapshot(session: Any) -> "tuple[_SessionData, dict]":
    """Extract everything from a FastF1 Session into picklable plain objects.

    Returns (session_data, precomputed) where precomputed holds all values
    that require FastF1 method calls (pick_fastest, get_telemetry, get_circuit_info).
    These are computed here in the main process so the subprocess never needs
    to call any FastF1-specific methods.
    """
    from src.dashboard.replay_engine import (
        _build_drs_zones,
        _build_hires_track,
        _build_sector_markers,
        _get_rotation_center,
    )

    raw_pos = session.pos_data or {}
    raw_car = session.car_data if isinstance(session.car_data, dict) else {}

    session_data = _SessionData(
        results=_as_plain_df(session.results),
        laps=_as_plain_df(session.laps),
        pos_data={k: _as_plain_df(v) for k, v in raw_pos.items()},
        car_data={k: _as_plain_df(v) for k, v in raw_car.items()},
        track_status=_as_plain_df(session.track_status),
        weather_data=_as_plain_df(getattr(session, "weather_data", None)),
        race_control_messages=_as_plain_df(getattr(session, "race_control_messages", None)),
        t0_date=getattr(session, "t0_date", None),
    )

    # Circuit info
    rotation_deg = 0.0
    corners = None
    try:
        ci = session.get_circuit_info()
        rotation_deg = float(ci.rotation) if hasattr(ci, "rotation") and ci.rotation else 0.0
        if ci.corners is not None and not ci.corners.empty:
            corners = _as_plain_df(ci.corners)
    except Exception:
        pass

    # Rotation center (uses pick_fastest internally)
    rot_cx, rot_cy = _get_rotation_center(session, raw_pos)

    # High-res track outline
    track_x, track_y = _build_hires_track(session, rotation_deg, rot_cx, rot_cy)

    # DRS zones and sector markers
    drs_zones = _build_drs_zones(session, rotation_deg, rot_cx, rot_cy)
    sector_markers = _build_sector_markers(session, rotation_deg, rot_cx, rot_cy)

    precomputed = {
        "rotation_deg": rotation_deg,
        "corners": corners,
        "rot_cx": rot_cx,
        "rot_cy": rot_cy,
        "track_x": track_x,
        "track_y": track_y,
        "drs_zones": drs_zones,
        "sector_markers": sector_markers,
    }

    return session_data, precomputed


def _compute_replay_in_process(
    session_data: _SessionData,
    precomputed: dict,
    state_meta: dict,
    interval: float,
) -> bytes:
    """Build the full replay payload inside a subprocess worker.

    Runs in a separate OS process via ProcessPoolExecutor so the heavy
    pure-Python loop never holds the main process's GIL.
    All arguments are plain Python / pandas objects — fully picklable.

    Returns pre-serialised JSON **bytes** so the main process never has to
    JSON-encode the massive payload (50k+ frames) on the event loop, and the
    cross-process pickle transfer is a single memcpy rather than deep-walking
    a nested dict.
    """
    from src.dashboard.replay_engine import (
        build_replay_data,
        get_current_track_status,
        get_standings_at_time,
    )

    meta = build_replay_data(session_data, sample_interval=interval, _precomputed=precomputed)

    time_grid = meta["time_grid"]
    drivers_list = list(meta["driver_map"].values())
    race_start = meta["race_start"]
    pit_events = meta.get("pit_events", {})

    def _is_in_pit(driver: str, session_time: float) -> bool:
        for pe in pit_events.get(driver, []):
            pit_in = pe.get("in_t")
            pit_out = pe.get("out_t")
            if pit_in and pit_out and pit_in <= session_time <= pit_out:
                return True
            if pit_in and not pit_out and pit_in <= session_time <= pit_in + 30:
                return True
        return False

    frames_out: dict[str, Any] = {}
    for i in range(meta["total_frames"]):
        drv = meta["frames"].get(i, [])
        if not drv:
            continue

        t = float(time_grid[i])
        elapsed = t - race_start

        _, status_name = get_current_track_status(t, meta["track_status_lookup"])
        stnd = get_standings_at_time(
            t, drivers_list,
            meta["position_lookup"], meta["lap_lookup"], meta["team_map"],
            compound_lookup=meta["compound_lookup"],
            frame_drivers=drv,
            cumtime_lookup=meta["cumtime_lookup"],
            retired_drivers=meta["retired_drivers"],
            lap_window_lookup=meta.get("lap_window_lookup"),
            default_lap_time=meta.get("default_lap_time"),
        )
        leader_lap = stnd[0]["lap"] if stnd else 1

        frames_out[str(i)] = {
            "drivers": drv,
            "elapsed": round(elapsed, 1),
            "lap": leader_lap,
            "status": status_name,
            "standings": [
                {
                    "p": s["position"] or idx + 1, "d": s["driver"], "l": s["lap"],
                    "compound": s["compound"], "tyreLife": s["tyre_life"],
                    "speed": round(s["speed"]), "gap": s["gap"],
                    "interval": s["interval"],
                    "retired": s.get("retired", False),
                    "inPit": _is_in_pit(s["driver"], t),
                }
                for idx, s in enumerate(stnd[:20])
            ],
        }

    payload = {
        "frames": frames_out,
        "total_frames": meta["total_frames"],
        "total_laps": meta["total_laps"],
        "event_name": state_meta["event_name"],
        "circuit": state_meta["circuit_name"],
        "country": state_meta["country"],
        "year": state_meta["year"],
        "race_start": meta["race_start"],
        "race_end": meta["race_end"],
        "sample_interval": meta["sample_interval"],
        "track_outline": {
            "x": meta["track_x"],
            "y": meta["track_y"],
        },
        "corners": meta["corner_data"],
        "drs_zones": meta.get("drs_zones", []),
        "sector_markers": meta.get("sector_markers", []),
        "weather": meta.get("weather_timeline", []),
        "sectors": meta.get("sector_lookup", {}),
        "lap_windows": meta.get("lap_window_lookup", {}),
        "rc_messages": meta.get("rc_messages", []),
        "x_range": meta["x_range"],
        "y_range": meta["y_range"],
        "drivers": {
            code: {
                "team": meta["team_map"].get(code, ""),
                "color": meta["driver_colors"].get(code, "#888"),
                "headshot": meta.get("headshot_map", {}).get(code, ""),
                "name": meta.get("name_map", {}).get(code, code),
            }
            for code in drivers_list
        },
    }

    return json.dumps(
        payload, ensure_ascii=False, allow_nan=False,
        indent=None, separators=(",", ":"),
    ).encode("utf-8")


def _td(v) -> float | None:
    if pd.isna(v):
        return None
    if isinstance(v, pd.Timedelta):
        return round(v.total_seconds(), 3)
    try:
        return round(float(v), 3)
    except (TypeError, ValueError):
        return None


def _ensure_loaded() -> RaceService:
    svc = RaceService.get_instance()
    if not svc.is_loaded:
        raise HTTPException(400, "No race loaded. POST /api/race/load first.")
    return svc


def _extract_json_object(raw: str) -> dict[str, Any] | None:
    """Extract JSON object from raw LLM output."""
    if not raw:
        return None
    stripped = raw.strip()
    for candidate in (stripped, re.sub(r"^```(?:json)?|```$", "", stripped, flags=re.MULTILINE).strip()):
        try:
            parsed = json.loads(candidate)
            if isinstance(parsed, dict):
                return parsed
        except json.JSONDecodeError:
            pass
    match = re.search(r"\{[\s\S]*\}", stripped)
    if not match:
        return None
    try:
        parsed = json.loads(match.group(0))
    except json.JSONDecodeError:
        return None
    return parsed if isinstance(parsed, dict) else None


def _sanitize_for_json(obj: Any) -> Any:
    """Make nested structures safe for JSON encoding (no NaN/inf; no odd scalar types)."""
    if obj is None:
        return None
    if isinstance(obj, bool):
        return obj
    if isinstance(obj, str):
        return obj
    if isinstance(obj, int) and not isinstance(obj, bool):
        return obj
    if isinstance(obj, float):
        if math.isnan(obj) or math.isinf(obj):
            return None
        return obj
    if isinstance(obj, dict):
        return {str(k): _sanitize_for_json(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_sanitize_for_json(v) for v in obj]
    if isinstance(obj, datetime):
        return obj.isoformat()
    try:
        if pd.isna(obj):
            return None
    except (TypeError, ValueError):
        pass
    if hasattr(obj, "item"):
        try:
            return _sanitize_for_json(obj.item())
        except Exception:
            return None
    return str(obj)


def _fallback_ai_insights(context: dict[str, Any]) -> dict[str, Any]:
    """Fallback deterministic insights when LLM output cannot be parsed."""
    standings = context.get("overview", {}).get("final_standings", [])
    top3 = standings[:3]
    podium_txt = ", ".join(
        f"P{r.get('position')}: {r.get('driver')}"
        for r in top3
        if r.get("position") is not None
    )
    return {
        "executive_summary": f"Race summary generated from deterministic fallback data. Podium: {podium_txt or 'N/A'}.",
        "race_in_5_bullets": [
            "Final classification loaded from race results.",
            "Stint data and compounds available for all drivers with lap records.",
            "Pace aggregates computed from valid lap times.",
            "Telemetry aggregates use speed trap/intermediate speed metrics.",
            "Use refresh to regenerate AI-native narrative insights.",
        ],
        "turning_points": [],
        "key_insights": [],
        "by_section": {
            "overview": [],
            "standings_strategy": [],
            "telemetry": [],
        },
        "strategy_hypotheses": [],
        "anomalies": [],
        "data_gaps": [],
        "generated_at": datetime.now(UTC).isoformat(),
    }


def _extract_markdown_section(markdown: str, header: str) -> str:
    """Extract markdown text under a section header until the next header."""
    marker = f"### [{header}]"
    start = markdown.find(marker)
    if start == -1:
        return ""
    body_start = markdown.find("\n", start)
    if body_start == -1:
        return ""
    remainder = markdown[body_start + 1 :]
    next_header_positions = [pos for pos in (
        remainder.find("\n### ["),
        remainder.find("\n## ["),
    ) if pos >= 0]
    if not next_header_positions:
        return remainder.strip()
    return remainder[: min(next_header_positions)].strip()


def _extract_bullets(section_text: str) -> list[str]:
    out: list[str] = []
    for line in section_text.splitlines():
        stripped = line.strip()
        if not stripped.startswith("- "):
            continue
        value = stripped[2:].strip()
        if not value or value.lower() == "none":
            continue
        out.append(value)
    return out


def _leader_driver_from_lap_markdown(markdown: str) -> str | None:
    """Race leader on the lap = driver code in DRIVER_FEATURES row where Pos is 1."""
    section_match = re.search(
        r"##\s*\[DRIVER_FEATURES\]\s*\n\n(\|[\s\S]*?)(?=\n##\s*\[|\Z)",
        markdown,
    )
    if not section_match:
        return None
    table = section_match.group(1)
    rows = [ln.strip() for ln in table.splitlines() if ln.strip().startswith("|")]
    if len(rows) < 3:
        return None
    for ln in rows[2:]:
        cells = [c.strip() for c in ln.strip().strip("|").split("|")]
        if len(cells) >= 2 and cells[1] == "1":
            code = cells[0]
            if code and code.upper() != "N/A":
                return code
            return None
    return None


def _lightweight_lap_markdown(markdown: str) -> str:
    """Return only [WEATHER] and [EVENTS] sections, dropping the heavy [DRIVER_FEATURES] table and [QUERY_HINTS]."""
    parts: list[str] = []
    weather = _extract_markdown_section_h2(markdown, "WEATHER")
    if weather:
        parts.append(f"## [WEATHER]\n\n{weather}")
    events_block = _extract_markdown_section_h2(markdown, "EVENTS")
    if events_block:
        parts.append(f"## [EVENTS]\n\n{events_block}")
    return "\n\n".join(parts)


def _extract_markdown_section_h2(markdown: str, header: str) -> str:
    """Extract markdown text under a ``## [HEADER]`` until the next ``##`` header."""
    marker = f"## [{header}]"
    start = markdown.find(marker)
    if start == -1:
        return ""
    body_start = markdown.find("\n", start)
    if body_start == -1:
        return ""
    remainder = markdown[body_start + 1:]
    next_h2 = remainder.find("\n## [")
    if next_h2 < 0:
        return remainder.strip()
    return remainder[:next_h2].strip()


# Machine tags from lap markdown (e.g. "[position_change]") -> readable labels for UI / summaries.
_LAP_EVENT_TAG_LABELS: dict[str, str] = {
    "position_change": "Position change",
    "overtake": "Overtake",
    "undercut": "Undercut",
    "overcut": "Overcut",
    "track_status_change": "Track status",
    "race_control": "Race control",
    "drs_state": "DRS",
    "drs_enabled": "DRS enabled",
    "drs_disabled": "DRS disabled",
    "pit_stop": "Pit stop",
    "pit_in": "Pit in",
    "pit_out": "Pit out",
    "safety_car": "Safety Car",
    "vsc": "VSC",
    "red_flag": "Red flag",
    "penalty": "Penalty",
    "incident": "Incident",
    "retirement": "Retirement",
    "dnf": "DNF",
    "fastest_lap": "Fastest lap",
    "personal_best": "Personal best",
    "qualifying_mode": "Qualifying",
    "start": "Race start",
    "lap_complete": "Lap complete",
}

_LAP_NUMBER_PREFIX_RE = re.compile(r"^(Lap\s+\d+:\s*)", re.IGNORECASE)
_LEADING_EVENT_TAG_RE = re.compile(r"^\[([a-z0-9_]+)\]\s*", re.IGNORECASE)


def _humanize_tagged_event_text(text: str) -> str:
    """Turn '[position_change] ANT moved P5 -> P4' into 'Position change: ANT moved P5 -> P4'.

    Preserves an optional leading 'Lap N: ' prefix from aggregated replay lines.
    """
    t = (text or "").strip()
    if not t:
        return t

    lap_prefix = ""
    m0 = _LAP_NUMBER_PREFIX_RE.match(t)
    if m0:
        lap_prefix = m0.group(1)
        t = t[m0.end() :].strip()

    tags: list[str] = []
    while True:
        tm = _LEADING_EVENT_TAG_RE.match(t)
        if not tm:
            break
        tags.append(tm.group(1).lower())
        t = t[tm.end() :].strip()

    if not tags:
        return f"{lap_prefix}{t}" if lap_prefix else t

    primary = tags[0]
    label = _LAP_EVENT_TAG_LABELS.get(primary, primary.replace("_", " ").title())
    if t:
        return f"{lap_prefix}{label}: {t}"
    return f"{lap_prefix}{label}"


def _humanize_lap_summary_key_events(items: list[str]) -> list[str]:
    return [_humanize_tagged_event_text(x) for x in items]


def _build_lap_summary_fallback(
    lap: int,
    source_laps: list[int],
    events: list[str],
    leader: str | None,
    status: str | None,
    high_impact: bool,
) -> dict[str, Any]:
    status_txt = status or "Unknown"
    leader_txt = leader or "N/A"
    top_events = events[:3]
    if not top_events:
        top_events = ["No major deterministic event tagged for this lap; field mostly stable."]
    return {
        "lap": lap,
        "source_laps": source_laps,
        "headline": f"Lap {lap}: {status_txt} running with leader {leader_txt}.",
        "key_events": top_events,
        "strategic_context": (
            "Use this as a race-context checkpoint: combine gaps, tyre ages, and pace trend "
            "to decide whether pressure, defense, or pit timing is strongest now."
        ),
        "deep_dive": (
            "High-impact lap: prioritize this lap in replay review and compare the next lap for "
            "position consolidation and pace delta."
            if high_impact
            else ""
        ),
        "generated_at": datetime.now(UTC).isoformat(),
    }


def _build_minimal_context_payload(svc: RaceService) -> dict[str, Any]:
    """Minimal payload kept for frontend compatibility (not prompt grounding)."""
    state = svc.race_state
    standings = []
    for _, row in state.session.results.sort_values("Position").iterrows():
        code = str(row.get("Abbreviation"))
        standings.append({
            "position": int(row["Position"]) if pd.notna(row.get("Position")) else None,
            "driver": code,
            "name": str(row.get("FullName", code)),
            "team": str(row.get("TeamName", "")),
            "headshot": str(row.get("HeadshotUrl", "")) if pd.notna(row.get("HeadshotUrl")) else "",
        })
    return {
        "race_metadata": {
            "year": state.year,
            "event_name": state.event_name,
            "circuit": state.circuit_name,
            "country": state.country,
            "total_laps": state.total_laps,
            "drivers_count": len(state.drivers),
        },
        "overview": {
            "final_standings": standings,
        },
    }


def _default_race_markdown_driver_code(state: Any) -> str | None:
    """Pick a driver so markdown can load without full-grid mode (e.g. Driver Insights)."""
    try:
        res = state.session.results
        if res is not None and hasattr(res, "empty") and not res.empty:
            sorted_res = res.sort_values("Position")
            raw = sorted_res.iloc[0].get("Abbreviation", "")
            code = str(raw).strip().upper()
            if code and code != "NAN":
                return code
    except Exception:
        pass
    drivers = getattr(state, "drivers", None) or {}
    for key in sorted(drivers.keys(), key=lambda x: str(x).upper()):
        code = str(key).strip().upper()
        if code:
            return code
    return None


async def _generate_ai_insights(svc: RaceService, force_refresh: bool = False) -> dict[str, Any]:
    state = svc.race_state
    _require_llm_runtime()
    cache_key = (int(state.year), str(state.event_name), str(state.circuit_name))
    if not force_refresh and cache_key in _AI_INSIGHTS_CACHE:
        return _AI_INSIGHTS_CACHE[cache_key]

    try:
        context = await asyncio.to_thread(_build_minimal_context_payload, svc)
        md_driver = _default_race_markdown_driver_code(state)
        markdown_context = (
            await asyncio.to_thread(load_race_markdown_context, state, driver_code=md_driver)
            if md_driver
            else {"loaded": False, "reason": "driver_code_required", "path": str(_resolve_race_export_dir(state) or "")}
        )
        if markdown_context.get("loaded"):
            user_prompt = (
                "Generate race insights from the markdown corpus below.\n"
                "Treat markdown as the primary factual source.\n"
                "Return strict JSON only.\n"
                "In all narrative and evidence strings, full lap times must be M:SS.mmm (e.g. 1:38.294), "
                "never bare decimal seconds like 98.294s for a lap; convert from seconds in source data.\n\n"
                f"source={markdown_context.get('path')}\n"
                f"sources={json.dumps(markdown_context.get('sources', []), ensure_ascii=True)}\n"
                f"truncated={markdown_context.get('truncated')}\n\n"
                f"{markdown_context.get('content')}"
            )
        else:
            user_prompt = (
                "Markdown race context is unavailable.\n"
                f"reason={markdown_context.get('reason')}\n"
                "Return strict JSON only using only available information."
            )
        messages = [
            {"role": "system", "content": get_ai_insights_system_prompt()},
            {"role": "user", "content": user_prompt},
        ]

        try:
            raw = await get_llm(profile="ai_insights").invoke_async(messages)
        except Exception as exc:
            _reraise_if_llm_auth(exc)
            logger.warning("Driver Insights generation failed, using fallback: {}", exc)
            insights = _fallback_ai_insights(context)
        else:
            parsed = _extract_json_object(raw)
            insights = parsed if parsed is not None else _fallback_ai_insights(context)

        insights = _sanitize_for_json(insights)
        if not isinstance(insights, dict):
            insights = _fallback_ai_insights(context)

        payload = {
            "race_key": {
                "year": state.year,
                "event_name": state.event_name,
                "circuit": state.circuit_name,
            },
            "context_payload": _sanitize_for_json(context),
            "insights": insights,
        }
        try:
            json.dumps(payload, allow_nan=False)
        except (TypeError, ValueError) as enc_exc:
            logger.warning("Driver Insights payload not JSON-clean, using fallback: {}", enc_exc)
            payload = {
                "race_key": payload["race_key"],
                "context_payload": context,
                "insights": _fallback_ai_insights(context),
                "pipeline_error": f"Serialization guard: {enc_exc}",
            }
        if not payload.get("pipeline_error"):
            _AI_INSIGHTS_CACHE[cache_key] = payload
        return payload
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("Driver Insights pipeline failed")
        try:
            context = _build_minimal_context_payload(svc)
        except Exception:
            context = {
                "race_metadata": {
                    "year": state.year,
                    "event_name": state.event_name,
                    "circuit": state.circuit_name,
                    "total_laps": state.total_laps,
                    "drivers_count": len(state.drivers),
                },
                "overview": {"final_standings": []},
            }
        insights = _fallback_ai_insights(context)
        return {
            "race_key": {
                "year": state.year,
                "event_name": state.event_name,
                "circuit": state.circuit_name,
            },
            "context_payload": context,
            "insights": insights,
            "pipeline_error": f"{type(exc).__name__}: {exc}",
        }


class PostRaceQuestionRequest(BaseModel):
    question: str = Field(..., min_length=3, max_length=2000)
    driver_code: str | None = Field(default=None, min_length=2, max_length=4)
    context_scope: str = Field(default="one_driver")
    conversation_history: list[dict[str, str]] = Field(default_factory=list)
    include_debug_context: bool = True


class PostRaceQuestionResponse(BaseModel):
    answer: str
    confidence: str | None = None
    generated_at: str
    prompt_observability: dict[str, Any] | None = None
    debug_context: dict[str, Any] | None = None


class PostRaceDebugResponse(BaseModel):
    question: str
    driver_code: str | None = None
    race_markdown_context: dict[str, Any]
    prompt_preview: dict[str, str]


class TelemetryInsightsRequest(BaseModel):
    drivers: list[str] = Field(..., min_length=1, max_length=4)
    lap: int = Field(..., ge=1)


class TelemetryInsightsResponse(BaseModel):
    lap: int
    drivers: list[str]
    headline: str
    comparison_ideas: list[str]
    driver_patterns: dict[str, str]
    what_to_watch: list[str]
    generated_at: str


# ------------------------------------------------------------------
# Overview
# ------------------------------------------------------------------

# Standard Grand Prix points for positions 1–10 (FIA; excludes sprint scale and FL bonus).
_RACE_POINTS_TOP10: dict[int, float] = {
    1: 25.0,
    2: 18.0,
    3: 15.0,
    4: 12.0,
    5: 10.0,
    6: 8.0,
    7: 6.0,
    8: 4.0,
    9: 2.0,
    10: 1.0,
}


def _result_status_text(val: object) -> str:
    """Human-readable status for API/JSON; never 'nan' from pandas missing values."""
    if val is None or pd.isna(val):
        return ""
    s = str(val).strip()
    if not s:
        return ""
    low = s.lower()
    if low in ("nan", "none", "<na>", "nat", "null"):
        return ""
    return s


def _classified_race_finish(status_val: object) -> bool:
    """Whether this row counts as a classified finisher for championship-style points."""
    st = _result_status_text(status_val)
    # Fresh timing data often leaves Status blank even when Position is final — treat as classified
    # for top-10 points inference only (caller still gates on position 1–10).
    if not st:
        return True
    sl = " ".join(st.lower().split())
    if sl == "finished":
        return True
    if sl.startswith("+") and "lap" in sl:
        return True
    return False


def _session_row_points(r: pd.Series, session_name: str) -> float:
    """Championship points from FastF1; infer GP top-10 when upstream sends 0 or NaN before final points."""
    raw = r.get("Points")
    sn = (session_name or "").strip().lower()
    # Non–Grand-Prix sessions: never infer championship table points here.
    # FastF1 uses "Race"; tolerate empty / short identifiers from callers.
    if sn and sn not in ("race", "r"):
        return float(raw) if raw is not None and pd.notna(raw) else 0.0

    pos = r.get("Position")
    status_val = r.get("Status")
    classified = _classified_race_finish(status_val)
    p_int = int(pos) if pos is not None and not pd.isna(pos) else None

    if raw is not None and pd.notna(raw):
        fp = float(raw)
        if fp > 0:
            return fp
        # Provisional timing often ships Points=0 for every driver until the championship column is filled.
        if fp == 0.0 and p_int is not None and 1 <= p_int <= 10 and classified:
            return float(_RACE_POINTS_TOP10.get(p_int, 0.0))
        return 0.0

    if p_int is not None and 1 <= p_int <= 10 and classified:
        return float(_RACE_POINTS_TOP10.get(p_int, 0.0))
    return 0.0


def _overview_issue_status(status: str) -> bool:
    """Matches frontend OverviewTab retirements filter (inverse = 'normal' finish)."""
    st = _result_status_text(status)
    if not st:
        return False
    sl = " ".join(st.lower().split())
    if sl == "finished":
        return False
    if sl.startswith("+") and "lap" in sl:
        return False
    return True


@router.get("/overview")
async def overview():
    """Race results plus summary metadata (venue, pole, fastest lap, grid gains, issue count)."""
    svc = _ensure_loaded()
    state = svc.race_state
    s = state.session
    session_name = str(getattr(s, "name", "") or "")
    results = s.results
    laps = s.laps

    rows = []
    for _, r in results.iterrows():
        code = str(r["Abbreviation"])
        rows.append({
            "position": int(r["Position"]) if pd.notna(r.get("Position")) else None,
            "driver": code,
            "name": str(r.get("FullName", code)),
            "team": str(r.get("TeamName", "")),
            "color": team_color(str(r.get("TeamName", ""))),
            "grid": int(r["GridPosition"]) if pd.notna(r.get("GridPosition")) else None,
            "status": _result_status_text(r.get("Status")),
            "points": _session_row_points(r, session_name),
            "headshot": str(r.get("HeadshotUrl", "")) if pd.notna(r.get("HeadshotUrl")) else "",
        })

    fastest = None
    if not laps.empty and "LapTime" in laps.columns:
        valid = laps.dropna(subset=["LapTime"])
        if not valid.empty:
            fl = valid.loc[valid["LapTime"].idxmin()]
            fastest = {
                "driver": str(fl["Driver"]),
                "lap": int(fl["LapNumber"]),
                "time": _td(fl["LapTime"]),
            }

    issue_count = sum(1 for r in rows if _overview_issue_status(r["status"]))

    pole_row = next((r for r in rows if r.get("grid") == 1), None)
    pole = None
    if pole_row:
        pole = {
            "driver": pole_row["driver"],
            "name": pole_row["name"],
            "team": pole_row["team"],
            "color": pole_row["color"],
        }

    def _ok_for_grid_gain(r: dict) -> bool:
        if r.get("grid") is None or r.get("position") is None:
            return False
        st = r["status"]
        if st == "Finished":
            return True
        if st.startswith("+") and "Lap" in st:
            return True
        return False

    biggest_mover = None
    best_gain = 0
    worst_dropper = None
    worst_loss = 0
    for r in rows:
        if not _ok_for_grid_gain(r):
            continue
        gain = int(r["grid"]) - int(r["position"])
        if gain > best_gain:
            best_gain = gain
            biggest_mover = {
                "driver": r["driver"],
                "name": r["name"],
                "team": r["team"],
                "color": r["color"],
                "grid": r["grid"],
                "position": r["position"],
                "places": gain,
            }
        loss = int(r["position"]) - int(r["grid"])
        if loss > worst_loss:
            worst_loss = loss
            worst_dropper = {
                "driver": r["driver"],
                "name": r["name"],
                "team": r["team"],
                "color": r["color"],
                "grid": r["grid"],
                "position": r["position"],
                "places": loss,
            }

    winner_summary = None
    gap_to_p2_seconds = None
    if not results.empty and "Position" in results.columns:
        rs = results.sort_values("Position")
        top = rs.iloc[0]
        wcode = str(top["Abbreviation"])
        winner_summary = {
            "driver": wcode,
            "name": str(top.get("FullName", wcode)),
            "team": str(top.get("TeamName", "")),
            "color": team_color(str(top.get("TeamName", ""))),
            "race_time_seconds": _td(top["Time"]) if "Time" in top.index else None,
            "points": _session_row_points(top, session_name),
        }
        if len(rs) > 1 and "Time" in rs.columns:
            gap_to_p2_seconds = _td(rs.iloc[1]["Time"])

    def _classified_row(r: dict) -> bool:
        st = (r.get("status") or "").strip()
        return st == "Finished" or (st.startswith("+") and "Lap" in st)

    classified_count = sum(1 for r in rows if _classified_row(r))
    starters = sum(1 for r in rows if r.get("grid") is not None)

    track = {"safety_car": 0, "vsc": 0, "red_flag": 0}
    ts = getattr(s, "track_status", None)
    if ts is not None and not ts.empty and "Status" in ts.columns:
        for _, trow in ts.iterrows():
            code = str(trow["Status"])
            if code == "4":
                track["safety_car"] += 1
            elif code == "6":
                track["vsc"] += 1
            elif code == "5":
                track["red_flag"] += 1

    return {
        "results": rows,
        "fastest_lap": fastest,
        "total_laps": state.total_laps,
        "race": {
            "event_name": state.event_name,
            "circuit": state.circuit_name,
            "country": state.country,
            "year": state.year,
        },
        "summary": {
            "pole": pole,
            "biggest_mover": biggest_mover,
            "worst_grid_loss": worst_dropper if worst_loss > 0 else None,
            "issue_count": issue_count,
            "winner": winner_summary,
            "gap_to_p2_seconds": gap_to_p2_seconds,
            "classified_count": classified_count,
            "starters": starters,
            "track": track,
        },
    }


@router.get("/qualifying")
async def qualifying():
    """Grand Prix qualifying (session Q): segment times, knockout summary, pole lap, weather."""
    from src.dashboard.qualifying_export import build_qualifying_payload

    svc = _ensure_loaded()
    state = svc.race_state
    key = (int(state.year), int(state.round_number))
    if key in _QUALIFYING_CACHE:
        return _QUALIFYING_CACHE[key]

    try:
        payload = await asyncio.to_thread(
            build_qualifying_payload,
            int(state.year),
            int(state.round_number),
        )
    except Exception as e:
        logger.exception("Failed to load qualifying session")
        raise HTTPException(status_code=500, detail=f"Could not load qualifying: {e}") from e

    grid_by_code: dict[str, int] = {}
    rs = state.session.results
    if rs is not None and not rs.empty and "Abbreviation" in rs.columns:
        for _, row in rs.iterrows():
            code = str(row["Abbreviation"])
            g = row.get("GridPosition")
            if g is not None and pd.notna(g):
                grid_by_code[code] = int(g)

    for row in payload.get("rows", []):
        if isinstance(row, dict):
            code = str(row.get("driver", ""))
            row["race_grid_position"] = grid_by_code.get(code)

    _QUALIFYING_CACHE[key] = payload
    return payload


# ------------------------------------------------------------------
# Strategy
# ------------------------------------------------------------------

@router.get("/strategy")
async def strategy():
    """Tyre stints for every driver."""
    svc = _ensure_loaded()
    laps = svc.race_state.laps
    # Stable keys aligned with ``race_state.drivers`` / position history (str codes).
    stints: dict[str, list] = {str(code): [] for code in svc.race_state.drivers}

    if laps.empty:
        drivers_info = {}
        for code, info in svc.race_state.drivers.items():
            drivers_info[code] = {"team": info["team"], "color": team_color(info["team"])}
        return {"stints": stints, "drivers": drivers_info, "total_laps": svc.race_state.total_laps}

    driver_col = laps["Driver"].astype(str)
    for driver in laps["Driver"].unique():
        d = str(driver)
        dl = laps[driver_col == d].sort_values("LapNumber")
        driver_stints: list = []
        current = None
        for _, row in dl.iterrows():
            compound = str(row.get("Compound", "UNKNOWN"))
            stint_num = int(row["Stint"]) if pd.notna(row.get("Stint")) else 0
            lap_n = int(row["LapNumber"])
            if current is None or current["stint"] != stint_num:
                if current is not None:
                    driver_stints.append(current)
                current = {
                    "stint": stint_num,
                    "compound": compound,
                    "start_lap": lap_n,
                    "end_lap": lap_n,
                    "laps": 1,
                }
            else:
                current["end_lap"] = lap_n
                current["laps"] += 1
        if current:
            driver_stints.append(current)
        stints[d] = driver_stints

    drivers_info = {}
    for code, info in svc.race_state.drivers.items():
        drivers_info[code] = {"team": info["team"], "color": team_color(info["team"])}

    return {"stints": stints, "drivers": drivers_info, "total_laps": svc.race_state.total_laps}


# ------------------------------------------------------------------
# Pace
# ------------------------------------------------------------------

@router.get("/pace")
async def pace(
    driver: str | None = Query(None),
    filter_type: str = Query("all"),
):
    """Lap times for pace analysis. Optional driver filter and lap filter."""
    svc = _ensure_loaded()
    laps = svc.race_state.laps.copy()

    if filter_type == "quicklaps":
        laps = svc.race_state.session.laps.pick_quicklaps()
    elif filter_type == "accurate":
        laps = svc.race_state.session.laps.pick_accurate()
    elif filter_type == "wo_box":
        laps = svc.race_state.session.laps.pick_wo_box()

    if driver:
        laps = laps[laps["Driver"] == driver]

    rows = []
    for _, row in laps.iterrows():
        lt = _td(row.get("LapTime"))
        if lt is None or lt <= 0:
            continue
        rows.append({
            "driver": str(row["Driver"]),
            "lap": int(row["LapNumber"]),
            "time": lt,
            "compound": str(row.get("Compound", "UNKNOWN")),
            "tyre_life": int(row["TyreLife"]) if pd.notna(row.get("TyreLife")) else 0,
            "team": svc.race_state.drivers.get(str(row["Driver"]), {}).get("team", ""),
        })

    return {"laps": rows}


# ------------------------------------------------------------------
# Telemetry
# ------------------------------------------------------------------

@router.get("/telemetry")
async def telemetry(
    driver: str = Query(...),
    lap: int = Query(...),
):
    """Merged car + position telemetry for a single lap."""
    svc = _ensure_loaded()
    session = svc.race_state.session

    driver_laps = session.laps.pick_drivers(driver)
    lap_data = driver_laps[driver_laps["LapNumber"] == lap]
    if lap_data.empty:
        raise HTTPException(404, f"No data for {driver} lap {lap}")

    try:
        tel = lap_data.iloc[0].get_telemetry()
    except Exception as e:
        raise HTTPException(500, f"Telemetry error: {e}") from e

    cols = ["Distance", "Speed", "Throttle", "Brake", "nGear", "DRS"]
    available = [c for c in cols if c in tel.columns]
    result = []
    step = max(1, len(tel) // 500)
    for i in range(0, len(tel), step):
        row = tel.iloc[i]
        entry = {}
        for c in available:
            v = row[c]
            entry[c.lower()] = float(v) if pd.notna(v) else None
        result.append(entry)

    return {"telemetry": result, "driver": driver, "lap": lap}


@router.get("/telemetry-compare")
async def telemetry_compare(
    drivers: str = Query(..., description="Comma-separated driver codes"),
    lap: int = Query(...),
):
    """Telemetry for multiple drivers on the same lap, resampled to common distance grid."""
    svc = _ensure_loaded()
    session = svc.race_state.session
    driver_list = [d.strip() for d in drivers.split(",") if d.strip()]

    if len(driver_list) > 4:
        raise HTTPException(400, "Maximum 4 drivers for comparison")

    all_traces = {}
    for drv in driver_list:
        dlaps = session.laps.pick_drivers(drv)
        lap_row = dlaps[dlaps["LapNumber"] == lap]
        if lap_row.empty:
            continue
        try:
            tel = lap_row.iloc[0].get_telemetry()
        except Exception:
            continue

        cols = ["Distance", "Speed", "Throttle", "Brake", "nGear", "DRS"]
        available = [c for c in cols if c in tel.columns]
        step = max(1, len(tel) // 500)
        points = []
        for i in range(0, len(tel), step):
            row = tel.iloc[i]
            entry = {}
            for c in available:
                v = row[c]
                entry[c.lower()] = float(v) if pd.notna(v) else None
            points.append(entry)
        from src.dashboard.colors import team_color as _tc
        team = svc.race_state.drivers.get(drv, {}).get("team", "")
        all_traces[drv] = {
            "points": points,
            "color": _tc(team),
            "team": team,
        }

    return {"traces": all_traces, "lap": lap}


def _compute_driver_telemetry_metrics(
    session: Any,
    driver: str,
    lap: int,
) -> dict[str, Any] | None:
    """Compute compact telemetry aggregates used for comparison prompting."""
    dlaps = session.laps.pick_drivers(driver)
    lap_row = dlaps[dlaps["LapNumber"] == lap]
    if lap_row.empty:
        return None
    try:
        tel = lap_row.iloc[0].get_telemetry()
    except Exception:
        return None
    if tel is None or getattr(tel, "empty", True):
        return None

    metrics: dict[str, Any] = {
        "samples": int(len(tel)),
    }

    if "Distance" in tel.columns and not tel["Distance"].dropna().empty:
        metrics["distance_m"] = round(float(tel["Distance"].dropna().max()), 1)

    if "Speed" in tel.columns:
        speed = tel["Speed"].dropna()
        if not speed.empty:
            metrics["speed_avg_kmh"] = round(float(speed.mean()), 1)
            metrics["speed_max_kmh"] = round(float(speed.max()), 1)
            metrics["speed_min_kmh"] = round(float(speed.min()), 1)

    if "Throttle" in tel.columns:
        thr = tel["Throttle"].dropna()
        if not thr.empty:
            metrics["throttle_avg_pct"] = round(float(thr.mean()), 1)
            metrics["full_throttle_pct"] = round(float((thr >= 95).mean() * 100), 1)

    if "Brake" in tel.columns:
        brk = tel["Brake"].dropna()
        if not brk.empty:
            brake_active = (brk > 1) if float(brk.max()) > 1.0 else (brk > 0.01)
            metrics["brake_usage_pct"] = round(float(brake_active.mean() * 100), 1)
            metrics["brake_max"] = round(float(brk.max()), 3)

    if "nGear" in tel.columns:
        gear = tel["nGear"].dropna()
        if not gear.empty:
            changes = int((gear.diff().fillna(0) != 0).sum())
            metrics["gear_changes"] = changes
            metrics["gear_max"] = int(gear.max())

    return metrics


_TELEMETRY_INSIGHTS_SAMPLE_COLUMNS = (
    "lap_fraction",
    "speed_kmh",
    "throttle_pct",
    "brake_pct",
    "gear",
)


def _downsampled_telemetry_sample_rows(
    session: Any,
    driver: str,
    lap: int,
    *,
    max_points: int = 40,
) -> list[list[float | int]] | None:
    """Evenly spaced samples along one lap for LLM comparison (no raw mega-arrays)."""
    dlaps = session.laps.pick_drivers(driver)
    lap_row = dlaps[dlaps["LapNumber"] == lap]
    if lap_row.empty:
        return None
    try:
        tel = lap_row.iloc[0].get_telemetry()
    except Exception:
        return None
    if tel is None or getattr(tel, "empty", True):
        return None

    n = len(tel)
    if n == 0:
        return None

    dist_series = tel["Distance"] if "Distance" in tel.columns else None
    if dist_series is not None and not dist_series.dropna().empty:
        d_min = float(dist_series.min())
        d_max = float(dist_series.max())
        span = max(d_max - d_min, 1e-6)
        use_distance = True
    else:
        d_min, d_max = 0.0, float(max(n - 1, 1))
        span = max(d_max - d_min, 1e-6)
        use_distance = False

    step = max(1, n // max_points)
    rows: list[list[float | int]] = []
    for i in range(0, n, step):
        if len(rows) >= max_points:
            break
        row = tel.iloc[i]
        if use_distance and pd.notna(row.get("Distance")):
            frac = (float(row["Distance"]) - d_min) / span
        else:
            frac = float(i) / span if span else 0.0
        frac = round(min(max(frac, 0.0), 1.0), 3)

        spd = row.get("Speed")
        speed_kmh = round(float(spd), 1) if pd.notna(spd) else 0.0

        thr = row.get("Throttle")
        if pd.notna(thr):
            tval = float(thr)
            throttle_pct = round(tval * 100.0, 1) if tval <= 1.0 else round(tval, 1)
        else:
            throttle_pct = 0.0

        brk = row.get("Brake")
        if pd.notna(brk):
            bval = float(brk)
            brake_pct = round(bval * 100.0, 1) if bval <= 1.0 else round(min(bval, 100.0), 1)
        else:
            brake_pct = 0.0

        gear = row.get("nGear")
        g_int = int(gear) if pd.notna(gear) else 0

        rows.append([frac, speed_kmh, throttle_pct, brake_pct, g_int])

    return rows or None


def _single_driver_pattern_from_metrics(drv: str, vals: dict[str, Any]) -> str:
    """One-line pattern text from lap aggregates (matches LLM segment style with driver prefix)."""
    return (
        f"{drv}: avg speed {vals.get('speed_avg_kmh', 'n/a')} km/h, "
        f"full throttle {vals.get('full_throttle_pct', 'n/a')}%, "
        f"brake usage {vals.get('brake_usage_pct', 'n/a')}%."
    )


def _compute_telemetry_deltas(metrics: dict[str, dict[str, Any]]) -> dict[str, Any]:
    """Pre-compute the most meaningful cross-driver deltas so the LLM has a ready cheat sheet.

    Returns a dict with per-metric rankings and the top delta between the fastest and slowest
    driver on each dimension. This helps weaker models produce specific, number-grounded output
    without needing to scan and compare raw sample arrays themselves.
    """
    drivers = list(metrics.keys())
    if len(drivers) < 2:
        return {"note": "single driver — no cross-driver deltas available", "per_metric": {}}

    def _ranked(key: str, higher_is: str = "better") -> list[dict[str, Any]]:
        pairs = [(d, metrics[d][key]) for d in drivers if isinstance(metrics[d].get(key), (int, float))]
        if not pairs:
            return []
        pairs.sort(key=lambda x: x[1], reverse=(higher_is == "better"))
        best_val = pairs[0][1]
        worst_val = pairs[-1][1]
        delta = round(best_val - worst_val, 2)
        return [
            {"driver": d, "value": round(v, 2), "rank": i + 1}
            for i, (d, v) in enumerate(pairs)
        ] + [{"delta_best_to_worst": delta}]

    metrics_spec: list[tuple[str, str, str]] = [
        ("speed_max_kmh",      "higher_is_better",  "Top speed (km/h)"),
        ("speed_avg_kmh",      "higher_is_better",  "Average speed (km/h)"),
        ("full_throttle_pct",  "higher_is_better",  "Full-throttle lap % (≥95% pedal)"),
        ("brake_usage_pct",    "lower_is_better",   "Brake usage lap %"),
        ("gear_changes",       "neutral",           "Gear changes per lap"),
    ]

    per_metric: dict[str, Any] = {}
    for key, direction, label in metrics_spec:
        ranked = _ranked(key, "better" if "higher" in direction else "lower")
        if ranked:
            per_metric[label] = ranked

    standouts: list[str] = []
    for label, rows in per_metric.items():
        delta_entry = next((r for r in rows if "delta_best_to_worst" in r), None)
        if not delta_entry:
            continue
        delta = delta_entry["delta_best_to_worst"]
        ranked_drivers = [r for r in rows if "driver" in r]
        if len(ranked_drivers) >= 2 and abs(delta) > 0:
            best = ranked_drivers[0]
            worst = ranked_drivers[-1]
            standouts.append(
                f"{label}: {best['driver']} leads at {best['value']} vs "
                f"{worst['driver']} at {worst['value']} (delta {abs(delta):+.2f})"
            )

    return {
        "standout_gaps": standouts,
        "per_metric": per_metric,
    }


def _fallback_telemetry_insights(
    lap: int,
    drivers: list[str],
    metrics: dict[str, dict[str, Any]],
) -> TelemetryInsightsResponse:
    speed_pairs = []
    for drv, vals in metrics.items():
        max_speed = vals.get("speed_max_kmh")
        if isinstance(max_speed, int | float):
            speed_pairs.append((drv, float(max_speed)))
    speed_pairs.sort(key=lambda item: item[1], reverse=True)
    speed_leader = speed_pairs[0][0] if speed_pairs else drivers[0]

    throttle_pairs = []
    for drv, vals in metrics.items():
        full_thr = vals.get("full_throttle_pct")
        if isinstance(full_thr, int | float):
            throttle_pairs.append((drv, float(full_thr)))
    throttle_pairs.sort(key=lambda item: item[1], reverse=True)
    throttle_leader = throttle_pairs[0][0] if throttle_pairs else drivers[0]

    patterns = {drv: _single_driver_pattern_from_metrics(drv, vals) for drv, vals in metrics.items()}
    ideas = [
        f"Top-speed comparison: {speed_leader} appears strongest on straights; check if that aligns with lower brake usage before heavy stops.",
        f"Traction profile: {throttle_leader} reaches full throttle most often; compare throttle ramps after slow corners against rivals.",
        "Gear strategy check: compare gear-change counts to spot who upshifts earlier versus holding lower gears for rotation.",
    ]
    watch = [
        "Overlay speed deltas at corner entry to see who brakes latest.",
        "Compare throttle pickup after apex to identify traction confidence.",
        "Check if higher top speed comes from setup or corner-exit quality.",
    ]
    return TelemetryInsightsResponse(
        lap=lap,
        drivers=drivers,
        headline=f"Lap {lap} telemetry comparison generated from deterministic aggregates.",
        comparison_ideas=ideas,
        driver_patterns=patterns,
        what_to_watch=watch,
        generated_at=datetime.now(UTC).isoformat(),
    )


def _pretty_pattern_field(label: str) -> str:
    return label.replace("_", " ").strip().capitalize()


def _normalize_driver_pattern_text(value: Any) -> str:
    """Convert raw LLM pattern payloads into user-friendly plain text."""
    if isinstance(value, str):
        s = value.strip()
        return s if s else "No clear telemetry pattern extracted."
    if isinstance(value, dict):
        parts: list[str] = []
        for key, val in value.items():
            rendered_val = (
                ", ".join(str(item) for item in val)
                if isinstance(val, list)
                else str(val)
            )
            rendered_val = rendered_val.strip()
            if not rendered_val:
                continue
            parts.append(f"{_pretty_pattern_field(str(key))}: {rendered_val}")
        return " | ".join(parts) if parts else "No clear telemetry pattern extracted."
    if isinstance(value, list):
        cleaned = [str(item).strip() for item in value if str(item).strip()]
        return " | ".join(cleaned) if cleaned else "No clear telemetry pattern extracted."
    if value is None:
        return "No clear telemetry pattern extracted."
    rendered = str(value).strip()
    return rendered or "No clear telemetry pattern extracted."


def _merge_telemetry_driver_patterns(
    drivers_ordered: list[str],
    patterns_raw: Any,
    metrics_by_driver: dict[str, dict[str, Any]],
) -> dict[str, str]:
    """Ensure every selected driver has non-empty pattern text; normalize LLM keys to upper codes."""
    llm_by_code: dict[str, str] = {}
    if isinstance(patterns_raw, dict):
        for k, v in patterns_raw.items():
            code = str(k).strip().upper()
            if not code:
                continue
            llm_by_code[code] = _normalize_driver_pattern_text(v)

    out: dict[str, str] = {}
    for drv in drivers_ordered:
        text = llm_by_code.get(drv, "").strip()
        if not text or text == "No clear telemetry pattern extracted.":
            if drv in metrics_by_driver:
                text = _single_driver_pattern_from_metrics(drv, metrics_by_driver[drv])
        if not text.strip():
            text = "No clear telemetry pattern extracted."
        out[drv] = text
    return out


@router.post("/telemetry-insights", response_model=TelemetryInsightsResponse)
async def telemetry_insights(request: TelemetryInsightsRequest):
    """Generate driver-filtered telemetry comparison ideas for a selected lap."""
    svc = _ensure_loaded()
    session = svc.race_state.session

    selected_drivers = [
        d.strip().upper()
        for d in request.drivers
        if isinstance(d, str) and d.strip()
    ]
    deduped_drivers = list(dict.fromkeys(selected_drivers))
    if not deduped_drivers:
        raise HTTPException(status_code=400, detail="At least one driver is required.")
    if len(deduped_drivers) > 4:
        raise HTTPException(status_code=400, detail="Maximum 4 drivers for telemetry insights.")

    _require_llm_runtime()

    metrics_by_driver: dict[str, dict[str, Any]] = {}
    missing_drivers: list[str] = []
    for drv in deduped_drivers:
        metrics = _compute_driver_telemetry_metrics(session, drv, request.lap)
        if not metrics:
            missing_drivers.append(drv)
            continue
        metrics_by_driver[drv] = metrics

    if not metrics_by_driver:
        raise HTTPException(
            status_code=404,
            detail=f"No telemetry found for requested lap {request.lap} and drivers {', '.join(deduped_drivers)}.",
        )

    user_task = f"Compare telemetry for {' vs '.join(deduped_drivers)} on lap {request.lap}"

    per_driver: dict[str, Any] = {}
    for drv in deduped_drivers:
        if drv not in metrics_by_driver:
            continue
        rows = _downsampled_telemetry_sample_rows(session, drv, request.lap, max_points=40)
        entry: dict[str, Any] = {"aggregates": metrics_by_driver[drv]}
        if rows:
            entry["samples"] = rows
        per_driver[drv] = entry

    comparison_payload = {
        "lap": request.lap,
        "sample_columns": list(_TELEMETRY_INSIGHTS_SAMPLE_COLUMNS),
        "per_driver": per_driver,
    }

    deltas = _compute_telemetry_deltas(metrics_by_driver)

    user_prompt = get_telemetry_insights_user_prompt_template().format(
        target_lap=request.lap,
        drivers_json=json.dumps(deduped_drivers, ensure_ascii=True),
        missing_drivers_json=json.dumps(missing_drivers, ensure_ascii=True),
        deltas_json=json.dumps(deltas, ensure_ascii=True),
        telemetry_json=json.dumps(comparison_payload, ensure_ascii=True),
        user_task=user_task,
    )

    messages = [
        {"role": "system", "content": get_telemetry_insights_system_prompt()},
        {"role": "user", "content": user_prompt},
    ]

    try:
        raw = await get_llm(profile="ai_insights").invoke_async(messages)
        parsed = _extract_json_object(raw)
        if not parsed:
            return _fallback_telemetry_insights(request.lap, deduped_drivers, metrics_by_driver)
        ideas = parsed.get("comparison_ideas")
        watch = parsed.get("what_to_watch")
        patterns = parsed.get("driver_patterns")
        return TelemetryInsightsResponse(
            lap=request.lap,
            drivers=deduped_drivers,
            headline=str(parsed.get("headline") or f"Lap {request.lap} telemetry comparison"),
            comparison_ideas=[str(x) for x in ideas[:5]] if isinstance(ideas, list) else [],
            driver_patterns=_merge_telemetry_driver_patterns(
                deduped_drivers, patterns, metrics_by_driver
            ),
            what_to_watch=[str(x) for x in watch[:3]] if isinstance(watch, list) else [],
            generated_at=datetime.now(UTC).isoformat(),
        )
    except Exception as exc:
        _reraise_if_llm_auth(exc)
        logger.warning("Telemetry insights generation failed, using fallback: {}", exc)
        return _fallback_telemetry_insights(request.lap, deduped_drivers, metrics_by_driver)


# ------------------------------------------------------------------
# Track map (static GPS outline)
# ------------------------------------------------------------------

@router.get("/track-map")
async def track_map(driver: str = Query("", description="Optional driver for GPS")):
    """Circuit outline from GPS + corner positions."""
    svc = _ensure_loaded()
    session = svc.race_state.session

    try:
        ci = session.get_circuit_info()
        rotation = float(ci.rotation) if hasattr(ci, "rotation") and ci.rotation else 0.0
        corners_data = None
        if ci.corners is not None and not ci.corners.empty:
            corners_data = {
                "x": ci.corners["X"].tolist(),
                "y": ci.corners["Y"].tolist(),
                "numbers": [int(n) for n in ci.corners["Number"]],
            }
    except Exception:
        rotation = 0.0
        corners_data = None

    target = driver if driver else str(session.results.iloc[0]["Abbreviation"])
    dl = session.laps.pick_drivers(target)
    if dl.empty:
        return {"outline": None, "corners": corners_data, "rotation": rotation}

    try:
        fastest = dl.pick_fastest()
        tel = fastest.get_telemetry()
        outline = {"x": tel["X"].tolist(), "y": tel["Y"].tolist()}
    except Exception:
        outline = None

    return {"outline": outline, "corners": corners_data, "rotation": rotation}


# ------------------------------------------------------------------
# Replay data (pre-computed animation frames)
# ------------------------------------------------------------------


async def _get_or_build_replay(state: Any, interval: float, cache_key: tuple) -> bytes:
    """Return pre-serialised replay JSON bytes, computing exactly once.

    Uses a ProcessPoolExecutor (separate OS process) so the heavy pure-Python loop
    never holds the main process GIL.  All other HTTP requests stay responsive while
    the computation runs.  The _REPLAY_IN_FLIGHT dedup guard ensures only one
    subprocess job is spawned per cache key regardless of how many concurrent
    callers arrive.
    """
    if cache_key in _REPLAY_CACHE:
        return _REPLAY_CACHE[cache_key]

    if cache_key in _REPLAY_IN_FLIGHT:
        return await _REPLAY_IN_FLIGHT[cache_key]

    # Register a placeholder Future BEFORE any `await` so any concurrent request
    # that arrives while we are building the snapshot finds this entry and waits on
    # it instead of starting a duplicate computation.
    loop = asyncio.get_running_loop()
    placeholder: "asyncio.Future[bytes]" = loop.create_future()
    _REPLAY_IN_FLIGHT[cache_key] = placeholder

    try:
        # Use the pre-built snapshot if it was warmed during /race/load.
        # Only fall back to building it here (in a thread) if the cache is cold.
        snap_key = _snapshot_key(state)
        if snap_key in _SNAPSHOT_CACHE:
            logger.info(
                "Replay snapshot cache hit for {} {} — skipping thread build",
                state.event_name, state.year,
            )
            session_data, precomputed = _SNAPSHOT_CACHE[snap_key]
        else:
            logger.info(
                "Building session snapshot for subprocess replay: {} {} @{}s",
                state.event_name, state.year, interval,
            )
            session_data, precomputed = await asyncio.to_thread(
                _build_session_snapshot, state.session,
            )

        state_meta = {
            "year": state.year,
            "event_name": state.event_name,
            "circuit_name": state.circuit_name,
            "country": state.country,
        }

        fn = functools.partial(
            _compute_replay_in_process, session_data, precomputed, state_meta, interval,
        )
        compute_future: "asyncio.Future[bytes]" = loop.run_in_executor(_get_replay_pool(), fn)
        json_bytes = await compute_future
        _REPLAY_CACHE[cache_key] = json_bytes
        if not placeholder.done():
            placeholder.set_result(json_bytes)
        return json_bytes
    except Exception as exc:
        if not placeholder.done():
            placeholder.set_exception(exc)
        raise
    finally:
        _REPLAY_IN_FLIGHT.pop(cache_key, None)


@router.get("/replay")
async def replay_data(interval: float = Query(0.25, ge=0.1, le=10.0)):
    """Pre-computed replay frames with full telemetry per driver.

    Each frame includes per-driver: x, y, speed, throttle, brake, gear, drs.
    Standings include compound, tyre life, speed, and gap to leader.
    Track outline is high-res from fastest lap telemetry (~600 points).

    Returns pre-serialised JSON bytes so the event loop is never blocked
    by JSON-encoding the massive payload.
    """
    svc = _ensure_loaded()
    state = svc.race_state
    cache_key = (
        int(state.year),
        str(state.event_name),
        str(state.circuit_name),
        round(float(interval), 3),
        _REPLAY_CACHE_VERSION,
    )

    if cache_key in _REPLAY_CACHE:
        logger.info(
            "Replay cache hit: {} {} {} @{}s",
            state.event_name,
            state.year,
            state.circuit_name,
            interval,
        )
        return Response(content=_REPLAY_CACHE[cache_key], media_type="application/json")

    json_bytes = await _get_or_build_replay(state, interval, cache_key)
    return Response(content=json_bytes, media_type="application/json")


@router.get("/replay-lap-summary")
async def replay_lap_summary(
    lap: int = Query(..., ge=1),
    window: int | None = Query(
        None,
        ge=0,
        le=3,
        description=(
            "Prior laps only: loads L-window..L. Omit to use "
            "llm.replay_lap_summary.backward_lap_window from settings.yaml."
        ),
    ),
    force_refresh: bool = Query(False),
):
    """Summarize key race context for the target lap from markdown lap snapshots.

    ``window`` is backward-looking only: laps ``[L - window .. L]`` (inclusive).
    The next lap is never included, so the summary stays grounded in what has
    already happened through lap ``L``.
    """
    svc = _ensure_loaded()
    _require_llm_runtime()
    state = svc.race_state
    safe_lap = min(int(lap), int(state.total_laps))
    safe_window = int(window) if window is not None else get_replay_lap_summary_backward_window()
    cache_key = (
        int(state.year),
        str(state.event_name),
        str(state.circuit_name),
        safe_lap,
        safe_window,
    )
    cached = _REPLAY_LAP_SUMMARY_CACHE.get(cache_key)
    if cached is not None and not force_refresh:
        return cached

    race_dir = _resolve_race_export_dir(state)
    if race_dir is None:
        raise HTTPException(status_code=404, detail="Lap feature store export not found for current race.")
    laps_dir = race_dir / "laps"
    if not laps_dir.exists():
        raise HTTPException(status_code=404, detail="Lap feature snapshots directory not found.")

    source_laps = list(range(max(1, safe_lap - safe_window), safe_lap + 1))
    markdown_parts: list[str] = []
    aggregated_events: list[str] = []
    leader_on_lap: str | None = None
    status_on_lap: str | None = None

    for lap_i in source_laps:
        lap_file = laps_dir / f"lap-{lap_i:03d}.md"
        if not lap_file.exists():
            continue
        text = lap_file.read_text(encoding="utf-8")
        lightweight = _lightweight_lap_markdown(text)
        if lightweight:
            markdown_parts.append(f"## LAP {lap_i}\n{lightweight}")

        lap_events = _extract_bullets(_extract_markdown_section(text, "LAP_EVENTS"))
        pit_events = _extract_bullets(_extract_markdown_section(text, "PIT_EVENTS_THIS_LAP"))
        filtered_events = [
            e for e in lap_events + pit_events
            if "DRS state unavailable in lap-table source" not in e
        ]
        aggregated_events.extend(
            [f"Lap {lap_i}: {_humanize_tagged_event_text(evt)}" for evt in filtered_events]
        )

        if lap_i == safe_lap:
            leader_on_lap = _leader_driver_from_lap_markdown(text)
            status_on_lap = None

    if not markdown_parts:
        raise HTTPException(status_code=404, detail=f"No markdown snapshots found near lap {safe_lap}.")

    facts = {
        "lap": safe_lap,
        "source_laps": source_laps,
        "leader": leader_on_lap,
        "status": status_on_lap,
        "events": aggregated_events[:20],
    }
    event_blob = " ".join(aggregated_events).lower()
    high_impact = (
        len(aggregated_events) >= 3
        or any(keyword in event_blob for keyword in ("overtook", "pit", "safety car", "vsc", "red flag", "incident", "penalty"))
    )

    user_prompt = get_replay_lap_summary_user_prompt_template().format(
        high_impact_lap=str(high_impact).lower(),
        facts_json=json.dumps(facts, ensure_ascii=True),
        markdown_snippets="\n\n".join(markdown_parts),
    )
    replay_sys = get_replay_lap_summary_system_prompt()
    messages = [
        {"role": "system", "content": replay_sys},
        {"role": "user", "content": user_prompt},
    ]
    sys_chars = len(replay_sys)
    user_chars = len(user_prompt)
    total_prompt_chars = sys_chars + user_chars
    # Rough English-oriented ceiling for budgeting; actual billable tokens are in llm_observability.usage when present.
    approx_input_tokens = max(1, (total_prompt_chars + 3) // 4)

    payload: dict[str, Any]
    _rs_llm_cfg = get_llm_config("replay_lap_summary")
    llm_observability: dict[str, Any] = {
        "model_configured": str(_rs_llm_cfg.get("model") or ""),
        "prompt_chars": {"system": sys_chars, "user": user_chars, "total": total_prompt_chars},
        "approx_input_tokens_heuristic": approx_input_tokens,
        "usage": None,
        "source": "llm",
    }
    try:
        raw, llm_meta = await get_llm(profile="replay_lap_summary").invoke_async_with_metadata(
            messages
        )
        llm_observability["model_resolved"] = llm_meta.get("model")
        usage = llm_meta.get("usage") or {}
        if usage:
            llm_observability["usage"] = {
                k: usage.get(k)
                for k in ("prompt_tokens", "completion_tokens", "total_tokens")
                if usage.get(k) is not None
            }
        logger.info(
            "Replay lap summary LLM | lap={} window={} prompt_chars={} approx_in≈{} usage={}",
            safe_lap,
            safe_window,
            total_prompt_chars,
            approx_input_tokens,
            llm_observability.get("usage"),
        )
        parsed = _extract_json_object(raw)
        if not parsed:
            llm_observability["source"] = "fallback_parse"
            payload = _build_lap_summary_fallback(
                safe_lap, source_laps, aggregated_events, leader_on_lap, status_on_lap, high_impact,
            )
        else:
            key_events = parsed.get("key_events")
            if not isinstance(key_events, list):
                key_events = []
            payload = {
                "lap": safe_lap,
                "source_laps": source_laps,
                "headline": str(parsed.get("headline") or f"Lap {safe_lap} summary"),
                "key_events": _humanize_lap_summary_key_events([str(item) for item in key_events[:3]]),
                "strategic_context": str(parsed.get("strategic_context") or ""),
                "deep_dive": str(parsed.get("deep_dive") or ""),
                "generated_at": datetime.now(UTC).isoformat(),
            }
            if not payload["key_events"]:
                payload["key_events"] = ["No major event tags found for this lap window."]
    except Exception as exc:
        _reraise_if_llm_auth(exc)
        logger.warning("Replay lap summary generation failed, using fallback: {}", exc)
        llm_observability["source"] = "fallback_error"
        llm_observability["error"] = str(exc)
        payload = _build_lap_summary_fallback(
            safe_lap, source_laps, aggregated_events, leader_on_lap, status_on_lap, high_impact,
        )

    payload["llm_observability"] = llm_observability
    _REPLAY_LAP_SUMMARY_CACHE[cache_key] = payload
    return payload


# ------------------------------------------------------------------
# Position history (all laps, for the full race line chart)
# ------------------------------------------------------------------

@router.get("/position-history-full")
async def position_history_full():
    """Position of every driver at every lap (for position chart over full race)."""
    svc = _ensure_loaded()
    rs = svc.race_state
    result = rs.get_full_position_history()

    drivers_info = {}
    for code, info in rs.drivers.items():
        drivers_info[code] = {"team": info["team"], "color": team_color(info["team"])}

    return {
        "positions": result,
        "drivers": drivers_info,
        "total_laps": rs.total_laps,
        "final_order": rs.get_final_classification(),
    }


def _race_summary_empty_payload(
    state: Any,
    deck: str,
    *,
    pipeline_error: str | None = None,
    prompt_context: dict[str, Any] | None = None,
) -> dict[str, Any]:
    return {
        "race_key": {
            "year": state.year,
            "event_name": state.event_name,
            "circuit": state.circuit_name,
        },
        "headline": "Race summary unavailable",
        "deck": deck,
        "timeline_moments": [],
        "big_numbers": [],
        "stat_groups": [],
        "story_chapters": [],
        "data_gaps": [deck] if deck else [],
        "corpus_truncated": False,
        "lap_files_included": 0,
        "generated_at": datetime.now(UTC).isoformat(),
        "pipeline_error": pipeline_error,
        "prompt_context": prompt_context,
    }


def _race_summary_prompt_context(
    *,
    system_prompt: str,
    user_prompt: str,
    corpus: dict[str, Any],
) -> dict[str, Any]:
    """Character/token-ish hints so the UI can explain what was sent to the model (no full prompt dump)."""
    cfg = get_llm_config("race_summary")
    sys_n = len(system_prompt)
    user_n = len(user_prompt)
    total = sys_n + user_n
    max_tok = cfg.get("max_tokens")
    try:
        max_out = int(max_tok) if max_tok is not None else 0
    except (TypeError, ValueError):
        max_out = 0
    temp = cfg.get("temperature", 0.25)
    try:
        temp_f = float(temp)
    except (TypeError, ValueError):
        temp_f = 0.25
    return {
        "system_chars": sys_n,
        "user_chars": user_n,
        "corpus_chars": len(str(corpus.get("content") or "")),
        "lap_markdown_files": int(corpus.get("lap_files_included") or 0),
        "corpus_truncated": bool(corpus.get("truncated")),
        "combined_prompt_chars": total,
        "approx_input_tokens_heuristic": (total + 3) // 4,
        "max_output_tokens_config": max_out,
        "temperature_config": temp_f,
        "model_configured": str(cfg.get("model") or ""),
        "provider_configured": str(cfg.get("provider") or ""),
    }


def _coerce_llm_json_list(val: Any) -> list[Any]:
    """LLM JSON often uses wrong scalar types; slicing a dict/int raises TypeError (500)."""
    if isinstance(val, list):
        return val
    return []


def _race_summary_apply_driver_names(text: str, state: Any) -> str:
    drivers = getattr(state, "drivers", None) or {}
    if not isinstance(drivers, dict) or not drivers:
        return text
    return fix_driver_name_typos_in_text(text, drivers)


def _race_summary_stat_row(item: Any, state: Any) -> dict[str, str] | None:
    if not isinstance(item, dict):
        return None
    label = _race_summary_apply_driver_names(
        format_lap_times_in_text(str(item.get("label") or "").strip())[:80], state
    )
    value = _race_summary_apply_driver_names(
        format_lap_times_in_text(str(item.get("value") or "").strip())[:80], state
    )
    context = _race_summary_apply_driver_names(
        format_lap_times_in_text(str(item.get("context") or "").strip())[:480], state
    )
    if not label and not value:
        return None
    return {"label": label, "value": value, "context": context}


def _normalize_race_summary_llm(
    parsed: dict[str, Any],
    state: Any,
    corpus: dict[str, Any],
) -> dict[str, Any]:
    tones = frozenset({"strategy", "battle", "incident", "weather", "neutral"})
    timeline: list[dict[str, Any]] = []
    for item in _coerce_llm_json_list(parsed.get("timeline_moments"))[:14]:
        if not isinstance(item, dict):
            continue
        try:
            lap_int = int(item.get("lap"))
        except (TypeError, ValueError):
            continue
        tone = str(item.get("tone") or "neutral").lower()
        if tone not in tones:
            tone = "neutral"
        timeline.append({
            "lap": lap_int,
            "headline": _race_summary_apply_driver_names(
                format_lap_times_in_text(str(item.get("headline") or "").strip())[:200],
                state,
            ),
            "detail": _race_summary_apply_driver_names(
                format_lap_times_in_text(str(item.get("detail") or "").strip())[:520],
                state,
            ),
            "tone": tone,
        })

    stat_groups: list[dict[str, Any]] = []
    for grp in _coerce_llm_json_list(parsed.get("stat_groups"))[:5]:
        if not isinstance(grp, dict):
            continue
        title = _race_summary_apply_driver_names(
            str(grp.get("title") or "").strip()[:28], state
        )
        stats: list[dict[str, str]] = []
        for s in _coerce_llm_json_list(grp.get("stats"))[:5]:
            row = _race_summary_stat_row(s, state)
            if row:
                stats.append(row)
        if title and stats:
            stat_groups.append({"title": title, "stats": stats})

    big: list[dict[str, str]] = []
    for item in _coerce_llm_json_list(parsed.get("big_numbers"))[:12]:
        row = _race_summary_stat_row(item, state)
        if row:
            big.append(row)

    if not stat_groups and big:
        stat_groups = [{"title": "Race stats", "stats": big[:6]}]
    elif stat_groups:
        flat_bn: list[dict[str, str]] = []
        for g in stat_groups:
            for s in g.get("stats") or []:
                if isinstance(s, dict):
                    flat_bn.append(s)
        big = flat_bn[:12]

    chapters: list[dict[str, str]] = []
    for item in _coerce_llm_json_list(parsed.get("story_chapters"))[:4]:
        if not isinstance(item, dict):
            continue
        chapters.append({
            "title": _race_summary_apply_driver_names(
                str(item.get("title") or "").strip()[:120], state
            ),
            "paragraph": _race_summary_apply_driver_names(
                format_lap_times_in_text(str(item.get("paragraph") or "").strip())[:1200],
                state,
            ),
        })

    data_gaps: list[str] = []
    for g in _coerce_llm_json_list(parsed.get("data_gaps")):
        if isinstance(g, str) and g.strip():
            data_gaps.append(
                _race_summary_apply_driver_names(g.strip()[:400], state)
            )

    headline_raw = format_lap_times_in_text(str(parsed.get("headline") or "").strip())[:200]
    headline = _race_summary_apply_driver_names(headline_raw, state) or "Race summary"
    deck = _race_summary_apply_driver_names(
        format_lap_times_in_text(str(parsed.get("deck") or "").strip())[:400], state
    )

    return {
        "race_key": {
            "year": state.year,
            "event_name": state.event_name,
            "circuit": state.circuit_name,
        },
        "headline": headline,
        "deck": deck,
        "timeline_moments": timeline,
        "big_numbers": big,
        "stat_groups": stat_groups,
        "story_chapters": chapters,
        "data_gaps": data_gaps,
        "corpus_truncated": bool(corpus.get("truncated")),
        "lap_files_included": int(corpus.get("lap_files_included") or 0),
        "generated_at": datetime.now(UTC).isoformat(),
        "pipeline_error": None,
    }


async def _generate_race_summary(svc: RaceService, force_refresh: bool = False) -> dict[str, Any]:
    state = svc.race_state
    cache_key = (int(state.year), str(state.event_name), str(state.circuit_name))
    if not force_refresh and cache_key in _RACE_SUMMARY_CACHE:
        cached_rs = _RACE_SUMMARY_CACHE[cache_key]
        if is_llm_runtime_enabled() or cached_rs.get("pipeline_error") is not None:
            return cached_rs
        raise HTTPException(status_code=503, detail=_LLM_DISABLED_DETAIL)

    try:
        corpus = await asyncio.to_thread(load_race_summary_lap_corpus, state)
    except Exception as exc:
        logger.exception("Race summary corpus load failed")
        return _race_summary_empty_payload(
            state,
            "Lap export corpus could not be assembled for Race Summary.",
            pipeline_error=type(exc).__name__,
        )
    if not corpus.get("loaded"):
        reason = str(corpus.get("reason") or "lap_markdown_not_available")
        payload = _race_summary_empty_payload(
            state,
            "Lap feature export not found or empty — export lap markdown for this event to enable Race Summary.",
            pipeline_error=reason,
        )
        _RACE_SUMMARY_CACHE[cache_key] = payload
        return payload

    _require_llm_runtime()

    race_meta = {
        "year": state.year,
        "event_name": state.event_name,
        "circuit": state.circuit_name,
        "country": state.country,
        "total_laps": state.total_laps,
    }
    try:
        user_prompt = get_race_summary_user_prompt_template().format(
            race_meta_json=json.dumps(race_meta, ensure_ascii=True),
            lap_corpus=corpus["content"],
            total_laps=int(state.total_laps or 0),
        )
    except (KeyError, ValueError) as exc:
        logger.warning("Race summary prompt template failed: {}", exc)
        return _race_summary_empty_payload(
            state,
            "Race Summary prompt template is invalid (check agent.race_summary_user_prompt_template in settings).",
            pipeline_error=type(exc).__name__,
        )
    sys_prompt = get_race_summary_system_prompt()
    messages = [
        {"role": "system", "content": sys_prompt},
        {"role": "user", "content": user_prompt},
    ]
    prompt_ctx = _race_summary_prompt_context(
        system_prompt=sys_prompt,
        user_prompt=user_prompt,
        corpus=corpus,
    )
    try:
        raw = await get_llm(profile="race_summary").invoke_async(messages)
        parsed = _extract_json_object(raw)
    except Exception as exc:
        logger.warning("Race summary LLM failed: {}", exc)
        return _race_summary_empty_payload(
            state,
            str(exc),
            pipeline_error=type(exc).__name__,
            prompt_context=prompt_ctx,
        )

    if not parsed:
        return _race_summary_empty_payload(
            state,
            "Model output was not valid JSON.",
            pipeline_error="parse_error",
            prompt_context=prompt_ctx,
        )

    try:
        payload = _normalize_race_summary_llm(parsed, state, corpus)
    except Exception as exc:
        logger.warning("Race summary normalise failed: {}", exc)
        return _race_summary_empty_payload(
            state,
            "Model returned JSON we could not normalise safely. Reload the race or try again later.",
            pipeline_error=type(exc).__name__,
            prompt_context=prompt_ctx,
        )
    payload["prompt_context"] = prompt_ctx
    _RACE_SUMMARY_CACHE[cache_key] = payload
    return payload


@router.get("/race-summary")
async def race_summary_endpoint(force_refresh: bool = Query(False)):
    """Single-call AI race recap from per-lap markdown exports (Race Summary tab)."""
    svc = _ensure_loaded()
    return await _generate_race_summary(svc, force_refresh=force_refresh)


# ------------------------------------------------------------------
# Driver Insights (API routes: /ai-insights)
# ------------------------------------------------------------------


def _driver_insights_markdown_block(
    focused_driver: str | None,
    race_markdown_context: dict[str, Any],
    context_sources: list[Any],
) -> str:
    """Race data block for `ai_post_race_qa_user_prompt_template` `{markdown_context}`."""
    if race_markdown_context.get("loaded"):
        return (
            f"Focused driver (default for this chat): {focused_driver or 'NONE'}\n"
            "Use ONLY the race data below as your source of facts.\n\n"
            "For exact metric questions, extract exact values from the data tables by lap/driver.\n"
            "When quoting full lap times in your answer, use M:SS.mmm (e.g. 1:38.294), not raw seconds.\n\n"
            f"{race_markdown_context.get('content')}\n"
        )
    return (
        f"Focused driver (default for this chat): {focused_driver or 'NONE'}\n"
        "Race data is unavailable for this session.\n"
        f"reason={race_markdown_context.get('reason')}\n"
    )


@router.get("/ai-insights")
async def ai_insights(
    force_refresh: bool = Query(False),
    section: str | None = Query(None),
):
    """Generate or return cached race briefing for Driver Insights (markdown-backed)."""
    svc = _ensure_loaded()
    payload = await _generate_ai_insights(svc, force_refresh=force_refresh)
    if not section:
        return payload

    section_key = section.strip().lower()
    by_section = payload.get("insights", {}).get("by_section", {})
    if section_key == "overview":
        return {"section": "overview", "insights": by_section.get("overview", [])}
    if section_key in {"standings", "standings_strategy", "strategy"}:
        return {"section": "standings_strategy", "insights": by_section.get("standings_strategy", [])}
    if section_key == "telemetry":
        return {"section": "telemetry", "insights": by_section.get("telemetry", [])}
    raise HTTPException(status_code=400, detail=f"Unknown section '{section}'.")


@router.post("/ai-insights/query", response_model=PostRaceQuestionResponse)
async def ai_insights_query(request: PostRaceQuestionRequest):
    """Post-race Q&A grounded on markdown race corpus."""
    svc = _ensure_loaded()
    focused_driver = request.driver_code.upper() if request.driver_code else None
    if focused_driver is None:
        raise HTTPException(status_code=400, detail="driver_code is required for Driver Insights Q&A.")
    _require_llm_runtime()
    scope = "one_driver"
    initial_max_chars = 60000
    race_markdown_context = await asyncio.to_thread(
        load_driver_markdown_context,
        svc.race_state,
        focused_driver,
        max_chars=initial_max_chars,
    )
    context_sources = race_markdown_context.get("sources")
    if not context_sources and race_markdown_context.get("path"):
        context_sources = [race_markdown_context.get("path")]
    effective_history = request.conversation_history
    markdown_context = _driver_insights_markdown_block(
        focused_driver,
        race_markdown_context,
        context_sources or [],
    )
    user_prompt = format_ai_post_race_qa_user_prompt(
        markdown_context=markdown_context,
        conversation_history=effective_history,
        question=request.question,
    )
    messages = [
        {"role": "system", "content": get_ai_post_race_qa_system_prompt()},
        {"role": "user", "content": user_prompt},
    ]
    prompt_observability = {
        "context_scope": scope,
        "focused_driver": focused_driver,
        "context_loaded": bool(race_markdown_context.get("loaded")),
        "context_truncated": bool(race_markdown_context.get("truncated")),
        "context_path": race_markdown_context.get("path"),
        "context_sources": context_sources or [],
        "lap_files_included": race_markdown_context.get("lap_files_included", []),
        "target_laps": race_markdown_context.get("target_laps", []),
        "conversation_turns": len(effective_history),
        "question_chars": len(request.question),
        "context_chars": len(str(race_markdown_context.get("content", ""))),
        "system_prompt_chars": len(messages[0]["content"]),
        "user_prompt_chars": len(messages[1]["content"]),
        "max_chars_attempted": initial_max_chars,
    }
    try:
        answer, llm_meta = await get_llm(profile="ai_insights").invoke_async_with_metadata(messages)
        prompt_observability["llm_model"] = llm_meta.get("model")
        prompt_observability["llm_usage"] = llm_meta.get("usage", {})
        logger.info(
            "AI post-race QA observability | scope={} driver={} context_chars={} prompt_chars={} usage={}",
            scope,
            focused_driver or "NONE",
            prompt_observability["context_chars"],
            prompt_observability["user_prompt_chars"] + prompt_observability["system_prompt_chars"],
            prompt_observability["llm_usage"],
        )
    except Exception as exc:
        _reraise_if_llm_auth(exc)
        # Common operational failure for large contexts: retry once with reduced prompt payload.
        is_rate_limit = "rate_limit" in str(exc).lower()
        if is_rate_limit:
            retry_max_chars = 20000
            effective_history = request.conversation_history[-4:]
            retry_context = await asyncio.to_thread(
                load_driver_markdown_context,
                svc.race_state,
                focused_driver,
                max_chars=retry_max_chars,
            )
            retry_sources = retry_context.get("sources")
            if not retry_sources and retry_context.get("path"):
                retry_sources = [retry_context.get("path")]
            retry_markdown = _driver_insights_markdown_block(
                focused_driver,
                retry_context,
                retry_sources or [],
            )
            retry_user_prompt = format_ai_post_race_qa_user_prompt(
                markdown_context=retry_markdown,
                conversation_history=effective_history,
                question=request.question,
            )
            retry_messages = [
                {"role": "system", "content": get_ai_post_race_qa_system_prompt()},
                {"role": "user", "content": retry_user_prompt},
            ]
            prompt_observability["retry"] = {
                "attempted": True,
                "reason": "rate_limit",
                "max_chars_attempted": retry_max_chars,
                "conversation_turns": len(effective_history),
                "context_sources": retry_sources or [],
                "lap_files_included": retry_context.get("lap_files_included", []),
                "context_chars": len(str(retry_context.get("content", ""))),
                "user_prompt_chars": len(retry_messages[1]["content"]),
            }
            try:
                answer, llm_meta = await get_llm(profile="ai_insights").invoke_async_with_metadata(
                    retry_messages
                )
                race_markdown_context = retry_context
                user_prompt = retry_user_prompt
                prompt_observability["llm_model"] = llm_meta.get("model")
                prompt_observability["llm_usage"] = llm_meta.get("usage", {})
                prompt_observability["retry"]["succeeded"] = True
            except Exception as retry_exc:
                _reraise_if_llm_auth(retry_exc)
                prompt_observability["retry"]["succeeded"] = False
                prompt_observability["retry"]["error"] = str(retry_exc)
                logger.error("Post-race AI QA failed after retry: {}", retry_exc)
                raise HTTPException(status_code=500, detail=f"AI post-race QA failed: {retry_exc}") from retry_exc
        else:
            logger.error("Post-race AI QA failed: {}", exc)
            raise HTTPException(status_code=500, detail=f"AI post-race QA failed: {exc}") from exc

    cleaned = format_lap_times_in_text(answer.strip())
    confidence = None
    lowered = cleaned.lower()
    if "confidence: high" in lowered:
        confidence = "high"
    elif "confidence: medium" in lowered:
        confidence = "medium"
    elif "confidence: low" in lowered:
        confidence = "low"

    debug_context: dict[str, Any] | None = None
    if request.include_debug_context:
        debug_context = {
            "question": request.question,
            "driver_code": focused_driver,
            "conversation_history": request.conversation_history,
            "race_markdown_context": race_markdown_context,
            "prompt_preview": {
                "system_prompt": get_ai_post_race_qa_system_prompt(),
                "user_prompt": user_prompt,
            },
            "prompt_observability": prompt_observability,
        }

    return PostRaceQuestionResponse(
        answer=cleaned,
        confidence=confidence,
        generated_at=datetime.now(UTC).isoformat(),
        prompt_observability=prompt_observability,
        debug_context=debug_context,
    )


@router.post("/ai-insights/query-debug", response_model=PostRaceDebugResponse)
async def ai_insights_query_debug(request: PostRaceQuestionRequest):
    """Debug endpoint: return markdown/query context without model generation."""
    svc = _ensure_loaded()
    focused_driver = request.driver_code.upper() if request.driver_code else None
    if focused_driver is None:
        raise HTTPException(status_code=400, detail="driver_code is required for Driver Insights Q&A debug.")
    race_markdown_context = await asyncio.to_thread(
        load_driver_markdown_context,
        svc.race_state,
        focused_driver,
        max_chars=60000,
    )
    context_sources = race_markdown_context.get("sources")
    if not context_sources and race_markdown_context.get("path"):
        context_sources = [race_markdown_context.get("path")]
    debug_markdown = _driver_insights_markdown_block(
        focused_driver,
        race_markdown_context,
        context_sources or [],
    )
    user_prompt = format_ai_post_race_qa_user_prompt(
        markdown_context=debug_markdown,
        conversation_history=request.conversation_history,
        question=request.question,
    )

    return PostRaceDebugResponse(
        question=request.question,
        driver_code=focused_driver,
        race_markdown_context=race_markdown_context,
        prompt_preview={
            "system_prompt": get_ai_post_race_qa_system_prompt(),
            "user_prompt": user_prompt,
        },
    )
