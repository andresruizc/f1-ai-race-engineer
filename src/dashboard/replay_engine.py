"""Race replay engine — pre-computes all driver positions on a common time grid.

Optimised for fast frame lookups: positions are stored in a dict keyed by
frame index for O(1) access during animation.
"""

from __future__ import annotations

import numpy as np
import pandas as pd
from loguru import logger


def _td_to_secs(series: pd.Series) -> pd.Series:
    if pd.api.types.is_timedelta64_dtype(series):
        return series.dt.total_seconds()
    return pd.to_numeric(series, errors="coerce")


def _to_float(val) -> float | None:
    if pd.isna(val):
        return None
    if isinstance(val, pd.Timedelta):
        return val.total_seconds()
    try:
        return float(val)
    except (TypeError, ValueError):
        return None


def _smooth_series(values: np.ndarray, passes: int = 1) -> np.ndarray:
    """Light smoothing for interpolated trajectories to reduce GPS jitter."""
    if values.size < 5:
        return values
    out = values.copy()
    kernel = np.array([1.0, 2.0, 1.0], dtype=float) / 4.0

    for _ in range(max(1, passes)):
        finite = np.isfinite(out)
        if not finite.any():
            return out
        idx = np.where(finite)[0]
        start = idx[0]
        prev = idx[0]
        for i in idx[1:]:
            if i != prev + 1:
                seg = out[start:prev + 1]
                if seg.size >= 3:
                    padded = np.pad(seg, (1, 1), mode="edge")
                    out[start:prev + 1] = np.convolve(padded, kernel, mode="valid")
                start = i
            prev = i
        seg = out[start:prev + 1]
        if seg.size >= 3:
            padded = np.pad(seg, (1, 1), mode="edge")
            out[start:prev + 1] = np.convolve(padded, kernel, mode="valid")
    return out


def _rotate_arrays(x, y, deg, cx, cy):
    """Rotate arrays of x/y coordinates around (cx, cy) by deg degrees."""
    rad = np.radians(deg)
    cos_r, sin_r = np.cos(rad), np.sin(rad)
    dx, dy = x - cx, y - cy
    return cx + dx * cos_r - dy * sin_r, cy + dx * sin_r + dy * cos_r


def _get_rotation_center(session, pos_data) -> tuple[float, float]:
    """Pick one shared rotation pivot for track + all drivers."""
    try:
        fastest = session.laps.pick_fastest()
        tel = fastest.get_telemetry()
        if not tel.empty and "X" in tel.columns and "Y" in tel.columns:
            x = pd.to_numeric(tel["X"], errors="coerce").dropna()
            y = pd.to_numeric(tel["Y"], errors="coerce").dropna()
            if not x.empty and not y.empty:
                return float(x.mean()), float(y.mean())
    except Exception:
        pass

    for pos_df in pos_data.values():
        p = pos_df.copy()
        p["X"] = pd.to_numeric(p.get("X"), errors="coerce")
        p["Y"] = pd.to_numeric(p.get("Y"), errors="coerce")
        p = p.dropna(subset=["X", "Y"])
        if not p.empty:
            return float(p["X"].mean()), float(p["Y"].mean())

    return 0.0, 0.0


def build_replay_data(
    session,
    sample_interval: float = 0.25,
    _precomputed: dict | None = None,
) -> dict:
    """Pre-compute all driver positions + telemetry on a common time grid.

    Returns a single ``meta`` dict containing everything needed for replay:
      - frames: dict[int, list[dict]]  — frame_index → list of driver dicts
        Each driver dict: driver, x, y, speed, throttle, brake, gear, drs, color
      - time_grid, race_start, race_end, total_frames
      - track_x, track_y  (high-res rotated circuit from fastest lap)
      - x_range, y_range
      - driver_map, team_map, driver_colors
      - lap_lookup, position_lookup, track_status_lookup
      - compound_lookup  — per-driver compound at each session time
      - drs_zones  — list of DRS detection zones (start_x, start_y, end_x, end_y)
    """
    results = session.results
    laps = session.laps
    pos_data = session.pos_data
    car_data = session.car_data

    driver_map: dict[str, str] = {}
    team_map: dict[str, str] = {}
    name_map: dict[str, str] = {}
    headshot_map: dict[str, str] = {}
    for _, row in results.iterrows():
        num = str(row["DriverNumber"])
        code = str(row["Abbreviation"])
        team = str(row.get("TeamName", ""))
        driver_map[num] = code
        team_map[code] = team
        fn = row.get("FullName")
        name_map[code] = str(fn).strip() if fn is not None and pd.notna(fn) else code
        url = str(row.get("HeadshotUrl", "")) if pd.notna(row.get("HeadshotUrl")) else ""
        if url:
            headshot_map[code] = url

    lap_times = laps.copy()
    lap_times["TimeS"] = _td_to_secs(lap_times["Time"])
    lap_times["LapStartTimeS"] = _td_to_secs(lap_times["LapStartTime"])
    lap_time_secs = _td_to_secs(lap_times["LapTime"])

    race_start = float(lap_times["LapStartTimeS"].min())
    lap_end = float(lap_times["TimeS"].max())
    race_end_candidates: list[float] = [lap_end]

    # Replay end must follow the furthest reliable telemetry/position timestamp,
    # not only the lap table endpoint (which can be truncated in some sessions).
    for pos_df in pos_data.values():
        if "SessionTime" not in pos_df.columns:
            continue
        tvals = _td_to_secs(pos_df["SessionTime"])
        finite = tvals[np.isfinite(tvals)]
        if not finite.empty:
            race_end_candidates.append(float(finite.max()))

    if isinstance(car_data, dict):
        for car_df in car_data.values():
            if "SessionTime" not in car_df.columns:
                continue
            tvals = _td_to_secs(car_df["SessionTime"])
            finite = tvals[np.isfinite(tvals)]
            if not finite.empty:
                race_end_candidates.append(float(finite.max()))

    ts = session.track_status
    if ts is not None and not ts.empty and "Time" in ts.columns:
        status_times = pd.to_numeric(_td_to_secs(ts["Time"]), errors="coerce")
        finite_status = status_times[np.isfinite(status_times)]
        if not finite_status.empty:
            race_end_candidates.append(float(finite_status.max()))

    race_end = max(race_end_candidates)
    if not np.isfinite(race_end) or race_end <= race_start:
        race_end = lap_end
    finite_lap_times = lap_time_secs[np.isfinite(lap_time_secs)]
    default_lap_time = float(np.nanmedian(finite_lap_times)) if finite_lap_times.size else 90.0

    # Include the endpoint frame so the progress bar reaches true replay end.
    time_grid = np.arange(race_start, race_end + (sample_interval * 0.5), sample_interval)
    total_frames = len(time_grid)
    logger.info(
        "Building replay: {:.0f}s → {:.0f}s, {} frames @ {:.1f}s",
        race_start, race_end, total_frames, sample_interval,
    )

    # ── Rotation from circuit info ──
    if _precomputed and "rotation_deg" in _precomputed:
        rotation_deg = _precomputed["rotation_deg"]
        corners = _precomputed.get("corners")
    else:
        try:
            ci = session.get_circuit_info()
            rotation_deg = float(ci.rotation) if hasattr(ci, "rotation") and ci.rotation else 0.0
            corners = ci.corners
        except Exception:
            rotation_deg = 0.0
            corners = None

    # ── Resolve team colours once ──
    from src.dashboard.colors import team_color
    driver_colors: dict[str, str] = {}
    for code, team in team_map.items():
        driver_colors[code] = team_color(team)

    # ── Build compound lookup (driver → list of (session_time, compound, tyre_life)) ──
    compound_lookup = _build_compound_lookup(laps)

    # Use one shared pivot for all rotated geometry. Rotating each driver around
    # a different center can shift cars off the road even when source data is valid.
    if _precomputed and "rot_cx" in _precomputed:
        rot_cx, rot_cy = _precomputed["rot_cx"], _precomputed["rot_cy"]
    else:
        rot_cx, rot_cy = _get_rotation_center(session, pos_data)

    # ── Interpolate all drivers ──
    frames: dict[int, list[dict]] = {i: [] for i in range(total_frames)}
    all_x: list[float] = []
    all_y: list[float] = []

    for driver_num, pos_df in pos_data.items():
        code = driver_map.get(str(driver_num), str(driver_num))
        color = driver_colors.get(code, "#888888")

        pos = pos_df.copy()
        pos["SessionTimeS"] = _td_to_secs(pos["SessionTime"])
        pos = pos.sort_values("SessionTimeS").dropna(subset=["SessionTimeS", "X", "Y"])
        if pos.empty:
            continue

        t = pos["SessionTimeS"].values
        x_interp = np.interp(time_grid, t, pos["X"].values, left=np.nan, right=np.nan)
        y_interp = np.interp(time_grid, t, pos["Y"].values, left=np.nan, right=np.nan)
        x_interp = _smooth_series(x_interp, passes=1)
        y_interp = _smooth_series(y_interp, passes=1)

        # Interpolate full telemetry channels from car_data
        speed_interp = np.full(total_frames, np.nan)
        throttle_interp = np.full(total_frames, np.nan)
        brake_interp = np.full(total_frames, np.nan)
        gear_interp = np.full(total_frames, np.nan)
        drs_interp = np.full(total_frames, np.nan)
        rpm_interp = np.full(total_frames, np.nan)

        if isinstance(car_data, dict) and driver_num in car_data:
            cd = car_data[driver_num].copy()
            cd["SessionTimeS"] = _td_to_secs(cd["SessionTime"])
            cd = cd.sort_values("SessionTimeS").dropna(subset=["SessionTimeS"])
            if not cd.empty:
                ct = cd["SessionTimeS"].values
                if "Speed" in cd.columns:
                    vals = pd.to_numeric(cd["Speed"], errors="coerce").values
                    speed_interp = np.interp(time_grid, ct, vals, left=np.nan, right=np.nan)
                if "Throttle" in cd.columns:
                    vals = pd.to_numeric(cd["Throttle"], errors="coerce").values
                    throttle_interp = np.interp(time_grid, ct, vals, left=np.nan, right=np.nan)
                if "Brake" in cd.columns:
                    vals = pd.to_numeric(cd["Brake"], errors="coerce").values
                    brake_interp = np.interp(time_grid, ct, vals, left=np.nan, right=np.nan)
                if "nGear" in cd.columns:
                    vals = pd.to_numeric(cd["nGear"], errors="coerce").values
                    gear_interp = np.interp(time_grid, ct, vals, left=np.nan, right=np.nan)
                if "DRS" in cd.columns:
                    vals = pd.to_numeric(cd["DRS"], errors="coerce").values
                    drs_interp = np.interp(time_grid, ct, vals, left=np.nan, right=np.nan)
                if "RPM" in cd.columns:
                    vals = pd.to_numeric(cd["RPM"], errors="coerce").values
                    rpm_interp = np.interp(time_grid, ct, vals, left=np.nan, right=np.nan)

        # Apply rotation once during build
        if rotation_deg != 0:
            x_rot, y_rot = _rotate_arrays(x_interp, y_interp, rotation_deg, rot_cx, rot_cy)
        else:
            x_rot, y_rot = x_interp, y_interp

        for i in range(total_frames):
            if np.isnan(x_rot[i]):
                continue
            frames[i].append({
                "driver": code,
                "x": float(x_rot[i]),
                "y": float(y_rot[i]),
                "speed": _safe_float(speed_interp[i]),
                "throttle": _safe_float(throttle_interp[i]),
                "brake": _safe_float(brake_interp[i]),
                "gear": _safe_int(gear_interp[i]),
                "drs": _safe_int(drs_interp[i]),
                "rpm": _safe_int(rpm_interp[i]),
                "color": color,
            })
            all_x.append(float(x_rot[i]))
            all_y.append(float(y_rot[i]))

    # ── High-res track outline from fastest lap telemetry ──
    if _precomputed and "track_x" in _precomputed:
        track_x, track_y = _precomputed["track_x"], _precomputed["track_y"]
        if not track_x:
            track_x, track_y = _build_fallback_track(
                pos_data, driver_map, laps, race_start, race_end, rotation_deg, rot_cx, rot_cy,
            )
    else:
        track_x, track_y = _build_hires_track(session, rotation_deg, rot_cx, rot_cy)
        # If hi-res failed, fall back to raw pos_data approach
        if not track_x:
            track_x, track_y = _build_fallback_track(
                pos_data, driver_map, laps, race_start, race_end, rotation_deg, rot_cx, rot_cy,
            )

    # ── Corner markers (rotated) ──
    corner_data = None
    if corners is not None and not corners.empty:
        if rotation_deg != 0:
            rx, ry = _rotate_arrays(
                corners["X"].values.astype(float),
                corners["Y"].values.astype(float),
                rotation_deg, rot_cx, rot_cy,
            )
            corner_data = {"x": rx.tolist(), "y": ry.tolist(), "numbers": corners["Number"].tolist()}
        else:
            corner_data = {
                "x": corners["X"].tolist(),
                "y": corners["Y"].tolist(),
                "numbers": corners["Number"].tolist(),
            }

    pad = 800
    x_arr = np.array(all_x)
    y_arr = np.array(all_y)

    # ── Build retirement lookup from results ──
    retired_drivers: dict[str, str] = {}
    for _, row in results.iterrows():
        code = str(row["Abbreviation"])
        status = str(row.get("Status", ""))
        if status and status not in ("Finished", "+1 Lap", "+2 Laps", "+3 Laps") and "Lap" not in status:
            retired_drivers[code] = status

    # ── DRS zones + sector markers from fastest-lap telemetry ──
    if _precomputed and "drs_zones" in _precomputed:
        drs_zones = _precomputed["drs_zones"]
    else:
        drs_zones = _build_drs_zones(session, rotation_deg, rot_cx, rot_cy)
    if _precomputed and "sector_markers" in _precomputed:
        sector_markers = _precomputed["sector_markers"]
    else:
        sector_markers = _build_sector_markers(session, rotation_deg, rot_cx, rot_cy)

    # ── Weather timeline ──
    weather_timeline = _build_weather_timeline(session, race_start)

    # ── Sector times per driver per lap ──
    sector_lookup = _build_sector_lookup(laps)

    # ── Pit stop events ──
    pit_events = _build_pit_events(laps)

    # ── Race control messages ──
    rc_messages = _build_race_control(session, race_start)

    meta = {
        "frames": frames,
        "time_grid": time_grid,
        "race_start": race_start,
        "race_end": race_end,
        "total_frames": total_frames,
        "sample_interval": sample_interval,
        "driver_map": driver_map,
        "team_map": team_map,
        "name_map": name_map,
        "driver_colors": driver_colors,
        "headshot_map": headshot_map,
        "lap_lookup": _build_lap_lookup(laps),
        "position_lookup": _build_position_lookup(laps),
        "track_status_lookup": _build_track_status_lookup(session),
        "compound_lookup": compound_lookup,
        "cumtime_lookup": _build_cumtime_lookup(laps),
        "lap_window_lookup": _build_lap_window_lookup(laps),
        "default_lap_time": default_lap_time,
        "retired_drivers": retired_drivers,
        "track_x": track_x,
        "track_y": track_y,
        "corner_data": corner_data,
        "drs_zones": drs_zones,
        "sector_markers": sector_markers,
        "weather_timeline": weather_timeline,
        "sector_lookup": sector_lookup,
        "pit_events": pit_events,
        "rc_messages": rc_messages,
        "x_range": [float(x_arr.min()) - pad, float(x_arr.max()) + pad],
        "y_range": [float(y_arr.min()) - pad, float(y_arr.max()) + pad],
        "total_laps": int(laps["LapNumber"].max()) if not laps.empty else 0,
    }

    logger.info("Replay ready: {} frames, {} drivers, {} track pts",
                total_frames, len(driver_map), len(track_x))
    return meta


def _safe_float(v) -> float:
    if np.isnan(v):
        return 0.0
    return round(float(v), 1)


def _safe_int(v) -> int:
    if np.isnan(v):
        return 0
    return int(round(float(v)))


# ── High-res track from telemetry ──────────────────────────────────

def _build_hires_track(session, rotation_deg: float, rot_cx: float, rot_cy: float) -> tuple[list, list]:
    """Use the fastest lap's telemetry X/Y for a high-res circuit outline."""
    try:
        fastest = session.laps.pick_fastest()
        tel = fastest.get_telemetry()
        if tel.empty or "X" not in tel.columns or "Y" not in tel.columns:
            return [], []

        x = tel["X"].values.astype(float)
        y = tel["Y"].values.astype(float)

        if rotation_deg != 0:
            x, y = _rotate_arrays(x, y, rotation_deg, rot_cx, rot_cy)

        # Downsample to ~600 points for smooth but fast rendering
        step = max(1, len(x) // 600)
        return x[::step].tolist(), y[::step].tolist()
    except Exception as e:
        logger.warning("Failed to build hi-res track: {}", e)
        return [], []


def _build_fallback_track(pos_data, driver_map, laps, race_start, race_end, rotation_deg, rot_cx, rot_cy):
    """Fallback: use raw position data from first driver."""
    first_code = list(driver_map.values())[0] if driver_map else None
    if not first_code:
        return [], []
    first_num = [k for k, v in driver_map.items() if v == first_code][0]
    if first_num not in pos_data:
        return [], []

    pos = pos_data[first_num].copy()
    pos["SessionTimeS"] = _td_to_secs(pos["SessionTime"])
    pos = pos.sort_values("SessionTimeS").dropna(subset=["SessionTimeS", "X", "Y"])
    lap_dur = (race_end - race_start) / max(1, laps["LapNumber"].max())
    n = int(lap_dur * 4)
    ox = pos["X"].values[:n].copy().astype(float)
    oy = pos["Y"].values[:n].copy().astype(float)
    if rotation_deg != 0:
        ox, oy = _rotate_arrays(ox, oy, rotation_deg, rot_cx, rot_cy)
    return ox.tolist(), oy.tolist()


# ── Lookup builders ──────────────────────────────────────────────────

def _build_lap_lookup(laps: pd.DataFrame) -> dict[str, list[tuple[float, int]]]:
    lookup: dict[str, list[tuple[float, int]]] = {}
    for driver in laps["Driver"].unique():
        d = laps[laps["Driver"] == driver].sort_values("LapNumber")
        entries = []
        for _, row in d.iterrows():
            t = _to_float(row["Time"])
            if t is not None:
                entries.append((t, int(row["LapNumber"])))
        lookup[str(driver)] = entries
    return lookup


def _build_position_lookup(laps: pd.DataFrame) -> dict[str, list[tuple[float, int]]]:
    lookup: dict[str, list[tuple[float, int]]] = {}
    for driver in laps["Driver"].unique():
        d = laps[laps["Driver"] == driver].sort_values("LapNumber")
        entries = []
        for _, row in d.iterrows():
            t = _to_float(row["Time"])
            pos = row["Position"]
            if t is not None and pd.notna(pos):
                entries.append((t, int(pos)))
        lookup[str(driver)] = entries
    return lookup


def _build_compound_lookup(laps: pd.DataFrame) -> dict[str, list[tuple[float, str, int]]]:
    """driver → list of (session_time, compound, tyre_life) sorted by time."""
    lookup: dict[str, list[tuple[float, str, int]]] = {}
    for driver in laps["Driver"].unique():
        d = laps[laps["Driver"] == driver].sort_values("LapNumber")
        entries = []
        for _, row in d.iterrows():
            t = _to_float(row["Time"])
            compound = str(row.get("Compound", "UNKNOWN"))
            life = int(row["TyreLife"]) if pd.notna(row.get("TyreLife")) else 0
            if t is not None:
                entries.append((t, compound, life))
        lookup[str(driver)] = entries
    return lookup


def _build_cumtime_lookup(laps: pd.DataFrame) -> dict[str, list[tuple[int, float]]]:
    """driver → list of (lap_number, cumulative_session_time) for gap calculation."""
    lookup: dict[str, list[tuple[int, float]]] = {}
    for driver in laps["Driver"].unique():
        d = laps[laps["Driver"] == driver].sort_values("LapNumber")
        entries = []
        for _, row in d.iterrows():
            t = _to_float(row["Time"])
            if t is not None:
                entries.append((int(row["LapNumber"]), t))
        lookup[str(driver)] = entries
    return lookup


def _build_lap_window_lookup(laps: pd.DataFrame) -> dict[str, list[tuple[float, float | None, int, float | None]]]:
    """driver -> list of (lap_start_s, lap_end_s, lap_number, lap_duration_s)."""
    lookup: dict[str, list[tuple[float, float | None, int, float | None]]] = {}
    for driver in laps["Driver"].unique():
        d = laps[laps["Driver"] == driver].sort_values("LapNumber")
        entries: list[tuple[float, float | None, int, float | None]] = []
        for _, row in d.iterrows():
            lap_num = int(row["LapNumber"])
            start_s = _to_float(row.get("LapStartTime"))
            end_s = _to_float(row.get("Time"))
            lap_time_s = _to_float(row.get("LapTime"))
            if start_s is None and end_s is not None and lap_time_s is not None:
                start_s = end_s - lap_time_s
            if start_s is None:
                continue
            lap_duration_s = None
            if end_s is not None and end_s > start_s:
                lap_duration_s = end_s - start_s
            elif lap_time_s is not None and lap_time_s > 0:
                lap_duration_s = lap_time_s
            entries.append((start_s, end_s, lap_num, lap_duration_s))
        lookup[str(driver)] = entries
    return lookup


def _build_drs_zones(session, rotation_deg: float, rot_cx: float, rot_cy: float) -> list[dict]:
    """Extract DRS zones from the lap with most DRS usage."""
    try:
        best_tel = None
        best_count = 0

        # Try fastest lap first, then scan a few laps for DRS data
        candidates = []
        try:
            candidates.append(session.laps.pick_fastest())
        except Exception:
            pass
        # Also check some mid-race laps from the leader
        leader_laps = session.laps.pick_drivers(
            str(session.results.iloc[0]["Abbreviation"])
        ).sort_values("LapNumber")
        for _, lap in leader_laps.iloc[len(leader_laps)//3:len(leader_laps)//3+10].iterrows():
            candidates.append(lap)

        for lap in candidates:
            try:
                tel = lap.get_telemetry()
                if "DRS" not in tel.columns:
                    continue
                n = int((pd.to_numeric(tel["DRS"], errors="coerce") >= 10).sum())
                if n > best_count:
                    best_count = n
                    best_tel = tel
            except Exception:
                continue

        if best_tel is None or best_count < 10:
            return []

        x = best_tel["X"].values.astype(float)
        y = best_tel["Y"].values.astype(float)
        drs = pd.to_numeric(best_tel["DRS"], errors="coerce").values

        if rotation_deg != 0:
            x, y = _rotate_arrays(x, y, rotation_deg, rot_cx, rot_cy)

        zones: list[dict] = []
        in_zone = False
        zone_x: list[float] = []
        zone_y: list[float] = []
        for i in range(len(drs)):
            if drs[i] >= 10 and not np.isnan(x[i]):
                if not in_zone:
                    in_zone = True
                    zone_x, zone_y = [], []
                zone_x.append(float(x[i]))
                zone_y.append(float(y[i]))
            else:
                if in_zone and len(zone_x) > 5:
                    step = max(1, len(zone_x) // 30)
                    zones.append({"x": zone_x[::step], "y": zone_y[::step]})
                in_zone = False
        if in_zone and len(zone_x) > 5:
            step = max(1, len(zone_x) // 30)
            zones.append({"x": zone_x[::step], "y": zone_y[::step]})
        logger.info("DRS zones found: {} zones ({} total pts)", len(zones), best_count)
        return zones
    except Exception as e:
        logger.warning("Failed to build DRS zones: {}", e)
        return []


def _build_sector_markers(session, rotation_deg: float, rot_cx: float, rot_cy: float) -> list[dict]:
    """Extract sector boundary markers (S1/S2/S3) on the track map."""
    try:
        fastest = session.laps.pick_fastest()
        s1 = _to_float(fastest.get("Sector1Time"))
        s2 = _to_float(fastest.get("Sector2Time"))
        s3 = _to_float(fastest.get("Sector3Time"))
        if s1 is None or s2 is None or s3 is None:
            return []

        total = s1 + s2 + s3
        if total <= 0:
            return []

        tel = fastest.get_telemetry()
        if tel is None or tel.empty or "X" not in tel.columns or "Y" not in tel.columns:
            return []

        x = pd.to_numeric(tel["X"], errors="coerce").to_numpy(dtype=float)
        y = pd.to_numeric(tel["Y"], errors="coerce").to_numpy(dtype=float)
        valid = np.isfinite(x) & np.isfinite(y)
        if not valid.any():
            return []
        x = x[valid]
        y = y[valid]

        if "Time" in tel.columns:
            raw_t = tel.loc[valid, "Time"]
            t = pd.to_numeric(_td_to_secs(raw_t), errors="coerce").to_numpy(dtype=float)
        else:
            t = np.array([])

        if t.size != x.size or not np.isfinite(t).any():
            t = np.linspace(0.0, total, num=x.size)
        else:
            # FastF1 telemetry Time is typically session-relative. Convert to lap-relative
            # so sector boundaries match Sector1/2/3 durations on the selected lap.
            first_valid = t[np.isfinite(t)][0]
            t = t - first_valid

        if rotation_deg != 0:
            x, y = _rotate_arrays(x, y, rotation_deg, rot_cx, rot_cy)

        targets = [
            ("S1", s1),
            ("S2", s1 + s2),
            ("S3", s1 + s2 + s3),
        ]
        markers: list[dict] = []
        for label, target in targets:
            idx = int(np.nanargmin(np.abs(t - target)))
            markers.append({
                "label": label,
                "x": float(x[idx]),
                "y": float(y[idx]),
            })
        return markers
    except Exception as e:
        logger.warning("Failed to build sector markers: {}", e)
        return []


def _build_weather_timeline(session, race_start: float) -> list[dict]:
    """Build weather snapshots indexed by session time."""
    w = session.weather_data
    if w is None or w.empty:
        return []
    entries = []
    for _, row in w.iterrows():
        t = _to_float(row["Time"])
        if t is None or t < race_start - 300:
            continue
        entries.append({
            "t": round(t - race_start, 1),
            "airTemp": round(float(row.get("AirTemp", 0)), 1),
            "trackTemp": round(float(row.get("TrackTemp", 0)), 1),
            "humidity": round(float(row.get("Humidity", 0)), 0),
            "rainfall": bool(row.get("Rainfall", False)),
            "windSpeed": round(float(row.get("WindSpeed", 0)), 1),
            "windDir": round(float(row.get("WindDirection", 0)), 0),
        })
    return entries


def _build_sector_lookup(laps: pd.DataFrame) -> dict[str, dict[int, dict]]:
    """driver → {lap_number: {s1, s2, s3, pb}}"""
    lookup: dict[str, dict[int, dict]] = {}
    best_s1, best_s2, best_s3 = float("inf"), float("inf"), float("inf")

    for _, row in laps.sort_values(["LapNumber"]).iterrows():
        driver = str(row["Driver"])
        lap_num = int(row["LapNumber"])
        s1 = _to_float(row.get("Sector1Time"))
        s2 = _to_float(row.get("Sector2Time"))
        s3 = _to_float(row.get("Sector3Time"))
        if s1 is not None and s1 < best_s1:
            best_s1 = s1
        if s2 is not None and s2 < best_s2:
            best_s2 = s2
        if s3 is not None and s3 < best_s3:
            best_s3 = s3
        if driver not in lookup:
            lookup[driver] = {}
        lap_time = _to_float(row.get("LapTime"))
        lookup[driver][lap_num] = {
            "s1": round(s1, 3) if s1 else None,
            "s2": round(s2, 3) if s2 else None,
            "s3": round(s3, 3) if s3 else None,
            "pb": bool(row.get("IsPersonalBest", False)),
            "lapTime": round(lap_time, 3) if lap_time else None,
            "speedI1": float(row["SpeedI1"]) if pd.notna(row.get("SpeedI1")) else None,
            "speedI2": float(row["SpeedI2"]) if pd.notna(row.get("SpeedI2")) else None,
            "speedFL": float(row["SpeedFL"]) if pd.notna(row.get("SpeedFL")) else None,
            "speedST": float(row["SpeedST"]) if pd.notna(row.get("SpeedST")) else None,
            "stint": int(row["Stint"]) if pd.notna(row.get("Stint")) else None,
            "freshTyre": bool(row.get("FreshTyre", False)) if pd.notna(row.get("FreshTyre")) else None,
        }

    # Tag session-best sectors
    for driver_laps in lookup.values():
        for lap_data in driver_laps.values():
            lap_data["s1_best"] = lap_data["s1"] is not None and abs(lap_data["s1"] - best_s1) < 0.01
            lap_data["s2_best"] = lap_data["s2"] is not None and abs(lap_data["s2"] - best_s2) < 0.01
            lap_data["s3_best"] = lap_data["s3"] is not None and abs(lap_data["s3"] - best_s3) < 0.01
    return lookup


def _build_pit_events(laps: pd.DataFrame) -> dict[str, list[dict]]:
    """driver → list of {lap, in_time, out_time}"""
    pit_laps = laps[laps["PitInTime"].notna() | laps["PitOutTime"].notna()]
    result: dict[str, list[dict]] = {}
    for _, row in pit_laps.iterrows():
        driver = str(row["Driver"])
        if driver not in result:
            result[driver] = []
        pit_in = _to_float(row.get("PitInTime"))
        pit_out = _to_float(row.get("PitOutTime"))
        result[driver].append({
            "lap": int(row["LapNumber"]),
            "in_t": pit_in,
            "out_t": pit_out,
        })
    return result


def _build_race_control(session, race_start: float) -> list[dict]:
    """Race control messages with elapsed time."""
    rcm = session.race_control_messages
    if rcm is None or rcm.empty:
        return []

    session_start = session.t0_date
    entries = []
    for _, row in rcm.iterrows():
        raw_time = row["Time"]
        if pd.isna(raw_time):
            continue
        if isinstance(raw_time, pd.Timedelta):
            t = raw_time.total_seconds()
        elif hasattr(raw_time, "timestamp"):
            t = (raw_time - session_start).total_seconds()
        else:
            continue
        entries.append({
            "t": round(t - race_start, 1),
            "cat": str(row.get("Category", "")),
            "msg": str(row.get("Message", "")),
            "flag": str(row.get("Flag", "")) if pd.notna(row.get("Flag")) else "",
            "lap": int(row["Lap"]) if pd.notna(row.get("Lap")) else 0,
        })
    return sorted(entries, key=lambda x: x["t"])


def _build_track_status_lookup(session) -> list[tuple[float, str, str]]:
    ts = session.track_status
    if ts is None or ts.empty:
        return []
    status_names = {
        "1": "Green", "2": "Yellow", "4": "Safety Car",
        "5": "Red Flag", "6": "VSC", "7": "VSC Ending",
    }
    entries = []
    for _, row in ts.iterrows():
        t = _to_float(row["Time"])
        if t is None:
            continue
        code = str(row["Status"])
        name = status_names.get(code, code)
        entries.append((t, code, name))
    return sorted(entries)


# ── Query helpers ────────────────────────────────────────────────────

def get_current_lap(driver: str, session_time: float, lap_lookup: dict) -> int:
    entries = lap_lookup.get(driver, [])
    lap = 0
    for t, lap_num in entries:
        if session_time >= t:
            lap = lap_num
        else:
            break
    return lap if lap > 0 else 1


def get_current_position(driver: str, session_time: float, pos_lookup: dict) -> int | None:
    entries = pos_lookup.get(driver, [])
    pos = None
    for t, p in entries:
        if session_time >= t:
            pos = p
        else:
            break
    return pos


def get_current_compound(driver: str, session_time: float, compound_lookup: dict) -> tuple[str, int]:
    entries = compound_lookup.get(driver, [])
    compound, life = "UNKNOWN", 0
    for t, c, l in entries:
        if session_time >= t:
            compound, life = c, l
        else:
            break
    return compound, life


def get_current_track_status(session_time: float, ts_lookup: list) -> tuple[str, str]:
    code, name = "1", "Green"
    for t, c, n in ts_lookup:
        if session_time >= t:
            code, name = c, n
        else:
            break
    return code, name


def get_standings_at_time(
    session_time: float,
    drivers: list[str],
    pos_lookup: dict,
    lap_lookup: dict,
    team_map: dict,
    compound_lookup: dict | None = None,
    frame_drivers: list[dict] | None = None,
    cumtime_lookup: dict | None = None,
    retired_drivers: dict | None = None,
    lap_window_lookup: dict | None = None,
    default_lap_time: float | None = None,
) -> list[dict]:
    """Build standings with compound, speed, gap-to-leader and interval."""
    standings = []
    speed_map = {}
    if frame_drivers:
        speed_map = {d["driver"]: d for d in frame_drivers}
    retired = retired_drivers or {}

    base_lap_time = (
        float(default_lap_time)
        if default_lap_time is not None and np.isfinite(default_lap_time) and default_lap_time > 1
        else 90.0
    )

    def _live_progress(driver: str, lap_fallback: int) -> tuple[float, float]:
        """Return race progress in laps (continuous) and lap-time hint in seconds."""
        race_progress = max(0.0, float(lap_fallback - 1))
        lap_time_hint = base_lap_time
        entries = (lap_window_lookup or {}).get(driver, [])
        if not entries:
            return race_progress, lap_time_hint

        for start_s, end_s, lap_num, lap_duration_s in entries:
            if lap_duration_s is not None and lap_duration_s > 1:
                lap_time_hint = lap_duration_s
            if session_time < start_s:
                break

            if end_s is not None and session_time > end_s:
                race_progress = max(race_progress, float(lap_num))
                continue

            duration = lap_duration_s if lap_duration_s is not None and lap_duration_s > 1 else lap_time_hint
            if duration <= 0:
                duration = base_lap_time
            frac = np.clip((session_time - start_s) / duration, 0.0, 0.999)
            race_progress = max(race_progress, float(lap_num - 1) + float(frac))
            return race_progress, lap_time_hint

        # Past all known windows: hold at completed lap count.
        last = entries[-1]
        race_progress = max(race_progress, float(last[2]))
        if last[3] is not None and last[3] > 1:
            lap_time_hint = last[3]
        return race_progress, lap_time_hint

    for driver in drivers:
        pos = get_current_position(driver, session_time, pos_lookup)
        lap = get_current_lap(driver, session_time, lap_lookup)
        compound, tyre_life = ("", 0)
        if compound_lookup:
            compound, tyre_life = get_current_compound(driver, session_time, compound_lookup)

        drv_data = speed_map.get(driver, {})

        last_known_time = None
        if cumtime_lookup:
            entries = cumtime_lookup.get(driver, [])
            if entries:
                last_known_time = entries[-1][1]
        is_retired = (driver in retired
                      and last_known_time is not None
                      and session_time > last_known_time + 120)

        cum_time = None
        if cumtime_lookup:
            for lap_num, t in reversed(cumtime_lookup.get(driver, [])):
                if t <= session_time:
                    cum_time = t
                    break

        race_progress, lap_time_hint = _live_progress(driver, lap)

        standings.append({
            "driver": driver,
            "position": pos,
            "lap": lap,
            "team": team_map.get(driver, ""),
            "compound": compound,
            "tyre_life": tyre_life,
            "speed": drv_data.get("speed", 0),
            "cum_time": cum_time,
            "retired": is_retired,
            "race_progress": race_progress,
            "lap_time_hint": lap_time_hint,
        })

    # get_current_lap() can stick at 1 when lap_lookup is sparse; race_progress from
    # lap_window_lookup is authoritative for ordering — mirror it into integer lap so
    # clients (e.g. replay lap intelligence min-lap gate) stay consistent with the leader.
    for s in standings:
        rp = float(s["race_progress"])
        if np.isfinite(rp):
            derived_lap = int(np.floor(rp)) + 1
            if derived_lap > 0:
                s["lap"] = max(int(s["lap"]), derived_lap)

    standings.sort(key=lambda x: (x["retired"], -x["race_progress"], x["position"] is None, x["position"] or 99))
    for idx, s in enumerate(standings):
        s["position"] = idx + 1

    # Compute gaps
    leader = standings[0] if standings else None
    leader_lap = leader["lap"] if leader else 0
    leader_progress = leader["race_progress"] if leader else 0.0
    leader_lap_time = leader["lap_time_hint"] if leader else base_lap_time
    prev_progress = leader_progress
    prev_lap_time = leader_lap_time

    for i, s in enumerate(standings):
        if i == 0 or s["position"] is None:
            s["gap"] = ""
            s["interval"] = ""
        elif s["lap"] < leader_lap and leader_progress - s["race_progress"] >= 0.98:
            diff = max(1, int(np.floor((leader_progress - s["race_progress"]) + 1e-6)))
            s["gap"] = f"+{diff} LAP{'S' if diff > 1 else ''}"
            s["interval"] = s["gap"]
        else:
            leader_delta_laps = max(0.0, leader_progress - s["race_progress"])
            gap_ref_lap = (leader_lap_time + s["lap_time_hint"]) * 0.5
            if not np.isfinite(gap_ref_lap) or gap_ref_lap <= 1:
                gap_ref_lap = base_lap_time
            gap_secs = leader_delta_laps * gap_ref_lap
            s["gap"] = f"+{gap_secs:.1f}s" if gap_secs > 0.05 else ""

            interval_delta_laps = max(0.0, prev_progress - s["race_progress"])
            interval_ref_lap = (prev_lap_time + s["lap_time_hint"]) * 0.5
            if not np.isfinite(interval_ref_lap) or interval_ref_lap <= 1:
                interval_ref_lap = base_lap_time
            interval_secs = interval_delta_laps * interval_ref_lap
            s["interval"] = f"+{interval_secs:.1f}s" if interval_secs > 0.05 else ""

        prev_progress = s["race_progress"]
        prev_lap_time = s["lap_time_hint"]

    for s in standings:
        del s["cum_time"]
        del s["race_progress"]
        del s["lap_time_hint"]

    return standings
