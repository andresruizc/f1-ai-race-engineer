"""Deterministic per-lap feature store for race queries.

This module precomputes query-friendly lap features and event indexes from
FastF1 lap/weather data so tools can answer with structured, race-bounded
facts with quality metadata.
"""

from __future__ import annotations

import math
import re
from pathlib import Path
from typing import Any

import pandas as pd


def _td_to_seconds(td: pd.Timedelta | None) -> float | None:
    if pd.notna(td):
        return round(td.total_seconds(), 3)
    return None


def _format_lap_time(seconds: float | None) -> str | None:
    if seconds is None:
        return None
    mins = int(seconds // 60)
    secs = seconds - mins * 60
    return f"{mins}:{secs:06.3f}"


class LapFeatureStore:
    """Precomputed lap features and events indexed by driver/lap."""

    STATUS_LABEL_MAP = {
        "1": "Green",
        "2": "Yellow",
        "4": "Safety Car",
        "5": "Red Flag",
        "6": "VSC",
        "7": "VSC Ending",
    }

    def __init__(
        self,
        laps: pd.DataFrame,
        drivers: dict[str, dict[str, str]],
        weather_data: pd.DataFrame | None = None,
        race_control_messages: pd.DataFrame | None = None,
    ) -> None:
        self._drivers = set(drivers.keys())
        self._lap_features: dict[str, dict[int, dict[str, Any]]] = {}
        self._pit_events: dict[str, list[dict[str, Any]]] = {}
        self._weather_by_lap: dict[int, dict[str, Any]] = {}
        self._pit_events_by_lap: dict[int, list[dict[str, Any]]] = {}
        self._race_control_by_lap: dict[int, list[dict[str, Any]]] = {}
        self._events_by_lap: dict[int, list[dict[str, Any]]] = {}
        self._cumulative_times: dict[str, dict[int, float | None]] = {}
        self._pit_impact_by_driver_lap: dict[str, dict[int, dict[str, Any]]] = {}
        self._build(laps, weather_data, race_control_messages)

    @classmethod
    def _resolve_track_status(cls, raw_status: str | None) -> str:
        """Resolve compact FastF1 status code string to a dominant status label."""
        if not raw_status:
            return "Unknown"
        tokens = [c for c in str(raw_status) if c.isdigit()]
        if not tokens:
            return "Unknown"
        # Highest-severity-first preference for multi-code laps.
        severity = ["5", "4", "6", "7", "2", "1"]
        for code in severity:
            if code in tokens:
                return cls.STATUS_LABEL_MAP.get(code, f"Unknown ({code})")
        return cls.STATUS_LABEL_MAP.get(tokens[-1], f"Unknown ({tokens[-1]})")

    @staticmethod
    def _quality_flags(feature: dict[str, Any]) -> list[str]:
        flags: list[str] = []
        if not feature.get("has_valid_lap_time", False):
            flags.append("no_lap_time")
        if feature.get("is_pit_lap", False):
            flags.append("pit_lap")
        if feature.get("is_deleted", False):
            flags.append("deleted_lap")
        if feature.get("is_accurate") is False:
            flags.append("inaccurate_lap")
        if feature.get("is_green_flag") is False:
            flags.append("non_green_flag")
        return flags

    @staticmethod
    def _build_weather_by_lap(laps: pd.DataFrame, weather_data: pd.DataFrame | None) -> dict[int, dict[str, Any]]:
        if weather_data is None or weather_data.empty:
            return {}

        by_lap: dict[int, dict[str, Any]] = {}
        completed_rows = laps[laps["Time"].notna()].copy()
        if completed_rows.empty:
            return by_lap

        lap_times = completed_rows.groupby("LapNumber")["Time"].min()
        for lap, lap_time in lap_times.items():
            idx = (weather_data["Time"] - lap_time).abs().idxmin()
            row = weather_data.loc[idx]
            by_lap[int(lap)] = {
                "air_temp": round(float(row["AirTemp"]), 1) if pd.notna(row.get("AirTemp")) else None,
                "track_temp": round(float(row["TrackTemp"]), 1) if pd.notna(row.get("TrackTemp")) else None,
                "humidity": round(float(row["Humidity"]), 1) if pd.notna(row.get("Humidity")) else None,
                "wind_speed": round(float(row["WindSpeed"]), 1) if pd.notna(row.get("WindSpeed")) else None,
                "rainfall": bool(row.get("Rainfall", False)),
            }
        return by_lap

    @staticmethod
    def _build_race_control_by_lap(
        race_control_messages: pd.DataFrame | None,
    ) -> dict[int, list[dict[str, Any]]]:
        if race_control_messages is None or race_control_messages.empty:
            return {}
        out: dict[int, list[dict[str, Any]]] = {}
        for _, row in race_control_messages.iterrows():
            if pd.isna(row.get("Lap")):
                continue
            lap = int(row["Lap"])
            msg = str(row.get("Message", "")).strip()
            if not msg:
                continue
            event = {
                "type": "race_control",
                "lap": lap,
                "category": str(row.get("Category", "")).strip() or None,
                "flag": str(row.get("Flag", "")).strip() or None,
                "message": msg,
            }
            out.setdefault(lap, []).append(event)
        return out

    def _build(
        self,
        laps: pd.DataFrame,
        weather_data: pd.DataFrame | None,
        race_control_messages: pd.DataFrame | None,
    ) -> None:
        self._weather_by_lap = self._build_weather_by_lap(laps, weather_data)
        self._race_control_by_lap = self._build_race_control_by_lap(race_control_messages)
        for driver in self._drivers:
            driver_laps = laps[laps["Driver"] == driver].sort_values("LapNumber")
            lap_map: dict[int, dict[str, Any]] = {}
            pit_events: list[dict[str, Any]] = []

            prev_stint: int | None = None
            prev_compound: str | None = None
            prev_valid_lap_time: float | None = None
            current_stint_lap_index = 0
            recorded_pit_laps: set[int] = set()

            for _, row in driver_laps.iterrows():
                lap = int(row["LapNumber"])
                lap_time = _td_to_seconds(row.get("LapTime"))
                stint = int(row["Stint"]) if pd.notna(row.get("Stint")) else None
                compound = str(row["Compound"]) if pd.notna(row.get("Compound")) else None
                pit_in = pd.notna(row.get("PitInTime"))
                pit_out = pd.notna(row.get("PitOutTime"))
                track_status_raw = str(row.get("TrackStatus")) if pd.notna(row.get("TrackStatus")) else None
                track_status_label = self._resolve_track_status(track_status_raw)

                if prev_stint is None or stint != prev_stint:
                    current_stint_lap_index = 1
                else:
                    current_stint_lap_index += 1

                feature = {
                    "driver": driver,
                    "lap": lap,
                    "lap_time": lap_time,
                    "lap_time_str": _format_lap_time(lap_time),
                    "sector1": _td_to_seconds(row.get("Sector1Time")),
                    "sector2": _td_to_seconds(row.get("Sector2Time")),
                    "sector3": _td_to_seconds(row.get("Sector3Time")),
                    "compound": compound,
                    "tyre_age": int(row["TyreLife"]) if pd.notna(row.get("TyreLife")) else None,
                    "stint": stint,
                    "stint_lap_index": current_stint_lap_index,
                    "position": int(row["Position"]) if pd.notna(row.get("Position")) else None,
                    "pit_in": pit_in,
                    "pit_out": pit_out,
                    "is_pit_lap": pit_in or pit_out,
                    "has_valid_lap_time": lap_time is not None,
                    "is_accurate": bool(row["IsAccurate"]) if pd.notna(row.get("IsAccurate")) else None,
                    "is_deleted": bool(row["Deleted"]) if pd.notna(row.get("Deleted")) else False,
                    "deleted_reason": str(row["DeletedReason"]) if pd.notna(row.get("DeletedReason")) else None,
                    "track_status_raw": track_status_raw,
                    "track_status_label": track_status_label,
                    "is_green_flag": track_status_label == "Green",
                    "lap_time_delta_prev_valid": (
                        round(lap_time - prev_valid_lap_time, 3)
                        if lap_time is not None and prev_valid_lap_time is not None
                        else None
                    ),
                    "weather": self._weather_by_lap.get(lap),
                }
                feature["quality_flags"] = self._quality_flags(feature)
                lap_map[lap] = feature

                if lap_time is not None:
                    prev_valid_lap_time = lap_time

                if prev_stint is not None and stint is not None and stint > prev_stint:
                    pit_events.append({
                        "driver": driver,
                        "lap": lap,
                        "from_compound": prev_compound,
                        "to_compound": compound,
                        "stint_number": stint,
                        "event_type": "stint_change",
                    })
                    recorded_pit_laps.add(lap)
                elif pit_in and lap not in recorded_pit_laps:
                    # Fallback event when pit-in signal exists but stint increment is delayed/noisy.
                    pit_events.append({
                        "driver": driver,
                        "lap": lap,
                        "from_compound": prev_compound,
                        "to_compound": compound,
                        "stint_number": stint,
                        "event_type": "pit_in_flag",
                    })
                    recorded_pit_laps.add(lap)

                prev_stint = stint
                prev_compound = compound

            self._lap_features[driver] = lap_map
            self._pit_events[driver] = pit_events
            for event in pit_events:
                self._pit_events_by_lap.setdefault(event["lap"], []).append(event)

        self._events_by_lap = self._build_events_by_lap()
        self._cumulative_times = self._build_cumulative_times()
        self._annotate_pace_and_tyre_metrics()
        self._annotate_phase_and_reliability()
        self._pit_impact_by_driver_lap = self._build_pit_impact_metrics()

    def _build_events_by_lap(self) -> dict[int, list[dict[str, Any]]]:
        all_laps = sorted(
            {
                lap
                for driver_map in self._lap_features.values()
                for lap in driver_map.keys()
            }
        )
        by_lap: dict[int, list[dict[str, Any]]] = {}
        prev_pos: dict[str, int] = {}
        prev_pos_to_driver: dict[int, str] = {}
        prev_status: str | None = None

        for lap in all_laps:
            rows = [
                self._lap_features[d][lap]
                for d in self._lap_features
                if lap in self._lap_features[d]
            ]
            rows = sorted(rows, key=lambda r: r.get("position") if r.get("position") is not None else 999)
            events: list[dict[str, Any]] = []

            current_pos: dict[str, int] = {}
            current_pos_to_driver: dict[int, str] = {}
            status_values: list[str] = []
            for row in rows:
                driver = str(row.get("driver"))
                position = row.get("position")
                status = row.get("track_status_label")
                if status:
                    status_values.append(str(status))
                if position is None:
                    continue
                current_pos[driver] = int(position)
                current_pos_to_driver[int(position)] = driver

            # Track-status transitions (deployment/ending style events).
            dominant_status = status_values[0] if status_values else None
            if dominant_status and dominant_status != prev_status:
                events.append({
                    "type": "track_status_change",
                    "lap": lap,
                    "from": prev_status or "Unknown",
                    "to": dominant_status,
                    "message": f"Track status changed {prev_status or 'Unknown'} -> {dominant_status}",
                })
            prev_status = dominant_status or prev_status

            # Deterministic overtake/position-change extraction from lap positions.
            for driver, position in current_pos.items():
                prior = prev_pos.get(driver)
                if prior is None or position == prior:
                    continue
                delta = prior - position
                events.append({
                    "type": "position_change",
                    "lap": lap,
                    "driver": driver,
                    "from_position": prior,
                    "to_position": position,
                    "delta": delta,
                    "message": f"{driver} moved P{prior} -> P{position}",
                })
                if delta > 0:
                    for pos in range(position, prior):
                        overtaken = prev_pos_to_driver.get(pos)
                        if overtaken and overtaken != driver:
                            overtaken_now = current_pos.get(overtaken)
                            if overtaken_now is not None and overtaken_now > position:
                                events.append({
                                    "type": "overtake",
                                    "lap": lap,
                                    "overtaker": driver,
                                    "overtaken": overtaken,
                                    "message": f"{driver} overtook {overtaken}",
                                })

            # Pit events for the lap.
            for pit_event in self._pit_events_by_lap.get(lap, []):
                events.append({
                    "type": "pit_stop",
                    "lap": lap,
                    "driver": pit_event["driver"],
                    "from_compound": pit_event.get("from_compound"),
                    "to_compound": pit_event.get("to_compound"),
                    "stint_number": pit_event.get("stint_number"),
                    "source": pit_event.get("event_type"),
                    "message": (
                        f"{pit_event['driver']} pit: {pit_event.get('from_compound')} -> "
                        f"{pit_event.get('to_compound')} (stint {pit_event.get('stint_number')})"
                    ),
                })

            # Race control events directly tied to this lap.
            events.extend(self._race_control_by_lap.get(lap, []))

            # DRS info is unavailable in lap-table source; encode explicitly to prevent hallucination.
            events.append({
                "type": "drs_state",
                "lap": lap,
                "state": "unknown",
                "source": "lap_table",
                "message": "DRS state unavailable in lap-table source for this lap",
            })

            by_lap[lap] = events
            prev_pos = current_pos
            prev_pos_to_driver = current_pos_to_driver

        return by_lap

    def _build_cumulative_times(self) -> dict[str, dict[int, float | None]]:
        cumulative: dict[str, dict[int, float | None]] = {}
        for driver, lap_map in self._lap_features.items():
            running = 0.0
            by_lap: dict[int, float | None] = {}
            for lap in sorted(lap_map.keys()):
                lap_time = lap_map[lap].get("lap_time")
                if lap_time is None:
                    by_lap[lap] = None
                    continue
                running += float(lap_time)
                by_lap[lap] = round(running, 3)
            cumulative[driver] = by_lap
        return cumulative

    @staticmethod
    def _linear_slope(values: list[float]) -> float | None:
        n = len(values)
        if n < 2:
            return None
        x_mean = (n - 1) / 2.0
        y_mean = sum(values) / n
        num = 0.0
        den = 0.0
        for i, y in enumerate(values):
            dx = i - x_mean
            num += dx * (y - y_mean)
            den += dx * dx
        if den == 0:
            return None
        return round(num / den, 4)

    @staticmethod
    def _stddev(values: list[float]) -> float | None:
        n = len(values)
        if n < 2:
            return None
        mean = sum(values) / n
        var = sum((v - mean) ** 2 for v in values) / (n - 1)
        return round(math.sqrt(var), 4)

    @staticmethod
    def _confidence_from_samples(sample_size: int, reliability_score: float) -> str:
        if sample_size >= 5 and reliability_score >= 0.8:
            return "high"
        if sample_size >= 3 and reliability_score >= 0.55:
            return "medium"
        return "low"

    def _annotate_pace_and_tyre_metrics(self) -> None:
        for driver, lap_map in self._lap_features.items():
            valid_recent: list[float] = []
            stint_valid: dict[int, list[float]] = {}
            stint_tyre_pairs: dict[int, list[tuple[float, float]]] = {}
            for lap in sorted(lap_map.keys()):
                row = lap_map[lap]
                lap_time = row.get("lap_time")
                stint = row.get("stint")
                tyre_age = row.get("tyre_age")

                if lap_time is not None:
                    valid_recent.append(float(lap_time))
                    if stint is not None:
                        stint_valid.setdefault(int(stint), []).append(float(lap_time))
                        if tyre_age is not None:
                            stint_tyre_pairs.setdefault(int(stint), []).append(
                                (float(tyre_age), float(lap_time))
                            )

                recent3 = valid_recent[-3:]
                recent5 = valid_recent[-5:]
                rolling3 = round(sum(recent3) / len(recent3), 3) if recent3 else None
                rolling5 = round(sum(recent5) / len(recent5), 3) if recent5 else None
                trend5 = self._linear_slope(recent5) if recent5 else None
                std5 = self._stddev(recent5) if recent5 else None

                stint_best = None
                stint_delta = None
                deg_slope = None
                deg_samples = 0
                projected_remaining = None
                if stint is not None:
                    curr_stint_vals = stint_valid.get(int(stint), [])
                    if curr_stint_vals:
                        stint_best = round(min(curr_stint_vals), 3)
                        if lap_time is not None:
                            stint_delta = round(float(lap_time) - float(stint_best), 3)
                    tyre_pairs = stint_tyre_pairs.get(int(stint), [])
                    deg_samples = len(tyre_pairs)
                    if deg_samples >= 3:
                        y_vals = [pair[1] for pair in tyre_pairs]
                        deg_slope = self._linear_slope(y_vals)
                    if (
                        deg_slope is not None
                        and deg_slope > 0
                        and stint_delta is not None
                    ):
                        projected_remaining = max(
                            0,
                            int(round((0.8 - stint_delta) / deg_slope, 0)),
                        )

                row["pace_metrics"] = {
                    "rolling_avg_3": rolling3,
                    "rolling_avg_5": rolling5,
                    "stint_best": stint_best,
                    "delta_to_stint_best": stint_delta,
                    "consistency_std_5": std5,
                    "trend_slope_5": trend5,
                    "rolling_sample_size_5": len(recent5),
                }
                row["tyre_insight"] = {
                    "stint_degradation_slope": deg_slope,
                    "sample_size": deg_samples,
                    "projected_remaining_competitive_laps": projected_remaining,
                }

    def _annotate_phase_and_reliability(self) -> None:
        restart_laps: set[int] = set()
        for lap, events in self._events_by_lap.items():
            for event in events:
                if event.get("type") != "track_status_change":
                    continue
                previous = str(event.get("from", "")).lower()
                current = str(event.get("to", "")).lower()
                if previous not in {"", "unknown", "green"} and current == "green":
                    restart_laps.add(lap)
                    restart_laps.add(lap + 1)

        phase_map = {
            "green": "green",
            "yellow": "yellow",
            "safety car": "sc",
            "vsc": "vsc",
            "vsc ending": "vsc",
            "red flag": "red",
        }

        for driver, lap_map in self._lap_features.items():
            for lap, row in lap_map.items():
                tags: list[str] = []
                status = str(row.get("track_status_label", "Unknown")).lower()
                tags.append(phase_map.get(status, "unknown"))
                if lap in restart_laps:
                    tags.append("restart_window")
                if row.get("pit_out"):
                    tags.append("post_pit_outlap")
                row["race_phase_tags"] = sorted(set(tags))

                score = 1.0
                if not row.get("has_valid_lap_time", False):
                    score -= 0.25
                if row.get("is_pit_lap", False):
                    score -= 0.2
                if row.get("is_deleted", False):
                    score -= 0.25
                if row.get("is_accurate") is False:
                    score -= 0.2
                if row.get("is_green_flag") is False:
                    score -= 0.15
                score = round(max(0.0, min(1.0, score)), 2)
                label = "high" if score >= 0.8 else ("medium" if score >= 0.55 else "low")

                row["reliability"] = {
                    "score": score,
                    "label": label,
                    "quality_flags": list(row.get("quality_flags") or []),
                }

                pace = row.get("pace_metrics", {})
                tyre = row.get("tyre_insight", {})
                pace_samples = int(pace.get("rolling_sample_size_5") or 0)
                tyre_samples = int(tyre.get("sample_size") or 0)
                pace["confidence"] = self._confidence_from_samples(pace_samples, score)
                tyre["confidence"] = self._confidence_from_samples(tyre_samples, score)

    def _build_pit_impact_metrics(self) -> dict[str, dict[int, dict[str, Any]]]:
        out: dict[str, dict[int, dict[str, Any]]] = {}
        for driver, events in self._pit_events.items():
            lap_map = self._lap_features.get(driver, {})
            per_lap: dict[int, dict[str, Any]] = {}
            for event in events:
                lap = int(event.get("lap", 0))
                pre = lap_map.get(lap - 1)
                pit = lap_map.get(lap)
                post = lap_map.get(lap + 1)
                baseline = None
                if pre:
                    baseline = (pre.get("pace_metrics") or {}).get("rolling_avg_5")
                pit_loss = None
                if pit and pit.get("lap_time") is not None and baseline is not None:
                    pit_loss = round(float(pit["lap_time"]) - float(baseline), 3)
                net_pos_change = None
                if pre and post and pre.get("position") is not None and post.get("position") is not None:
                    net_pos_change = int(post["position"]) - int(pre["position"])
                marker = "unknown"
                if net_pos_change is not None:
                    if net_pos_change < 0:
                        marker = "undercut_gain"
                    elif net_pos_change > 0:
                        marker = "overcut_loss"
                    else:
                        marker = "neutral"
                per_lap[lap] = {
                    "pit_loss_estimate": pit_loss,
                    "net_position_change_after_stop": net_pos_change,
                    "undercut_overcut_marker": marker,
                    "baseline_lap_time": baseline,
                }
            out[driver] = per_lap
        return out

    def get_driver_lap_features(
        self, driver_code: str, as_of_lap: int, last_n: int | None = None
    ) -> list[dict[str, Any]]:
        lap_map = self._lap_features.get(driver_code, {})
        laps = sorted(lap for lap in lap_map.keys() if lap <= as_of_lap)
        if last_n is not None:
            laps = laps[-last_n:]
        return [lap_map[lap] for lap in laps]

    def get_latest_driver_lap_feature(self, driver_code: str, as_of_lap: int) -> dict[str, Any] | None:
        features = self.get_driver_lap_features(driver_code, as_of_lap, last_n=1)
        return features[-1] if features else None

    def get_driver_lap_feature(self, driver_code: str, lap: int) -> dict[str, Any] | None:
        return self._lap_features.get(driver_code, {}).get(lap)

    @staticmethod
    def _canonicalize_pit_events(events: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """Collapse pit markers into canonical physical stops.

        Prefer `stint_change`; keep `pit_in_flag` only when no paired stint-change
        exists on the same lap or the next lap.
        """
        if not events:
            return []
        ordered = sorted(events, key=lambda e: int(e.get("lap", 0)))
        stint_change_laps = {
            int(e.get("lap"))
            for e in ordered
            if str(e.get("event_type", "")).strip().lower() == "stint_change"
            and e.get("lap") is not None
        }
        canonical: list[dict[str, Any]] = []
        for event in ordered:
            event_type = str(event.get("event_type", "")).strip().lower()
            lap = int(event.get("lap", 0))
            if event_type == "stint_change":
                canonical.append(event)
                continue
            if event_type != "pit_in_flag":
                canonical.append(event)
                continue
            if lap in stint_change_laps or (lap + 1) in stint_change_laps:
                continue
            canonical.append(event)
        return canonical

    def get_driver_pit_events(self, driver_code: str, as_of_lap: int) -> list[dict[str, Any]]:
        events = self._pit_events.get(driver_code, [])
        filtered = [e for e in events if e["lap"] <= as_of_lap]
        return self._canonicalize_pit_events(filtered)

    def get_pit_events_by_lap(self, as_of_lap: int) -> list[dict[str, Any]]:
        events: list[dict[str, Any]] = []
        for lap in sorted(self._pit_events_by_lap.keys()):
            if lap > as_of_lap:
                break
            events.extend(self._pit_events_by_lap[lap])
        return events

    def get_weather_for_lap(self, lap: int) -> dict[str, Any] | None:
        return self._weather_by_lap.get(lap)

    def get_events_for_lap(self, lap: int) -> list[dict[str, Any]]:
        return list(self._events_by_lap.get(lap, []))

    @staticmethod
    def _event_relates_to_driver(event: dict[str, Any], driver: str) -> bool:
        if event.get("driver") == driver:
            return True
        if event.get("overtaker") == driver or event.get("overtaken") == driver:
            return True
        # Global/context events that still affect driver context for that lap.
        return event.get("type") in {"track_status_change", "race_control", "drs_state"}

    @staticmethod
    def _slug(text: str) -> str:
        raw = re.sub(r"[^a-zA-Z0-9]+", "-", text.strip().lower()).strip("-")
        return raw or "race"

    def export_markdown_bundle(
        self,
        output_dir: str | Path,
        *,
        year: int,
        round_number: int,
        event_name: str,
    ) -> Path:
        """Export deterministic feature snapshots as LLM-optimized markdown."""
        base = Path(output_dir).resolve()
        race_slug = f"{year}-r{round_number:02d}-{self._slug(event_name)}"
        race_dir = base / race_slug
        laps_dir = race_dir / "laps"
        drivers_dir = race_dir / "drivers"
        laps_dir.mkdir(parents=True, exist_ok=True)
        drivers_dir.mkdir(parents=True, exist_ok=True)

        all_laps = sorted(
            {
                lap
                for driver_map in self._lap_features.values()
                for lap in driver_map.keys()
            }
        )

        start_positions: dict[str, int | None] = {}
        for driver, lap_map in self._lap_features.items():
            start_pos: int | None = None
            for lap in sorted(lap_map.keys()):
                pos = lap_map[lap].get("position")
                if pos is not None:
                    start_pos = int(pos)
                    break
            start_positions[driver] = start_pos

        # Per-lap consolidated markdown (LLM-first structure)
        for lap in all_laps:
            lap_file = laps_dir / f"lap-{lap:03d}.md"
            lap_rows = [
                self._lap_features[d][lap]
                for d in self._lap_features
                if lap in self._lap_features[d]
            ]
            lap_rows = sorted(
                lap_rows,
                key=lambda row: row.get("position") if row.get("position") is not None else 999,
            )
            leader = lap_rows[0] if lap_rows else None
            weather = self._weather_by_lap.get(lap)
            pit_events_now_raw = self._pit_events_by_lap.get(lap, [])
            pit_events_now_by_driver: dict[str, list[dict[str, Any]]] = {}
            for ev in pit_events_now_raw:
                pit_events_now_by_driver.setdefault(str(ev.get("driver")), []).append(ev)
            pit_events_now: list[dict[str, Any]] = []
            for events in pit_events_now_by_driver.values():
                pit_events_now.extend(self._canonicalize_pit_events(events))
            lap_events = self.get_events_for_lap(lap)

            leader_driver = leader.get("driver") if leader else None
            leader_cum = (
                self._cumulative_times.get(str(leader_driver), {}).get(lap)
                if leader_driver
                else None
            )

            lines = [
                f"# Lap {lap} Feature Snapshot",
                "",
            ]

            if weather is not None:
                lines.extend([
                    "## [WEATHER]",
                    "",
                    f"- air_temp_c: `{weather.get('air_temp')}`",
                    f"- track_temp_c: `{weather.get('track_temp')}`",
                    f"- humidity_pct: `{weather.get('humidity')}`",
                    f"- wind_speed_ms: `{weather.get('wind_speed')}`",
                    f"- rainfall: `{weather.get('rainfall')}`",
                    "",
                ])

            lines.extend([
                "## [DRIVER_FEATURES]",
                "",
                "| Driver | Pos | PosDeltaStart | GapLead(s) | GapAhead(s) | GapBehind(s) | LapTime | S1 | S2 | S3 | Compound | TyreAge | Stint | Pace5(s) | DeltaStintBest(s) | PaceStd5(s) | Trend5(s/lap) | PhaseTags | Reliability |",
                "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|---:|---:|---:|---:|---|---|",
            ])

            for idx, row in enumerate(lap_rows):
                driver = str(row.get("driver"))
                row_cum = self._cumulative_times.get(driver, {}).get(lap)
                ahead = lap_rows[idx - 1] if idx > 0 else None
                behind = lap_rows[idx + 1] if idx < len(lap_rows) - 1 else None
                ahead_cum = (
                    self._cumulative_times.get(str(ahead.get("driver")), {}).get(lap)
                    if ahead
                    else None
                )
                behind_cum = (
                    self._cumulative_times.get(str(behind.get("driver")), {}).get(lap)
                    if behind
                    else None
                )
                gap_lead = (
                    round(float(row_cum) - float(leader_cum), 3)
                    if row_cum is not None and leader_cum is not None
                    else None
                )
                gap_ahead = (
                    round(float(row_cum) - float(ahead_cum), 3)
                    if row_cum is not None and ahead_cum is not None
                    else None
                )
                gap_behind = (
                    round(float(behind_cum) - float(row_cum), 3)
                    if row_cum is not None and behind_cum is not None
                    else None
                )
                start_pos = start_positions.get(driver)
                pos = row.get("position")
                pos_delta_start = (
                    int(pos) - int(start_pos)
                    if pos is not None and start_pos is not None
                    else None
                )
                pace = row.get("pace_metrics") or {}
                reliability = row.get("reliability") or {}
                tags = ",".join(row.get("race_phase_tags") or [])
                lines.append(
                    "| {driver} | {pos} | {pos_delta} | {gap_lead} | {gap_ahead} | {gap_behind} | {lap_time} | {s1} | {s2} | {s3} | {compound} | {tyre_age} | {stint} | {pace5} | {delta_stint_best} | {std5} | {trend5} | {tags} | {reliability} |".format(
                        driver=driver,
                        pos=pos if pos is not None else "N/A",
                        pos_delta=pos_delta_start if pos_delta_start is not None else "N/A",
                        gap_lead=f"{gap_lead:.3f}" if gap_lead is not None else "N/A",
                        gap_ahead=f"{gap_ahead:.3f}" if gap_ahead is not None else "N/A",
                        gap_behind=f"{gap_behind:.3f}" if gap_behind is not None else "N/A",
                        lap_time=row.get("lap_time_str") or "N/A",
                        s1=f"{row.get('sector1'):.3f}" if row.get("sector1") is not None else "N/A",
                        s2=f"{row.get('sector2'):.3f}" if row.get("sector2") is not None else "N/A",
                        s3=f"{row.get('sector3'):.3f}" if row.get("sector3") is not None else "N/A",
                        compound=row.get("compound") or "N/A",
                        tyre_age=row.get("tyre_age") if row.get("tyre_age") is not None else "N/A",
                        stint=row.get("stint") if row.get("stint") is not None else "N/A",
                        pace5=f"{pace.get('rolling_avg_5'):.3f}" if pace.get("rolling_avg_5") is not None else "N/A",
                        delta_stint_best=(
                            f"{pace.get('delta_to_stint_best'):.3f}"
                            if pace.get("delta_to_stint_best") is not None
                            else "N/A"
                        ),
                        std5=f"{pace.get('consistency_std_5'):.4f}" if pace.get("consistency_std_5") is not None else "N/A",
                        trend5=f"{pace.get('trend_slope_5'):.4f}" if pace.get("trend_slope_5") is not None else "N/A",
                        tags=tags or "none",
                        reliability=f"{reliability.get('label', 'unknown')}({reliability.get('score', 'N/A')})",
                    )
                )

            lines.extend(["", "## [EVENTS]", "", "### [PIT_EVENTS_THIS_LAP]", ""])
            if pit_events_now:
                for event in pit_events_now:
                    impact = self._pit_impact_by_driver_lap.get(event["driver"], {}).get(int(event["lap"]), {})
                    lines.append(
                        f"- driver `{event['driver']}` lap `{event['lap']}` "
                        f"`{event.get('from_compound')}` -> `{event.get('to_compound')}` "
                        f"(stint `{event.get('stint_number')}`, type `{event.get('event_type')}`, "
                        f"pit_loss_est `{impact.get('pit_loss_estimate')}`, "
                        f"net_pos_change `{impact.get('net_position_change_after_stop')}`, "
                        f"marker `{impact.get('undercut_overcut_marker')}`)"
                    )
            else:
                lines.append("- none")

            lines.extend(["", "### [LAP_EVENTS]", ""])
            if lap_events:
                for event in lap_events:
                    etype = event.get("type", "event")
                    msg = event.get("message", "no message")
                    lines.append(f"- [{etype}] {msg}")
            else:
                lines.append("- none")

            lines.extend([
                "",
                "## [QUERY_HINTS]",
                "",
                "- `who is ahead/behind` -> use `GapAhead` / `GapBehind` in `DRIVER_FEATURES`",
                "- `where am I losing time` -> use `Pace5`, `DeltaStintBest`, `PaceStd5`, `Trend5`",
                "- `is this lap reliable` -> use `Reliability` and `PhaseTags`",
                "",
            ])
            lap_file.write_text("\n".join(lines) + "\n", encoding="utf-8")

        # Per-driver markdown timeline
        for driver in sorted(self._lap_features.keys()):
            driver_file = drivers_dir / f"{driver}.md"
            driver_laps_sorted = sorted(self._lap_features[driver].keys())
            driver_rows = [self._lap_features[driver][lap] for lap in driver_laps_sorted]
            latest = driver_rows[-1] if driver_rows else {}
            latest_pace = latest.get("pace_metrics") or {}
            latest_tyre = latest.get("tyre_insight") or {}
            reliability_labels = [str((r.get("reliability") or {}).get("label", "unknown")) for r in driver_rows]
            high_rel = sum(1 for x in reliability_labels if x == "high")
            med_rel = sum(1 for x in reliability_labels if x == "medium")
            low_rel = sum(1 for x in reliability_labels if x == "low")

            lines = [
                f"# {driver} Feature Timeline",
                "",
                f"- Event: {event_name}",
                f"- Season: {year}",
                f"- Round: {round_number}",
                "",
                "## [AI_DIGEST]",
                "",
                f"- latest_position: `{latest.get('position')}`",
                f"- latest_lap_time: `{latest.get('lap_time_str')}`",
                f"- latest_compound: `{latest.get('compound')}`",
                f"- latest_tyre_age: `{latest.get('tyre_age')}`",
                f"- rolling_pace_5: `{latest_pace.get('rolling_avg_5')}`",
                f"- delta_to_stint_best: `{latest_pace.get('delta_to_stint_best')}`",
                f"- consistency_std_5: `{latest_pace.get('consistency_std_5')}`",
                f"- trend_slope_5: `{latest_pace.get('trend_slope_5')}`",
                f"- tyre_deg_slope: `{latest_tyre.get('stint_degradation_slope')}`",
                f"- tyre_projection_comp_laps: `{latest_tyre.get('projected_remaining_competitive_laps')}`",
                f"- reliability_counts: `high={high_rel}, medium={med_rel}, low={low_rel}`",
                "",
                "## [PACE_SUMMARY]",
                "",
                "| Lap | Pos | Lap Time | S1 | S2 | S3 | Compound | Tyre Age | Stint | Pace3 | Pace5 | DeltaStintBest | PaceStd5 | Trend5 | PhaseTags | Reliability |",
                "|---:|---:|---:|---:|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|---|---|",
            ]
            for lap in driver_laps_sorted:
                row = self._lap_features[driver][lap]
                pace = row.get("pace_metrics") or {}
                pit = "IN" if row.get("pit_in") else ("OUT" if row.get("pit_out") else "-")
                tags = ",".join(row.get("race_phase_tags") or [])
                rel = row.get("reliability") or {}
                lines.append(
                    "| {lap} | {position} | {lap_time} | {s1} | {s2} | {s3} | {compound} | {tyre_age} | {stint} | {p3} | {p5} | {dsb} | {std5} | {trend5} | {tags} | {rel} |".format(
                        lap=lap,
                        position=row.get("position"),
                        lap_time=row.get("lap_time_str") or "N/A",
                        s1=f"{row.get('sector1'):.3f}" if row.get("sector1") is not None else "N/A",
                        s2=f"{row.get('sector2'):.3f}" if row.get("sector2") is not None else "N/A",
                        s3=f"{row.get('sector3'):.3f}" if row.get("sector3") is not None else "N/A",
                        compound=row.get("compound") or "N/A",
                        tyre_age=row.get("tyre_age") if row.get("tyre_age") is not None else "N/A",
                        stint=row.get("stint") if row.get("stint") is not None else "N/A",
                        p3=f"{pace.get('rolling_avg_3'):.3f}" if pace.get("rolling_avg_3") is not None else "N/A",
                        p5=f"{pace.get('rolling_avg_5'):.3f}" if pace.get("rolling_avg_5") is not None else "N/A",
                        dsb=f"{pace.get('delta_to_stint_best'):.3f}" if pace.get("delta_to_stint_best") is not None else "N/A",
                        std5=f"{pace.get('consistency_std_5'):.4f}" if pace.get("consistency_std_5") is not None else "N/A",
                        trend5=f"{pace.get('trend_slope_5'):.4f}" if pace.get("trend_slope_5") is not None else "N/A",
                        tags=tags or pit,
                        rel=f"{rel.get('label', 'unknown')}({rel.get('score', 'N/A')})",
                    )
                )

            lines.extend(["", "## [STINT_BLOCKS]", ""])
            stint_groups: dict[int, list[dict[str, Any]]] = {}
            for row in driver_rows:
                stint = row.get("stint")
                if stint is None:
                    continue
                stint_groups.setdefault(int(stint), []).append(row)
            for stint in sorted(stint_groups.keys()):
                rows = stint_groups[stint]
                lap_times = [r.get("lap_time") for r in rows if r.get("lap_time") is not None]
                avg = round(sum(lap_times) / len(lap_times), 3) if lap_times else None
                best = round(min(lap_times), 3) if lap_times else None
                tail = rows[-1]
                tyre = tail.get("tyre_insight") or {}
                lines.extend([
                    f"### [STINT_{stint}]",
                    f"- lap_range: `{rows[0].get('lap')} -> {rows[-1].get('lap')}`",
                    f"- compound: `{rows[0].get('compound')}`",
                    f"- avg_lap_time: `{avg}`",
                    f"- best_lap_time: `{best}`",
                    f"- degradation_slope: `{tyre.get('stint_degradation_slope')}`",
                    f"- sample_size: `{tyre.get('sample_size')}`",
                    f"- confidence: `{tyre.get('confidence')}`",
                    f"- projected_remaining_competitive_laps: `{tyre.get('projected_remaining_competitive_laps')}`",
                    "",
                ])

            lines.extend(["## [DRIVER_EVENTS]", ""])
            driver_event_count = 0
            for lap in driver_laps_sorted:
                lap_events = self.get_events_for_lap(lap)
                relevant = [e for e in lap_events if self._event_relates_to_driver(e, driver)]
                if not relevant:
                    continue
                driver_event_count += len(relevant)
                lines.append(f"### [LAP_{lap}_EVENTS]")
                for event in relevant:
                    etype = event.get("type", "event")
                    msg = event.get("message", "no message")
                    lines.append(f"- [{etype}] {msg}")
                lines.append("")
            if driver_event_count == 0:
                lines.append("- none")

            events = self.get_driver_pit_events(driver, max(driver_laps_sorted) if driver_laps_sorted else 0)
            lines.extend(["", "## [PIT_IMPACT]", ""])
            if events:
                for event in events:
                    lap = int(event["lap"])
                    impact = self._pit_impact_by_driver_lap.get(driver, {}).get(lap, {})
                    lines.append(
                        f"- lap `{lap}`: {event.get('from_compound')} -> {event.get('to_compound')} "
                        f"(type={event.get('event_type')}, pit_loss_est={impact.get('pit_loss_estimate')}, "
                        f"net_pos_change={impact.get('net_position_change_after_stop')}, "
                        f"marker={impact.get('undercut_overcut_marker')})"
                    )
            else:
                lines.append("- none")

            # Unambiguous stop-count summary — use this to answer "how many stops" questions.
            # Explains in-lap/out-lap pairing so the model never double-counts adjacent pit flags.
            lines.extend(["", "## [PIT_STOP_SUMMARY]", ""])
            lines.append(
                "- IMPORTANT: a single physical pit stop always spans TWO consecutive laps: "
                "the IN-LAP (car enters pitlane, PitInTime recorded) and the OUT-LAP "
                "(car exits pitlane, PitOutTime recorded, new stint starts). "
                "Both laps show a pit flag — they are ONE stop, not two. "
                "Count stops by the number of entries below, not by pit flags in PACE_SUMMARY."
            )
            lines.append(f"- total_physical_stops: `{len(events)}`")
            lines.append(f"- total_stints: `{len(stint_groups)}`")
            if events:
                lines.append("")
                for i, event in enumerate(events, 1):
                    ev_lap = int(event["lap"])
                    ev_type = str(event.get("event_type", ""))
                    # stint_change fires on the out-lap; pit_in_flag fires on the in-lap.
                    if ev_type == "stint_change":
                        inlap, outlap = ev_lap - 1, ev_lap
                    else:
                        inlap, outlap = ev_lap, ev_lap + 1
                    impact = self._pit_impact_by_driver_lap.get(driver, {}).get(ev_lap, {})
                    lines.append(
                        f"- stop_{i}: in-lap=`{inlap}`, out-lap=`{outlap}`, "
                        f"{event.get('from_compound')} -> {event.get('to_compound')}, "
                        f"pit_loss_est=`{impact.get('pit_loss_estimate')}`, "
                        f"net_pos_change=`{impact.get('net_position_change_after_stop')}`"
                    )
            else:
                lines.append("- (no pit stops recorded)")

            driver_file.write_text("\n".join(lines) + "\n", encoding="utf-8")

        index_file = race_dir / "README.md"
        index_lines = [
            f"# Lap Feature Store Export — {event_name} ({year} R{round_number})",
            "",
            "## Files",
            "",
            f"- Per-lap snapshots: `laps/` ({len(all_laps)} files)",
            f"- Per-driver timelines: `drivers/` ({len(self._lap_features)} files)",
            "",
            "## Field Semantics (for AI)",
            "",
            "- `PosDeltaStart`: current position minus first observed position (negative means gained places).",
            "- `GapLead`, `GapAhead`, `GapBehind`: cumulative race-time deltas in seconds at this lap.",
            "- `Pace3`, `Pace5`: rolling valid-lap averages over last 3/5 laps.",
            "- `DeltaStintBest`: current lap time minus best valid lap in current stint.",
            "- `PaceStd5`: sample standard deviation over last 5 valid laps (consistency).",
            "- `Trend5`: linear pace slope over last 5 valid laps (positive means getting slower).",
            "- `PhaseTags`: race context tags (`green`, `vsc`, `sc`, `restart_window`, `post_pit_outlap`).",
            "- `Reliability`: confidence label and score derived from quality flags and phase conditions.",
            "- `Pit Impact`: deterministic stop-impact proxy (pit loss estimate, net position change, marker).",
            "- `pit_in` / `pit_out` flags: ONE physical stop spans TWO adjacent laps — the IN-LAP "
            "  (`pit_in=True`, car enters pitlane) and the OUT-LAP (`pit_out=True`, new stint begins). "
            "  Both laps show a pit flag; they are the SAME stop. Never count them separately.",
            "- `[PIT_STOP_SUMMARY]` in each driver file: authoritative stop count and in-lap/out-lap pairs. "
            "  Always use `total_physical_stops` from there to answer 'how many stops' questions.",
            "",
            "## Prompting Guidance",
            "",
            "- Per lap: use `WEATHER` (if present), `DRIVER_FEATURES`, then `EVENTS`.",
            "- Per driver file: read `PACE_SUMMARY` and `STINT_BLOCKS` for tyre and degradation.",
            "- Use per-lap `EVENTS` and per-driver `PIT_IMPACT` for tactical causality.",
            "- For pit stop count: use `[PIT_STOP_SUMMARY]` → `total_physical_stops` only.",
            "- Prefer concise derived sections before scanning full tables.",
            "",
            "## Token Budget Strategy",
            "",
            "- Include selected driver timeline + latest lap snapshots first.",
            "- Use full race corpus only when broad race-level synthesis is required.",
            "",
        ]
        index_file.write_text("\n".join(index_lines), encoding="utf-8")

        return race_dir
