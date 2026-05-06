"""Correct common LLM misspellings of driver names using session metadata."""

from __future__ import annotations

import re
from difflib import SequenceMatcher
from typing import Any, Mapping

# ~1-character surname edits often land around 0.83-0.88 (e.g. Piastia vs Piastri is ~0.857).
_MIN_SURNAME_SIMILARITY = 0.83


def _similarity(a: str, b: str) -> float:
    al, bl = a.lower(), b.lower()
    if not al or not bl:
        return 0.0
    return SequenceMatcher(None, al, bl).ratio()


def _parsed_driver_triples(drivers: Mapping[str, Mapping[str, Any]]) -> list[tuple[str, str, str]]:
    """(canonical_full_name, first_token, last_token) sorted longest full name first."""
    rows: list[tuple[str, str, str]] = []
    for info in drivers.values():
        name = str(info.get("name") or "").strip()
        if not name:
            continue
        parts = name.split()
        if len(parts) < 2:
            continue
        first, last = parts[0], parts[-1]
        if len(last) < 3:
            continue
        rows.append((name, first, last))
    rows.sort(key=lambda r: len(r[0]), reverse=True)
    return rows


def _best_matching_last(got: str, lasts: list[str]) -> tuple[str | None, float]:
    best: str | None = None
    best_s = 0.0
    for la in lasts:
        s = _similarity(got, la)
        if s > best_s:
            best_s = s
            best = la
    return best, best_s


def fix_driver_name_typos_in_text(text: str, drivers: Mapping[str, Mapping[str, Any]]) -> str:
    """Replace `First Wronglast` with the canonical full name when Wronglast is a close miss of that driver's surname."""
    if not text or not drivers:
        return text
    triples = _parsed_driver_triples(drivers)
    if not triples:
        return text
    all_lasts = [t[2] for t in triples]
    out = text
    for canonical, first, last in triples:
        pattern = re.compile(
            rf"\b{re.escape(first)}(\s+)([\w'-]+)\b",
            re.IGNORECASE | re.UNICODE,
        )

        def _repl(m: re.Match[str], *, can: str = canonical, la: str = last) -> str:
            got = m.group(2)
            if got.lower() == la.lower():
                return m.group(0)
            winner, s_win = _best_matching_last(got, all_lasts)
            if winner is None or winner.lower() != la.lower():
                return m.group(0)
            if s_win < _MIN_SURNAME_SIMILARITY:
                return m.group(0)
            return can

        out = pattern.sub(_repl, out)
    return out
