"""Export per-race SVG track paths for RaceSelector cards.

Usage:
  python3 scripts/export_track_shapes.py --year 2024
  python3 scripts/export_track_shapes.py --year 2025 --rounds 6 7 8

Output:
  frontend/public/track-shapes/<year>.json
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Iterable

import fastf1
import numpy as np
import pandas as pd


def _normalize_track(x: np.ndarray, y: np.ndarray, pad: float = 14.0) -> tuple[np.ndarray, np.ndarray]:
    """Normalize X/Y arrays into a 0..100 card viewport preserving aspect ratio."""
    x = x.astype(float)
    y = y.astype(float)
    x = x[np.isfinite(x)]
    y = y[np.isfinite(y)]
    if x.size < 4 or y.size < 4:
        raise ValueError("Not enough finite points to build track path")

    n = min(x.size, y.size)
    x = x[:n]
    y = y[:n]

    x_min, x_max = float(np.min(x)), float(np.max(x))
    y_min, y_max = float(np.min(y)), float(np.max(y))
    w = max(1e-6, x_max - x_min)
    h = max(1e-6, y_max - y_min)
    scale = min((100.0 - 2 * pad) / w, (100.0 - 2 * pad) / h)

    x_n = (x - x_min) * scale
    y_n = (y - y_min) * scale

    x_off = (100.0 - np.max(x_n)) * 0.5
    y_off = (100.0 - np.max(y_n)) * 0.5
    x_n = x_n + x_off
    y_n = y_n + y_off

    # SVG Y axis points down; invert for card rendering consistency.
    y_n = 100.0 - y_n
    return x_n, y_n


def _downsample_path(x: np.ndarray, y: np.ndarray, target_points: int = 180) -> tuple[np.ndarray, np.ndarray]:
    n = min(x.size, y.size)
    if n <= target_points:
        return x[:n], y[:n]
    step = max(1, n // target_points)
    return x[::step], y[::step]


def _to_svg_path(x: np.ndarray, y: np.ndarray) -> str:
    n = min(x.size, y.size)
    if n < 2:
        raise ValueError("Need at least 2 points for SVG path")

    parts: list[str] = [f"M{float(x[0]):.1f} {float(y[0]):.1f}"]
    prev_x = float(x[0])
    prev_y = float(y[0])
    for i in range(1, n):
        xi = float(x[i])
        yi = float(y[i])
        if abs(xi - prev_x) < 0.15 and abs(yi - prev_y) < 0.15:
            continue
        parts.append(f"L{xi:.1f} {yi:.1f}")
        prev_x = xi
        prev_y = yi
    return " ".join(parts)


def _iter_rounds(schedule: pd.DataFrame, rounds_filter: set[int] | None) -> Iterable[tuple[int, pd.Series]]:
    for _, row in schedule.iterrows():
        rnd = int(row["RoundNumber"])
        if rnd == 0:
            continue
        if rounds_filter and rnd not in rounds_filter:
            continue
        yield rnd, row


def _extract_track_xy_from_session(session) -> tuple[np.ndarray, np.ndarray] | None:
    """Return one valid telemetry X/Y trace for the session.

    We prefer fastest lap, then fall back to quicklaps/full laps to handle
    historical sessions where a specific driver lap may miss pos_data.
    """
    lap_candidates = []
    try:
        fastest = session.laps.pick_fastest()
        if fastest is not None and not fastest.empty:
            lap_candidates.append(fastest)
    except Exception:
        pass

    try:
        quick = session.laps.pick_quicklaps()
        if quick is not None and not quick.empty:
            lap_candidates.extend([lap for _, lap in quick.head(25).iterrows()])
    except Exception:
        pass

    if not lap_candidates:
        lap_candidates.extend([lap for _, lap in session.laps.head(40).iterrows()])

    for lap in lap_candidates:
        try:
            tel = lap.get_telemetry()
        except Exception:
            continue
        if tel is None or tel.empty or "X" not in tel.columns or "Y" not in tel.columns:
            continue
        x = pd.to_numeric(tel["X"], errors="coerce").to_numpy()
        y = pd.to_numeric(tel["Y"], errors="coerce").to_numpy()
        finite = np.isfinite(x) & np.isfinite(y)
        x = x[finite]
        y = y[finite]
        if x.size >= 8 and y.size >= 8:
            return x, y
    return None


def export_track_shapes(year: int, rounds: list[int] | None, output_path: Path) -> None:
    cache_dir = Path("data/.fastf1_cache")
    cache_dir.mkdir(parents=True, exist_ok=True)
    fastf1.Cache.enable_cache(str(cache_dir))

    schedule = fastf1.get_event_schedule(year)
    rounds_filter = set(rounds) if rounds else None

    out_rounds: dict[str, str] = {}
    out_meta: dict[str, dict[str, str]] = {}

    for rnd, row in _iter_rounds(schedule, rounds_filter):
        print(f"[{year} R{rnd:02d}] Loading session...")
        session = fastf1.get_session(year, rnd, "R")
        # Full load is the most robust way to guarantee telemetry access.
        session.load()
        xy = _extract_track_xy_from_session(session)
        if xy is None:
            print(f"  - skipped: no X/Y telemetry")
            continue

        x, y = xy
        if x.size < 8:
            print(f"  - skipped: not enough points")
            continue

        x_n, y_n = _normalize_track(x, y)
        x_s, y_s = _downsample_path(x_n, y_n, target_points=190)
        path = _to_svg_path(x_s, y_s)
        out_rounds[str(rnd)] = path
        out_meta[str(rnd)] = {
            "event": str(row.get("EventName", "")),
            "country": str(row.get("Country", "")),
            "location": str(row.get("Location", "")),
        }
        print(f"  - exported {x_s.size} points")

    payload = {
        "year": year,
        "rounds": out_rounds,
        "meta": out_meta,
    }
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(json.dumps(payload, ensure_ascii=True, indent=2), encoding="utf-8")
    print(f"Saved {len(out_rounds)} track shapes -> {output_path}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Export local F1 track shapes for RaceSelector cards.")
    parser.add_argument("--year", type=int, required=True, help="Season year, e.g. 2024")
    parser.add_argument("--rounds", type=int, nargs="*", default=None, help="Optional round numbers to export")
    parser.add_argument(
        "--out",
        type=str,
        default=None,
        help="Output JSON path (default: frontend/public/track-shapes/<year>.json)",
    )
    args = parser.parse_args()

    out = Path(args.out) if args.out else Path(f"frontend/public/track-shapes/{args.year}.json")
    export_track_shapes(args.year, args.rounds, out)


if __name__ == "__main__":
    main()
