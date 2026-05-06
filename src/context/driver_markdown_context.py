"""Helpers to load exported markdown context for prompts."""

from __future__ import annotations

import re
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

import pandas as pd

from src.race_state import _format_lap_time, _td_to_seconds
from src.utils.config import get_settings


def _slug(text: str) -> str:
    raw = re.sub(r"[^a-zA-Z0-9]+", "-", text.strip().lower()).strip("-")
    return raw or "race"


def _extract_lap_hints(query_text: str | None, max_lap: int | None = None) -> list[int]:
    if not query_text:
        return []
    text = query_text.lower()
    laps: set[int] = set()

    for start_str, end_str in re.findall(r"laps?\s*(\d{1,3})\s*[-to]+\s*(\d{1,3})", text):
        start = int(start_str)
        end = int(end_str)
        lo, hi = (start, end) if start <= end else (end, start)
        for lap in range(lo, hi + 1):
            laps.add(lap)

    for lap_str in re.findall(r"\bl(?:ap)?\s*[-:]?\s*(\d{1,3})\b", text):
        laps.add(int(lap_str))

    out = sorted(laps)
    if max_lap is not None:
        out = [lap for lap in out if 1 <= lap <= max_lap]
    return out


def _resolve_lap_markdown_path(race_dir: Path, lap_n: int) -> Path | None:
    """Return `laps/lap-NNN.md` or `laps/lap-N.md` if it exists."""
    laps_dir = race_dir / "laps"
    candidates = [laps_dir / f"lap-{lap_n:03d}.md", laps_dir / f"lap-{lap_n}.md"]
    return next((p for p in candidates if p.exists()), None)


def _split_md_table_row(line: str) -> list[str]:
    """Split a markdown pipe table row into cell strings (no outer pipes)."""
    s = line.strip()
    if s.startswith("|"):
        s = s[1:]
    if s.endswith("|"):
        s = s[:-1]
    return [c.strip() for c in s.split("|")]


def parse_driver_features_kv(header_line: str, data_line: str) -> dict[str, str]:
    """Map DRIVER_FEATURES column headers to one data row."""
    keys = _split_md_table_row(header_line)
    vals = _split_md_table_row(data_line)
    n = min(len(keys), len(vals))
    return {keys[i]: vals[i] for i in range(n) if keys[i]}


def _driver_features_section_lines(raw: str) -> tuple[list[str] | None, str | None]:
    """Return lines inside DRIVER_FEATURES section (without the heading), or error."""
    marker = "## [DRIVER_FEATURES]"
    if marker not in raw:
        return None, "driver_features_section_missing"
    section = raw.split(marker, 1)[1]
    next_h = re.search(r"\n## \[", section)
    if next_h:
        section = section[: next_h.start()]
    lines = [ln.rstrip() for ln in section.strip().splitlines()]
    return lines, None


def _find_driver_feature_row_lines(
    lines: list[str], codes: list[str]
) -> tuple[int | None, dict[str, str], str | None]:
    """Locate table header index and data row line per driver code (upper)."""
    header_i: int | None = None
    for i, line in enumerate(lines):
        if "| Driver |" in line and line.strip().startswith("|"):
            header_i = i
            break
    if header_i is None:
        return None, {}, "driver_features_table_header_not_found"

    scan_from = header_i + 1
    if scan_from < len(lines):
        sep_cand = lines[scan_from].strip()
        if sep_cand.startswith("|") and "---" in sep_cand:
            scan_from += 1

    row_map: dict[str, str] = {}
    want = [c.strip().upper() for c in codes if c.strip()]
    for code in want:
        row_pat = re.compile(rf"^\|\s*{re.escape(code)}\s*\|")
        for line in lines[scan_from:]:
            stripped = line.strip()
            if not stripped.startswith("|"):
                continue
            if row_pat.match(stripped):
                row_map[code] = line
                break

    return header_i, row_map, None


def _build_subset_driver_features_markdown(lines: list[str], header_i: int, row_map: dict[str, str], codes_order: list[str]) -> str:
    marker = "## [DRIVER_FEATURES]"
    parts: list[str] = [marker, "", lines[header_i]]
    if header_i + 1 < len(lines):
        sep_cand = lines[header_i + 1].strip()
        if sep_cand.startswith("|") and "---" in sep_cand:
            parts.append(lines[header_i + 1])
    for code in codes_order:
        if code in row_map:
            parts.append(row_map[code])
    return "\n".join(parts)


def _extract_focused_driver_features_row(raw: str, driver_code: str) -> tuple[str | None, str | None]:
    """From lap markdown, keep DRIVER_FEATURES header + separator + row for ``driver_code`` only."""
    lines, err = _driver_features_section_lines(raw)
    if err or lines is None:
        return None, err or "driver_features_section_missing"

    header_i, row_map, err2 = _find_driver_feature_row_lines(lines, [driver_code])
    if err2:
        return None, err2
    code = driver_code.strip().upper()
    if code not in row_map:
        return None, f"driver_row_not_found:{code}"

    text = _build_subset_driver_features_markdown(lines, header_i, row_map, [code])
    return text, None


def load_engineer_lap_context_for_prompt(
    race_state: Any,
    lap: int,
    focused_code: str,
    rival_codes: list[str] | None = None,
) -> dict[str, Any]:
    """Load lap file: DRIVER_FEATURES table with focused driver + up to two rival rows (same header).

    Rival rows are optional; missing rival lines are skipped without failing.
    """
    race_dir = _resolve_race_export_dir(race_state)
    if race_dir is None:
        return {"loaded": False, "reason": "race_export_dir_not_found"}

    lap_n = int(lap)
    path = _resolve_lap_markdown_path(race_dir, lap_n)
    if path is None:
        return {"loaded": False, "reason": "lap_file_not_found", "lap": lap_n}

    try:
        raw = path.read_text(encoding="utf-8")
    except Exception as exc:
        return {
            "loaded": False,
            "reason": f"read_error:{type(exc).__name__}",
            "path": str(path),
            "lap": lap_n,
        }

    focused_u = focused_code.strip().upper()
    order: list[str] = [focused_u]
    for c in rival_codes or []:
        u = str(c).strip().upper()
        if u and u not in order:
            order.append(u)
        if len(order) >= 3:
            break

    lines, sec_err = _driver_features_section_lines(raw)
    if sec_err or lines is None:
        return {
            "loaded": False,
            "reason": sec_err or "driver_features_section_missing",
            "path": str(path),
            "lap": lap_n,
        }

    header_i, row_map, err = _find_driver_feature_row_lines(lines, order)
    if err:
        return {"loaded": False, "reason": err, "path": str(path), "lap": lap_n}
    if header_i is None or focused_u not in row_map:
        return {
            "loaded": False,
            "reason": f"driver_row_not_found:{focused_u}",
            "path": str(path),
            "lap": lap_n,
        }

    table_md = _build_subset_driver_features_markdown(lines, header_i, row_map, order)
    header_line = lines[header_i]
    focused_features = parse_driver_features_kv(header_line, row_map[focused_u])

    title_line = ""
    first = raw.strip().splitlines()[0] if raw.strip() else ""
    if first.startswith("#"):
        title_line = first.strip() + "\n\n"

    rivals_included = [c for c in order if c != focused_u and c in row_map]
    content = (
        f"[Lap feature store — DRIVER_FEATURES lap {lap_n}]\n"
        f"source={path}\n"
        f"rows={focused_u}"
        + (f", rivals={','.join(rivals_included)}" if rivals_included else "")
        + "\n\n"
        f"{title_line}{table_md}"
    )

    return {
        "loaded": True,
        "lap": lap_n,
        "driver_code": focused_u,
        "path": str(path),
        "markdown": content,
        "focused_features": focused_features,
        "rows_included": [c for c in order if c in row_map],
    }


def load_focused_driver_features_row_for_prompt(
    race_state: Any,
    lap: int,
    driver_code: str,
) -> dict[str, Any]:
    """Backward-compatible alias: focused row only (no rival rows)."""
    out = load_engineer_lap_context_for_prompt(race_state, lap, driver_code, None)
    if out.get("loaded"):
        out["content"] = out["markdown"]
    return out


def _resolve_race_export_dir(race_state: Any) -> Path | None:
    export_dir = getattr(race_state, "feature_store_export_dir", None)
    if export_dir:
        path = Path(export_dir)
        if path.exists():
            return path

    settings = get_settings()
    output_dir = settings.get("features", {}).get("lap_store_export", {}).get(
        "output_dir",
        "data/lap_feature_store",
    )
    race_slug = (
        f"{race_state.year}-r{int(race_state.round_number):02d}-{_slug(str(race_state.event_name))}"
    )
    path = Path(output_dir).resolve() / race_slug
    if path.exists():
        return path
    return None


def load_driver_markdown_context(
    race_state: Any,
    driver_code: str | None,
    *,
    max_chars: int = 12000,
) -> dict[str, Any]:
    """Load driver markdown context from the exported lap feature store bundle."""
    if not driver_code:
        return {"loaded": False, "reason": "missing_driver_code"}

    race_dir = _resolve_race_export_dir(race_state)
    if race_dir is None:
        return {"loaded": False, "reason": "race_export_dir_not_found"}

    candidate = race_dir / "drivers" / f"{driver_code.upper()}.md"
    if not candidate.exists():
        return {
            "loaded": False,
            "reason": "driver_markdown_not_found",
            "path": str(candidate),
        }

    try:
        text = candidate.read_text(encoding="utf-8")
    except Exception as exc:
        return {
            "loaded": False,
            "reason": f"read_error:{type(exc).__name__}",
            "path": str(candidate),
        }

    truncated = False
    if len(text) > max_chars:
        truncated = True
        text = text[:max_chars].rstrip() + "\n...[truncated]"

    return {
        "loaded": True,
        "driver_code": driver_code.upper(),
        "path": str(candidate),
        "truncated": truncated,
        "content": text,
    }


def load_race_markdown_context(
    race_state: Any,
    *,
    driver_code: str | None = None,
    max_chars: int = 30000,
    include_lap_files: bool = True,
    lap_files_limit: int = 8,
    include_other_drivers_when_focused: bool = False,
    query_text: str | None = None,
    current_lap: int | None = None,
) -> dict[str, Any]:
    """Load markdown corpus for one focused driver (no README, no focused `*.index.md`).

    Full-grid / no-driver mode is not supported — avoids loading every driver file.
    """
    race_dir = _resolve_race_export_dir(race_state)
    if race_dir is None:
        return {"loaded": False, "reason": "race_export_dir_not_found"}

    code = (driver_code or "").strip().upper()
    if not code:
        return {"loaded": False, "reason": "driver_code_required", "path": str(race_dir)}

    # Temporal guard: when chat is anchored to a playhead lap, avoid injecting
    # full-race driver bundles that may contain future-lap summaries.
    # In that mode, rely on lap-*.md snapshots filtered to <= current_lap.
    temporal_lap_bound = int(current_lap) if current_lap is not None and current_lap > 0 else None

    files: list[Path] = []
    if temporal_lap_bound is None:
        drivers_dir = race_dir / "drivers"
        if drivers_dir.exists():
            focused = drivers_dir / f"{code}.md"
            if focused.exists():
                files.append(focused)
            for path in sorted(drivers_dir.glob("*.md")):
                if path.name.upper() == f"{code}.MD":
                    continue
                if path.name.lower().endswith(".index.md"):
                    continue
                if not include_other_drivers_when_focused:
                    continue
                files.append(path)

    if include_lap_files:
        laps_dir = race_dir / "laps"
        if laps_dir.exists():
            lap_files = sorted(laps_dir.glob("lap-*.md"))
            lap_map: dict[int, Path] = {}
            for path in lap_files:
                m = re.search(r"lap-(\d+)\.md$", path.name)
                if not m:
                    continue
                lap_map[int(m.group(1))] = path

            max_lap = getattr(race_state, "total_laps", None)
            max_allowed_lap = max_lap
            if temporal_lap_bound is not None:
                max_allowed_lap = (
                    min(max_lap, temporal_lap_bound) if max_lap is not None else temporal_lap_bound
                )

            target_laps = _extract_lap_hints(query_text, max_lap=max_allowed_lap)
            if temporal_lap_bound is not None:
                target_laps.append(temporal_lap_bound)
            selected_laps: list[int] = []
            for lap in target_laps:
                if lap in lap_map and lap not in selected_laps:
                    selected_laps.append(lap)

            recent_laps = sorted(
                lap for lap in lap_map.keys() if max_allowed_lap is None or lap <= max_allowed_lap
            )
            if lap_files_limit > 0:
                recent_laps = recent_laps[-lap_files_limit:]
            for lap in recent_laps:
                if lap not in selected_laps:
                    selected_laps.append(lap)

            files.extend([lap_map[lap] for lap in selected_laps if lap in lap_map])

    if not files:
        return {"loaded": False, "reason": "no_markdown_files_found", "path": str(race_dir)}

    ordered_files = list(dict.fromkeys(files))

    parts: list[str] = []
    sources: list[str] = []
    total = 0
    truncated = False
    for path in ordered_files:
        try:
            text = path.read_text(encoding="utf-8")
        except Exception:
            continue
        header = f"\n\n=== SOURCE: {path} ===\n"
        chunk = header + text
        if total + len(chunk) > max_chars:
            remaining = max_chars - total
            if remaining > 0:
                parts.append(chunk[:remaining].rstrip())
            truncated = True
            sources.append(str(path))
            break
        parts.append(chunk)
        sources.append(str(path))
        total += len(chunk)

    if not parts:
        return {"loaded": False, "reason": "read_error_all_files", "path": str(race_dir)}

    content = "".join(parts).lstrip()
    if truncated:
        content += "\n\n...[truncated]"
    return {
        "loaded": True,
        "driver_code": code,
        "path": str(race_dir),
        "sources": sources,
        "lap_files_included": [s for s in sources if "/laps/" in s.replace("\\", "/")],
        "selection_strategy": "ordered_full_laps",
        "target_laps": _extract_lap_hints(
            query_text,
            max_lap=(
                min(getattr(race_state, "total_laps", None), temporal_lap_bound)
                if temporal_lap_bound is not None and getattr(race_state, "total_laps", None) is not None
                else temporal_lap_bound or getattr(race_state, "total_laps", None)
            ),
        ),
        "truncated": truncated,
        "content": content,
    }


def load_lap_digest_for_prompt(
    race_state: Any,
    lap: int,
    *,
    max_chars: int = 5500,
) -> dict[str, Any]:
    """Load lap markdown digest (title, weather, etc.) without the full driver grid table."""
    race_dir = _resolve_race_export_dir(race_state)
    if race_dir is None:
        return {"loaded": False, "reason": "race_export_dir_not_found"}

    lap_n = int(lap)
    path = _resolve_lap_markdown_path(race_dir, lap_n)
    if path is None:
        return {"loaded": False, "reason": "lap_file_not_found", "lap": lap_n}

    try:
        raw = path.read_text(encoding="utf-8")
    except Exception as exc:
        return {
            "loaded": False,
            "reason": f"read_error:{type(exc).__name__}",
            "path": str(path),
        }

    marker = "\n## [DRIVER_FEATURES]"
    if marker in raw:
        text = raw.split(marker, 1)[0].rstrip()
    else:
        text = raw

    truncated = len(text) > max_chars
    if truncated:
        text = text[:max_chars].rstrip() + "\n...[truncated]"

    return {
        "loaded": True,
        "lap": lap_n,
        "path": str(path),
        "truncated": truncated,
        "content": text,
    }


def _remove_h2_section(text: str, section: str) -> str:
    """Drop a ``## [SECTION]`` block through the line before the next ``## [`` heading (if any)."""
    needle = f"## [{section}]"
    if needle not in text:
        return text
    before, rest = text.split(needle, 1)
    m = re.search(r"\n## \[[^\]]+\]", rest)
    tail = rest[m.start() :] if m else ""
    return f"{before.rstrip()}\n{tail.lstrip()}".strip()


def _extract_h2_section_body(text: str, section: str) -> str:
    """Return body text under ``## [SECTION]`` until the next ``## [`` or EOF."""
    needle = f"## [{section}]"
    if needle not in text:
        return ""
    rest = text.split(needle, 1)[1]
    m = re.search(r"\n## \[[^\]]+\]", rest)
    body = rest[: m.start()] if m else rest
    return body.strip()


def _top_driver_feature_rows(raw: str, max_positions: int = 5) -> list[dict[str, str]]:
    """Parse DRIVER_FEATURES table rows sorted by race position (no full grid in output)."""
    lines, err = _driver_features_section_lines(raw)
    if err or lines is None:
        return []
    header_line: str | None = None
    sep_after: int | None = None
    for i, line in enumerate(lines):
        if "| Driver |" in line and line.strip().startswith("|"):
            header_line = line
            if i + 1 < len(lines) and "---" in lines[i + 1]:
                sep_after = i + 1
            break
    if not header_line:
        return []
    start = (sep_after + 1) if sep_after is not None else 1
    rows: list[tuple[int, dict[str, str]]] = []
    for line in lines[start:]:
        if not line.strip().startswith("|"):
            continue
        kv = parse_driver_features_kv(header_line, line)
        pos_raw = (kv.get("Pos") or "").strip()
        try:
            pos_i = int(float(pos_raw))
        except (TypeError, ValueError):
            continue
        if pos_i < 1:
            continue
        rows.append((pos_i, kv))
    rows.sort(key=lambda t: t[0])
    out: list[dict[str, str]] = []
    seen: set[int] = set()
    for pos_i, kv in rows:
        if pos_i in seen or len(out) >= max_positions:
            continue
        seen.add(pos_i)
        out.append(kv)
    return out


def _compact_order_line_from_kv(kv: dict[str, str], pos_rank: int) -> str:
    """Single-line summary for one grid row (P1..Pn) from DRIVER_FEATURES key/values."""
    drv = (kv.get("Driver") or "").strip()
    lt = (kv.get("LapTime") or "").strip()
    gl = (kv.get("GapLead(s)") or "").strip()
    gb = (kv.get("GapBehind(s)") or "").strip()
    compound = (kv.get("Compound") or "").strip()
    tyre_age = (kv.get("TyreAge") or "").strip()
    parts = [f"P{pos_rank} {drv}"]
    if lt and lt.upper() != "N/A":
        parts.append(f"lap {lt}")
    if gl and gl.upper() not in ("N/A", ""):
        try:
            if abs(float(gl)) > 1e-6:
                parts.append(f"gap leader {gl}s")
        except (TypeError, ValueError):
            parts.append(f"gap leader {gl}s")
    if pos_rank == 1 and gb and gb.upper() not in ("N/A", ""):
        parts.append(f"gap P2 {gb}s")
    elif pos_rank > 1 and gb and gb.upper() not in ("N/A", ""):
        parts.append(f"gap behind {gb}s")
    if compound and compound.upper() != "N/A":
        parts.append(f"{compound} L{tyre_age}" if tyre_age else compound)
    return " | ".join(parts)


def _order_compact_block(raw: str, top_n: int = 5) -> str:
    """Markdown block: top N positions from DRIVER_FEATURES (replaces dumping the full table)."""
    ranked = _top_driver_feature_rows(raw, max_positions=top_n)
    if not ranked:
        return ""
    lines = ["## [ORDER_COMPACT]"]
    for i, kv in enumerate(ranked, start=1):
        lines.append(f"- {_compact_order_line_from_kv(kv, i)}")
    return "\n".join(lines) + "\n"


def _count_lead_changes_from_laps(laps: pd.DataFrame, total_laps: int) -> int:
    """Count laps where race leader (Position==1) driver code differs from previous lap."""
    prev: str | None = None
    changes = 0
    for lap in range(1, int(total_laps) + 1):
        sub = laps[(laps["LapNumber"] == lap) & (laps["Position"] == 1)]
        if sub.empty:
            continue
        cur = str(sub.iloc[0]["Driver"])
        if prev is not None and cur != prev:
            changes += 1
        prev = cur
    return changes


def _race_spine_markdown(race_state: Any) -> str:
    """Deterministic facts from FastF1-backed RaceState (podium, FL, SC/VSC/RF signals, lead changes)."""
    try:
        total = int(getattr(race_state, "total_laps", 0) or 0)
        year = int(getattr(race_state, "year", 0) or 0)
        event = str(getattr(race_state, "event_name", "") or "")
        circuit = str(getattr(race_state, "circuit_name", "") or "")
        laps: pd.DataFrame = getattr(race_state, "laps", pd.DataFrame())
    except Exception:
        return ""

    lines = [
        "=== RACE_SPINE (deterministic session facts for grounding; if lap markdown disagrees, prefer spine for podium / fastest lap / phase counts) ===",
        f"- Event: {year} {event} · {circuit} · {total} scheduled race laps",
    ]

    try:
        cls = race_state.get_final_classification()
        podium = [e for e in cls if isinstance(e.get("position"), int) and 1 <= int(e["position"]) <= 3]
        podium.sort(key=lambda e: int(e["position"]))
        if len(podium) >= 3:
            p1, p2, p3 = podium[0], podium[1], podium[2]
            lines.append(
                f"- Podium: P1 {p1.get('driver')} · P2 {p2.get('driver')} · P3 {p3.get('driver')}"
            )
        elif podium:
            bits = [f"P{int(e['position'])} {e.get('driver')}" for e in podium]
            lines.append("- Podium: " + " · ".join(bits))
    except Exception:
        pass

    try:
        if not laps.empty and "LapTime" in laps.columns:
            valid = laps.dropna(subset=["LapTime"])
            if not valid.empty:
                fl = valid.loc[valid["LapTime"].idxmin()]
                drv = str(fl["Driver"])
                lap_n = int(fl["LapNumber"])
                secs = _td_to_seconds(fl["LapTime"])
                tstr = _format_lap_time(secs) if secs is not None else str(fl["LapTime"])
                lines.append(f"- Fastest lap: {drv} lap {lap_n} · {tstr}")
    except Exception:
        pass

    try:
        track = race_state.get_track_status(max(1, total))
        hist = track.get("history") or []
        ctr: Counter[str] = Counter()
        for e in hist:
            st = str(e.get("status") or "")
            if st in ("Safety Car", "VSC", "Red Flag"):
                ctr[st] += 1
        if ctr:
            parts = [f"{k}×{v}" for k, v in sorted(ctr.items())]
            lines.append("- Track-status messages (session): " + ", ".join(parts))
        else:
            lines.append("- Track-status messages (session): none recorded")
    except Exception:
        lines.append("- Track-status messages (session): unavailable")

    try:
        if not laps.empty and total > 0:
            k = _count_lead_changes_from_laps(laps, total)
            lines.append(f"- Lead changes (leader identity vs previous lap): {k}")
    except Exception:
        pass

    lines.extend(_race_spine_result_context(race_state))

    return "\n".join(lines) + "\n"


def _race_spine_result_context(race_state: Any) -> list[str]:
    """Compact final grid, grid→finish deltas, and a lap-sheet proxy for forward moves (efficient for prompts)."""
    out: list[str] = []
    total = int(getattr(race_state, "total_laps", 0) or 0)
    if total < 1:
        return out

    try:
        cls = race_state.get_final_classification()
        bits: list[str] = []
        for e in cls:
            p, d = e.get("position"), e.get("driver")
            if isinstance(p, int) and d:
                bits.append(f"P{p}:{d}")
        if bits:
            out.append("- Final classification (compact): " + " ".join(bits[:26]))
    except Exception:
        pass

    try:
        st = race_state.get_standings(total)
        deltas: list[tuple[int, str, int, int]] = []
        for row in st:
            drv = row.get("driver")
            fin = row.get("position")
            if drv is None or fin is None:
                continue
            grid = race_state.drivers.get(str(drv), {}).get("grid_position")
            if grid is None:
                continue
            gi, fi = int(grid), int(fin)
            deltas.append((gi - fi, str(drv), gi, fi))
        if deltas:

            def _fmt(t: tuple[int, str, int, int]) -> str:
                gain, d, g0, p0 = t
                sgn = f"+{gain}" if gain > 0 else str(gain)
                return f"{d}{sgn}(G{g0}→P{p0})"

            up = [t for t in deltas if t[0] > 0]
            up.sort(key=lambda t: t[0], reverse=True)
            if up:
                out.append("- Grid→finish (most places gained): " + ", ".join(_fmt(t) for t in up[:6])[:260])
            down = [t for t in deltas if t[0] < 0]
            down.sort(key=lambda t: t[0])
            if down:
                out.append("- Grid→finish (most places lost): " + ", ".join(_fmt(t) for t in down[:6])[:260])
    except Exception:
        pass

    try:
        laps: pd.DataFrame = getattr(race_state, "laps", pd.DataFrame())
        if laps.empty or "Position" not in laps.columns or "LapNumber" not in laps.columns:
            return out
        improves: dict[str, int] = defaultdict(int)
        for drv in laps["Driver"].dropna().unique():
            d = str(drv)
            sub = laps[laps["Driver"] == d].sort_values("LapNumber")
            prev: int | None = None
            for _, row in sub.iterrows():
                pos = row.get("Position")
                if pd.isna(pos):
                    continue
                pi = int(pos)
                if prev is not None and pi < prev:
                    improves[d] += 1
                prev = pi
        if improves:
            ranked = sorted(improves.items(), key=lambda kv: kv[1], reverse=True)
            top = ", ".join(f"{d}×{n}" for d, n in ranked[:8])
            out.append(
                "- Timing-sheet proxy (laps where position improved vs own previous lap; use with corpus [overtake] lines; not a pure overtake count): "
                + top
            )
            if len(ranked) >= 2 and ranked[-1][1] < ranked[0][1]:
                tail = sorted(ranked, key=lambda kv: kv[1])[:4]
                out.append("  lowest same-proxy counts: " + ", ".join(f"{d}×{n}" for d, n in tail))
    except Exception:
        pass

    return out


def _drivers_digest_for_race_summary(
    race_dir: Path,
    *,
    max_total_chars: int = 24_000,
    per_file_cap: int = 2800,
) -> str:
    """Head of each `drivers/*.md` file (capped) so Race Summary sees per-driver narratives."""
    drivers_dir = race_dir / "drivers"
    if not drivers_dir.is_dir():
        return ""

    parts: list[str] = [
        "=== DRIVERS_DIGEST (capped excerpts from per-driver export files; not lap-by-lap) ===",
        "",
    ]
    total = 0
    paths = sorted(
        p
        for p in drivers_dir.glob("*.md")
        if not p.name.lower().endswith(".index.md") and p.name.upper() != "README.MD"
    )
    for path in paths:
        try:
            raw = path.read_text(encoding="utf-8")
        except Exception:
            continue
        snippet = raw[:per_file_cap].rstrip()
        if len(raw) > per_file_cap:
            snippet += "\n...[this driver file truncated for race-summary budget]"
        block = f"--- {path.name} ---\n{snippet}\n\n"
        if total + len(block) > max_total_chars:
            rem = max_total_chars - total
            if rem > 80:
                parts.append(block[:rem].rstrip() + "\n...[drivers digest truncated]\n")
            break
        parts.append(block)
        total += len(block)

    if len(parts) <= 2:
        return ""
    return "\n".join(parts).rstrip() + "\n"


def load_race_summary_lap_corpus(
    race_state: Any,
    *,
    max_chars: int = 220_000,
    drivers_digest_max_chars: int = 24_000,
    drivers_digest_per_file: int = 2800,
    order_compact_top_n: int = 5,
) -> dict[str, Any]:
    """Concatenate per-lap markdown for full-race AI (Race Summary tab).

    Prefix (deterministic + digests, before lap files):

    - **RACE_SPINE**: podium, fastest lap, SC/VSC/RF message counts, lead-change count, compact final classification, grid→finish deltas, and a lap-sheet proxy for position improvements from ``RaceState``.
    - **DRIVERS_DIGEST**: capped head of each ``drivers/*.md`` export.
    - **SESSION_WEATHER**: lap-1 weather only (per-lap weather stripped below).

    Per lap file:

    - Drops the full ``DRIVER_FEATURES`` timing grid.
    - **Removes per-lap ``[WEATHER]``** blocks (repetitive).
    - Appends **ORDER_COMPACT**: top N positions (default 5) as short lines parsed from the table.
    """
    race_dir = _resolve_race_export_dir(race_state)
    if race_dir is None:
        return {"loaded": False, "reason": "race_export_dir_not_found"}

    laps_dir = race_dir / "laps"
    if not laps_dir.exists():
        return {"loaded": False, "reason": "laps_dir_not_found", "path": str(race_dir)}

    def _lap_sort_key(path: Path) -> int:
        m = re.search(r"lap-(\d+)", path.name, re.I)
        return int(m.group(1)) if m else 0

    lap_paths = sorted(
        [p for p in laps_dir.glob("lap-*.md") if re.search(r"lap-\d+\.md$", p.name, re.I)],
        key=_lap_sort_key,
    )
    if not lap_paths:
        return {"loaded": False, "reason": "no_lap_markdown_files", "path": str(laps_dir)}

    parts: list[str] = []
    sources: list[str] = []
    total = 0
    truncated = False
    marker = "\n## [DRIVER_FEATURES]"

    spine = ""
    try:
        spine = (_race_spine_markdown(race_state) or "").strip()
        if spine:
            spine = spine + "\n\n"
    except Exception:
        spine = ""

    digest = ""
    try:
        digest = (
            _drivers_digest_for_race_summary(
                race_dir,
                max_total_chars=max(0, int(drivers_digest_max_chars)),
                per_file_cap=max(400, int(drivers_digest_per_file)),
            )
            or ""
        ).strip()
        if digest:
            digest = digest + "\n\n"
    except Exception:
        digest = ""

    session_weather = ""
    if lap_paths:
        try:
            lap1_raw = lap_paths[0].read_text(encoding="utf-8")
            w = _extract_h2_section_body(lap1_raw, "WEATHER")
            if w:
                session_weather = (
                    "=== SESSION_WEATHER (lap 1 snapshot only; per-lap blocks omitted as repetitive) ===\n"
                    f"{w}\n\n"
                )
        except Exception:
            pass

    prefix = spine + digest + session_weather
    lap_budget = max(0, max_chars - len(prefix))
    top_n = max(1, min(10, int(order_compact_top_n)))

    for path in lap_paths:
        try:
            raw = path.read_text(encoding="utf-8")
        except Exception:
            continue
        try:
            compact = raw.split(marker, 1)[0].rstrip() if marker in raw else raw.rstrip()
            compact = _remove_h2_section(compact, "WEATHER")
            order_block = _order_compact_block(raw, top_n=top_n)
            block = compact + ("\n" if compact and order_block else "") + order_block
        except Exception:
            continue
        header = f"\n\n=== {path.name} ===\n"
        chunk = header + block
        if total + len(chunk) > lap_budget:
            rem = lap_budget - total
            if rem > 0:
                parts.append(chunk[:rem].rstrip())
                truncated = True
                sources.append(str(path))
            else:
                truncated = True
            break
        parts.append(chunk)
        sources.append(str(path))
        total += len(chunk)

    if not parts:
        return {"loaded": False, "reason": "read_error_all_lap_files", "path": str(laps_dir)}

    content = prefix + "".join(parts).lstrip()
    if truncated:
        content += "\n\n...[truncated: increase lap export or max_chars on server]"

    return {
        "loaded": True,
        "path": str(race_dir),
        "sources": sources,
        "lap_files_included": len(sources),
        "truncated": truncated,
        "content": content,
    }
