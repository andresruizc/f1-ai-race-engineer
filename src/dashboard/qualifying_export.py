"""Build JSON-serialisable Grand Prix qualifying payload from FastF1 (session Q)."""

from __future__ import annotations

from typing import Any

import fastf1
import pandas as pd

from src.dashboard.colors import team_color
from src.utils.config import settings


def _td_seconds(v: Any) -> float | None:
    if v is None or pd.isna(v):
        return None
    if isinstance(v, pd.Timedelta):
        return round(v.total_seconds(), 3)
    try:
        return round(float(v), 3)
    except (TypeError, ValueError):
        return None


def _format_lap_time(seconds: float | None) -> str:
    if seconds is None:
        return "—"
    mins = int(seconds // 60)
    secs = seconds - mins * 60
    return f"{mins}:{secs:06.3f}"


def _best_time_seconds(q1: Any, q2: Any, q3: Any) -> float | None:
    for v in (q3, q2, q1):
        t = _td_seconds(v)
        if t is not None:
            return t
    return None


def _event_format_note(event_format: str) -> str:
    ef = (event_format or "").strip().lower()
    if ef == "sprint_qualifying":
        return (
            "Sprint weekend: Sprint Qualifying (SQ) sets the sprint grid. "
            "This panel shows Grand Prix Qualifying (Q) for Sunday's race grid."
        )
    if ef == "conventional":
        return "Traditional three-part qualifying (Q1 → Q2 → Q3)."
    if ef == "testing":
        return "Testing event — qualifying format may differ."
    return f"Event format: {event_format or 'unknown'}."


def _weather_snapshot(weather: pd.DataFrame) -> dict[str, Any] | None:
    if weather is None or weather.empty:
        return None
    last = weather.iloc[-1]
    rain = last.get("Rainfall")
    rain_flag: bool | None
    if pd.isna(rain):
        rain_flag = None
    elif isinstance(rain, bool):
        rain_flag = rain
    else:
        rain_flag = bool(rain)
    return {
        "air_temp_c": float(last["AirTemp"]) if pd.notna(last.get("AirTemp")) else None,
        "track_temp_c": float(last["TrackTemp"]) if pd.notna(last.get("TrackTemp")) else None,
        "humidity_pct": float(last["Humidity"]) if pd.notna(last.get("Humidity")) else None,
        "wind_speed_m_s": float(last["WindSpeed"]) if pd.notna(last.get("WindSpeed")) else None,
        "wind_direction_deg": float(last["WindDirection"]) if pd.notna(last.get("WindDirection")) else None,
        "rain": rain_flag,
    }


def build_qualifying_payload(year: int, round_number: int) -> dict[str, Any]:
    """Load session Q and return dashboard JSON."""
    cache_dir = settings.get("fastf1", {}).get("cache_dir", "data/.fastf1_cache")
    fastf1.Cache.enable_cache(cache_dir)

    event_format = ""
    try:
        sched = fastf1.get_event_schedule(year)
        match = sched[sched["RoundNumber"] == round_number]
        if not match.empty:
            event_format = str(match.iloc[0].get("EventFormat", "") or "")
    except Exception:
        pass

    session = fastf1.get_session(year, round_number, "Q")
    session.load()
    results = session.results
    if results is None or results.empty:
        return {
            "error": "No qualifying results for this event.",
            "session_name": getattr(session, "name", "Qualifying"),
            "event_format": event_format,
            "format_note": _event_format_note(event_format),
            "rows": [],
            "knockout": {
                "q1": [],
                "q2": [],
                "cut_q1_seconds": None,
                "cut_q2_seconds": None,
                "cut_q1_formatted": "—",
                "cut_q2_formatted": "—",
            },
            "pole": None,
            "weather": None,
        }

    res = results.copy()
    res["Position"] = pd.to_numeric(res["Position"], errors="coerce")
    res = res.sort_values("Position", na_position="last")

    valid_pos = res[res["Position"].notna()]
    pole_row = valid_pos.sort_values("Position").iloc[0] if not valid_pos.empty else res.iloc[0]
    pole_code = str(pole_row["Abbreviation"])
    pole_best = _best_time_seconds(pole_row.get("Q1"), pole_row.get("Q2"), pole_row.get("Q3"))

    # Cut lines: 15 from Q1 → Q2, 10 from Q2 → Q3
    q1_times = []
    for _, r in res.iterrows():
        t = _td_seconds(r.get("Q1"))
        if t is not None:
            q1_times.append((str(r["Abbreviation"]), t, str(r.get("TeamName", ""))))
    q1_times.sort(key=lambda x: x[1])
    cut_q1 = q1_times[14][1] if len(q1_times) >= 15 else None

    q2_times = []
    for _, r in res.iterrows():
        t = _td_seconds(r.get("Q2"))
        if t is not None:
            q2_times.append((str(r["Abbreviation"]), t, str(r.get("TeamName", ""))))
    q2_times.sort(key=lambda x: x[1])
    cut_q2 = q2_times[9][1] if len(q2_times) >= 10 else None

    rows: list[dict[str, Any]] = []
    for _, r in res.iterrows():
        code = str(r["Abbreviation"])
        q1s, q2s, q3s = _td_seconds(r.get("Q1")), _td_seconds(r.get("Q2")), _td_seconds(r.get("Q3"))
        st = str(r.get("Status", "") or "").strip()

        if q1s is None and q2s is None and q3s is None:
            q1_disp = st if st else "DNS"
            q2_disp = st if st else "DNS"
            q3_disp = st if st else "DNS"
        else:
            q1_disp = _format_lap_time(q1s) if q1s is not None else (st if st else "—")
            q2_disp = _format_lap_time(q2s) if q2s is not None else "OUT"
            q3_disp = _format_lap_time(q3s) if q3s is not None else "OUT"

        best = _best_time_seconds(r.get("Q1"), r.get("Q2"), r.get("Q3"))
        gap = None
        if best is not None and pole_best is not None:
            gap = round(best - pole_best, 3)

        pos = int(r["Position"]) if pd.notna(r.get("Position")) else None

        rows.append({
            "position": pos,
            "driver": code,
            "name": str(r.get("FullName", code)),
            "team": str(r.get("TeamName", "")),
            "color": team_color(str(r.get("TeamName", ""))),
            "headshot": str(r.get("HeadshotUrl", "")) if pd.notna(r.get("HeadshotUrl")) else "",
            "q1": q1_disp,
            "q2": q2_disp,
            "q3": q3_disp,
            "gap_to_pole_seconds": gap,
            "status": st,
        })

    # Knockout lists
    q1_out: list[dict[str, Any]] = []
    for _, r in res.iterrows():
        if _td_seconds(r.get("Q1")) is None:
            continue
        if _td_seconds(r.get("Q2")) is not None:
            continue
        t1 = _td_seconds(r.get("Q1"))
        gap_cut = None
        if t1 is not None and cut_q1 is not None:
            gap_cut = round(t1 - cut_q1, 3)
        q1_out.append({
            "driver": str(r["Abbreviation"]),
            "team": str(r.get("TeamName", "")),
            "color": team_color(str(r.get("TeamName", ""))),
            "q1_seconds": t1,
            "gap_to_cut_seconds": gap_cut,
        })
    q1_out.sort(key=lambda x: (x["q1_seconds"] is None, -(x["q1_seconds"] or 0)))

    q2_out: list[dict[str, Any]] = []
    for _, r in res.iterrows():
        if _td_seconds(r.get("Q2")) is None:
            continue
        if _td_seconds(r.get("Q3")) is not None:
            continue
        t2 = _td_seconds(r.get("Q2"))
        gap_cut = None
        if t2 is not None and cut_q2 is not None:
            gap_cut = round(t2 - cut_q2, 3)
        q2_out.append({
            "driver": str(r["Abbreviation"]),
            "team": str(r.get("TeamName", "")),
            "color": team_color(str(r.get("TeamName", ""))),
            "q2_seconds": t2,
            "gap_to_cut_seconds": gap_cut,
        })
    q2_out.sort(key=lambda x: (x["q2_seconds"] is None, -(x["q2_seconds"] or 0)))

    pole_detail: dict[str, Any] | None = None
    try:
        fl = session.laps.pick_fastest(pole_code)
    except Exception:
        fl = None
    if fl is not None and hasattr(fl, "get"):
        pole_detail = {
            "driver": pole_code,
            "lap_time_seconds": _td_seconds(fl.get("LapTime")),
            "lap_time_formatted": _format_lap_time(_td_seconds(fl.get("LapTime"))),
            "sector1_seconds": _td_seconds(fl.get("Sector1Time")),
            "sector2_seconds": _td_seconds(fl.get("Sector2Time")),
            "sector3_seconds": _td_seconds(fl.get("Sector3Time")),
            "speed_trap_kph": float(fl["SpeedST"]) if pd.notna(fl.get("SpeedST")) else None,
            "speed_fl_kph": float(fl["SpeedFL"]) if pd.notna(fl.get("SpeedFL")) else None,
        }
    elif pole_best is not None:
        pole_detail = {
            "driver": pole_code,
            "lap_time_seconds": pole_best,
            "lap_time_formatted": _format_lap_time(pole_best),
            "sector1_seconds": None,
            "sector2_seconds": None,
            "sector3_seconds": None,
            "speed_trap_kph": None,
            "speed_fl_kph": None,
        }

    weather = _weather_snapshot(getattr(session, "weather_data", None))

    return {
        "error": None,
        "session_name": str(getattr(session, "name", "Qualifying")),
        "event_format": event_format,
        "format_note": _event_format_note(event_format),
        "rows": rows,
        "knockout": {
            "q1": q1_out,
            "q2": q2_out,
            "cut_q1_seconds": cut_q1,
            "cut_q2_seconds": cut_q2,
            "cut_q1_formatted": _format_lap_time(cut_q1),
            "cut_q2_formatted": _format_lap_time(cut_q2),
        },
        "pole": pole_detail,
        "weather": weather,
    }
