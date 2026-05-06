"""Loads a FastF1 session and builds a structured, queryable race state.

Core design: everything is queryable "as of lap N" — filter the laps DataFrame
to LapNumber <= current_lap before answering any question.
"""

from typing import Any

import fastf1
import numpy as np
import pandas as pd
from loguru import logger

from src.features.lap_feature_store import LapFeatureStore
from src.utils.config import settings


def _td_to_seconds(td: pd.Timedelta | None) -> float | None:
    """Convert a Timedelta to seconds, returning None for NaT."""
    if pd.notna(td):
        return round(td.total_seconds(), 3)
    return None


def _format_lap_time(seconds: float | None) -> str | None:
    """Format seconds as M:SS.mmm string."""
    if seconds is None:
        return None
    mins = int(seconds // 60)
    secs = seconds - mins * 60
    return f"{mins}:{secs:06.3f}"


class RaceState:
    """Holds all processed race data and exposes query methods.

    Every query method accepts an as_of_lap parameter that filters data
    to only include information up to that lap.
    """

    def __init__(self, year: int, round_number: int) -> None:
        """Load a FastF1 race session and prepare data structures.

        Args:
            year: Season year (e.g. 2024).
            round_number: Round number within the season.
        """
        cache_dir = settings.get("fastf1", {}).get("cache_dir", "data/.fastf1_cache")
        fastf1.Cache.enable_cache(cache_dir)

        logger.info("Loading FastF1 session: year={}, round={}", year, round_number)
        self.session = fastf1.get_session(year, round_number, "R")
        self.session.load()
        logger.info("Session loaded successfully")

        self.laps: pd.DataFrame = self.session.laps
        self.results: pd.DataFrame = self.session.results
        self.weather_data: pd.DataFrame = self.session.weather_data
        self.track_status_data: pd.DataFrame = self.session.track_status

        self.total_laps: int = int(self.laps["LapNumber"].max())
        self.event_name: str = str(self.session.event["EventName"])
        self.circuit_name: str = str(self.session.event["Location"])
        self.country: str = str(self.session.event["Country"])
        self.year: int = year
        self.round_number: int = round_number

        # Driver info mapping: code -> {name, team, color}
        self.drivers: dict[str, dict[str, str]] = {}
        try:
            color_map = fastf1.plotting.get_driver_color_mapping(self.session)
        except Exception:
            color_map = {}

        for _, row in self.results.iterrows():
            code = str(row["Abbreviation"])
            self.drivers[code] = {
                "name": str(row.get("FullName", code)),
                "team": str(row.get("TeamName", "Unknown")),
                "color": color_map.get(code, "#CCCCCC"),
                "grid_position": int(row["GridPosition"]) if pd.notna(row.get("GridPosition")) else None,
                "headshot": str(row.get("HeadshotUrl", "")) if pd.notna(row.get("HeadshotUrl")) else "",
            }

        # Precompute cumulative times for gap calculations
        self._cumulative_times = self._compute_cumulative_times()
        # Precompute deterministic lap features for fast, structured tool queries
        self.feature_store = LapFeatureStore(
            self.laps,
            self.drivers,
            self.weather_data,
            self.session.race_control_messages,
        )
        self.feature_store_export_dir: str | None = None
        feature_export_cfg = settings.get("features", {}).get("lap_store_export", {})
        if bool(feature_export_cfg.get("enabled", False)):
            output_dir = feature_export_cfg.get("output_dir", "data/lap_feature_store")
            export_dir = self.feature_store.export_markdown_bundle(
                output_dir=output_dir,
                year=self.year,
                round_number=round_number,
                event_name=self.event_name,
            )
            self.feature_store_export_dir = str(export_dir)
            logger.info("LapFeatureStore markdown exported to {}", export_dir)

        logger.info(
            "Race state ready: {} {} — {} laps, {} drivers",
            self.event_name,
            self.year,
            self.total_laps,
            len(self.drivers),
        )

    # ------------------------------------------------------------------
    # Metadata
    # ------------------------------------------------------------------

    def get_metadata(self) -> dict[str, Any]:
        """Return session metadata for the frontend."""
        drivers_list = [
            {
                "code": code,
                "name": info["name"],
                "team": info["team"],
                "color": info["color"],
                "headshot": info.get("headshot", ""),
            }
            for code, info in self.drivers.items()
        ]
        return {
            "total_laps": self.total_laps,
            "circuit": self.circuit_name,
            "country": self.country,
            "event_name": self.event_name,
            "year": self.year,
            "round_number": self.round_number,
            "drivers": drivers_list,
        }

    # ------------------------------------------------------------------
    # Standings
    # ------------------------------------------------------------------

    def get_standings(self, as_of_lap: int) -> list[dict[str, Any]]:
        """Current positions with driver, team, tyre, gap to leader.

        Args:
            as_of_lap: Only consider data up to this lap number.
        """
        lap_data = self.laps[self.laps["LapNumber"] == as_of_lap].copy()
        if lap_data.empty:
            return []

        lap_data = lap_data.sort_values("Position")
        standings = []
        leader_cum_time = None

        for _, row in lap_data.iterrows():
            driver = str(row["Driver"])
            cum_time = self._cumulative_times.get(driver, {}).get(as_of_lap)

            if leader_cum_time is None and cum_time is not None:
                leader_cum_time = cum_time

            gap = None
            if cum_time is not None and leader_cum_time is not None:
                gap = round(cum_time - leader_cum_time, 3)

            standings.append({
                "position": int(row["Position"]) if pd.notna(row["Position"]) else None,
                "driver": driver,
                "team": self.drivers.get(driver, {}).get("team", "Unknown"),
                "compound": str(row["Compound"]) if pd.notna(row.get("Compound")) else None,
                "tyre_age": int(row["TyreLife"]) if pd.notna(row.get("TyreLife")) else None,
                "gap_to_leader": gap,
                "last_lap_time": _td_to_seconds(row["LapTime"]),
                "last_lap_time_str": _format_lap_time(_td_to_seconds(row["LapTime"])),
            })

        return standings

    def get_position_neighbors(self, driver_code: str, as_of_lap: int) -> dict[str, Any]:
        """Get immediate ahead/behind cars and gaps for a driver at a lap."""
        standings = self.get_standings(as_of_lap)
        if not standings:
            return {"error": f"No standings data for lap {as_of_lap}"}

        driver_idx = next(
            (idx for idx, row in enumerate(standings) if row.get("driver") == driver_code),
            None,
        )
        if driver_idx is None:
            return {"error": f"Driver {driver_code} not found in standings on lap {as_of_lap}"}

        current = standings[driver_idx]
        ahead = standings[driver_idx - 1] if driver_idx > 0 else None
        behind = standings[driver_idx + 1] if driver_idx < len(standings) - 1 else None

        gap_to_ahead = None
        if ahead:
            gap_data = self.get_gap_to_driver(driver_code, ahead["driver"], as_of_lap, last_n=3)
            gap_to_ahead = gap_data.get("gap")

        gap_to_behind = None
        if behind:
            gap_data = self.get_gap_to_driver(behind["driver"], driver_code, as_of_lap, last_n=3)
            gap_to_behind = gap_data.get("gap")

        return {
            "driver": driver_code,
            "lap": as_of_lap,
            "position": current.get("position"),
            "ahead_driver": ahead["driver"] if ahead else None,
            "ahead_position": ahead.get("position") if ahead else None,
            "gap_to_ahead": gap_to_ahead,
            "behind_driver": behind["driver"] if behind else None,
            "behind_position": behind.get("position") if behind else None,
            "gap_to_behind": gap_to_behind,
        }

    # ------------------------------------------------------------------
    # Driver info
    # ------------------------------------------------------------------

    def get_driver_info(self, driver_code: str, as_of_lap: int) -> dict[str, Any]:
        """Detailed info for a single driver as of the given lap."""
        driver_laps = self.laps[
            (self.laps["Driver"] == driver_code) & (self.laps["LapNumber"] <= as_of_lap)
        ]
        if driver_laps.empty:
            return {"error": f"No data for driver {driver_code} up to lap {as_of_lap}"}

        current_lap = driver_laps[driver_laps["LapNumber"] == as_of_lap]
        if current_lap.empty:
            current_lap = driver_laps.iloc[[-1]]
        current = current_lap.iloc[0]

        # Recent lap times (last 3) from deterministic feature store
        recent_times = [
            {
                "lap": f["lap"],
                "time": f["lap_time"],
                "time_str": f["lap_time_str"],
            }
            for f in self.feature_store.get_driver_lap_features(driver_code, as_of_lap, last_n=3)
        ]

        # Best lap
        valid_laps = driver_laps[driver_laps["LapTime"].notna()]
        best_time = _td_to_seconds(valid_laps["LapTime"].min()) if not valid_laps.empty else None

        # Pit stop count
        pit_stops = driver_laps[driver_laps["PitInTime"].notna()]

        return {
            "driver": driver_code,
            "name": self.drivers.get(driver_code, {}).get("name", driver_code),
            "team": self.drivers.get(driver_code, {}).get("team", "Unknown"),
            "position": int(current["Position"]) if pd.notna(current["Position"]) else None,
            "compound": str(current["Compound"]) if pd.notna(current.get("Compound")) else None,
            "tyre_age": int(current["TyreLife"]) if pd.notna(current.get("TyreLife")) else None,
            "stint": int(current["Stint"]) if pd.notna(current.get("Stint")) else None,
            "total_pit_stops": len(pit_stops),
            "recent_lap_times": recent_times,
            "best_lap_time": best_time,
            "best_lap_time_str": _format_lap_time(best_time),
            "grid_position": self.drivers.get(driver_code, {}).get("grid_position"),
        }

    # ------------------------------------------------------------------
    # Lap times
    # ------------------------------------------------------------------

    def get_lap_times(
        self, driver_code: str, as_of_lap: int, last_n: int | None = 5
    ) -> dict[str, Any]:
        """Lap time history for a driver.

        Args:
            driver_code: Three-letter driver code.
            as_of_lap: Only consider laps up to this number.
            last_n: Number of recent laps to return. None = all laps.
        """
        features = self.feature_store.get_driver_lap_features(driver_code, as_of_lap, last_n=last_n)

        laps_list = []
        valid_times = []
        for f in features:
            laps_list.append({
                "lap": f["lap"],
                "time": f["lap_time"],
                "time_str": f["lap_time_str"],
                "sector1": f["sector1"],
                "sector2": f["sector2"],
                "sector3": f["sector3"],
                "compound": f["compound"],
            })
            if f["lap_time"] is not None:
                valid_times.append(f["lap_time"])

        avg_pace = round(sum(valid_times) / len(valid_times), 3) if valid_times else None
        best = round(min(valid_times), 3) if valid_times else None

        return {
            "driver": driver_code,
            "laps": laps_list,
            "average_pace": avg_pace,
            "average_pace_str": _format_lap_time(avg_pace),
            "best_lap": best,
            "best_lap_str": _format_lap_time(best),
        }

    def get_driver_current_turn(self, driver_code: str, as_of_lap: int) -> dict[str, Any]:
        """Best-effort current-turn lookup for chat context.

        Chat requests currently provide lap-level state, not intra-lap timestamp/position.
        Exact turn cannot be determined reliably from lap number alone.
        """
        driver_laps = self.laps[
            (self.laps["Driver"] == driver_code) & (self.laps["LapNumber"] <= as_of_lap)
        ]
        if driver_laps.empty:
            return {"error": f"No data for driver {driver_code} up to lap {as_of_lap}"}

        return {
            "driver": driver_code,
            "lap": as_of_lap,
            "turn": None,
            "confidence": "low",
            "reason": (
                "Exact turn is unavailable from lap-level chat context. "
                "Need live position sample (session timestamp + XY/Distance) to resolve turn."
            ),
        }

    # ------------------------------------------------------------------
    # Pit stops
    # ------------------------------------------------------------------

    def get_pit_stops(self, driver_code: str, as_of_lap: int) -> list[dict[str, Any]]:
        """List canonical pit stops for a driver up to the given lap.

        The feature store can emit both:
          - pit_in_flag (entry marker)
          - stint_change (confirmed stop on next lap)
        For strategy/QA we should count one physical stop, so we prefer
        stint_change and keep pit_in_flag only as fallback when no paired
        stint_change exists.
        """
        raw_events = self.feature_store.get_driver_pit_events(driver_code, as_of_lap)
        if not raw_events:
            return []

        events = sorted(raw_events, key=lambda e: int(e.get("lap", 0)))
        stint_change_laps = {
            int(e.get("lap"))
            for e in events
            if str(e.get("event_type", "")).strip().lower() == "stint_change"
            and e.get("lap") is not None
        }

        canonical: list[dict[str, Any]] = []
        for event in events:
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

    # ------------------------------------------------------------------
    # Stint summary
    # ------------------------------------------------------------------

    def get_stints(self, driver_code: str, as_of_lap: int) -> list[dict[str, Any]]:
        """Stint breakdown for a driver."""
        driver_laps = self.laps[
            (self.laps["Driver"] == driver_code) & (self.laps["LapNumber"] <= as_of_lap)
        ].sort_values("LapNumber")

        if driver_laps.empty:
            return []

        stints = []
        for stint_num, group in driver_laps.groupby("Stint"):
            compound = group["Compound"].iloc[0] if pd.notna(group["Compound"].iloc[0]) else None
            start_lap = int(group["LapNumber"].min())
            end_lap = int(group["LapNumber"].max())
            num_laps = end_lap - start_lap + 1

            # Average pace excluding lap 1 and outliers
            valid = group[(group["LapTime"].notna()) & (group["LapNumber"] > 1)]
            if not valid.empty:
                times = valid["LapTime"].apply(lambda x: x.total_seconds())
                avg = round(times.mean(), 3)
                best = round(times.min(), 3)
            else:
                avg = None
                best = None

            # Degradation: linear fit of lap time vs tyre life
            deg_rate = self._compute_degradation(valid)

            stints.append({
                "stint": int(stint_num),
                "compound": str(compound) if compound else None,
                "start_lap": start_lap,
                "end_lap": end_lap,
                "num_laps": num_laps,
                "average_pace": avg,
                "average_pace_str": _format_lap_time(avg),
                "best_lap": best,
                "best_lap_str": _format_lap_time(best),
                "degradation_rate": deg_rate,
            })

        return stints

    # ------------------------------------------------------------------
    # Tyre degradation
    # ------------------------------------------------------------------

    def get_tyre_degradation(self, driver_code: str, as_of_lap: int) -> dict[str, Any]:
        """Degradation rate for the driver's current stint."""
        driver_laps = self.laps[
            (self.laps["Driver"] == driver_code) & (self.laps["LapNumber"] <= as_of_lap)
        ].sort_values("LapNumber")

        if driver_laps.empty:
            return {"error": f"No data for {driver_code}"}

        current_stint = driver_laps["Stint"].iloc[-1]
        stint_laps = driver_laps[driver_laps["Stint"] == current_stint]
        valid = stint_laps[(stint_laps["LapTime"].notna()) & (stint_laps["LapNumber"] > 1)]

        deg_rate = self._compute_degradation(valid)
        severity = "low"
        if deg_rate is not None:
            if deg_rate >= 0.10:
                severity = "high"
            elif deg_rate >= 0.05:
                severity = "medium"

        compound = str(stint_laps["Compound"].iloc[0]) if pd.notna(stint_laps["Compound"].iloc[0]) else None

        return {
            "driver": driver_code,
            "stint": int(current_stint),
            "compound": compound,
            "stint_laps": len(stint_laps),
            "degradation_rate": deg_rate,
            "severity": severity,
        }

    # ------------------------------------------------------------------
    # Gaps
    # ------------------------------------------------------------------

    def get_gap_to_driver(
        self, driver_a: str, driver_b: str, as_of_lap: int, last_n: int = 5
    ) -> dict[str, Any]:
        """Gap between two drivers and trend."""
        cum_a = self._cumulative_times.get(driver_a, {})
        cum_b = self._cumulative_times.get(driver_b, {})

        time_a = cum_a.get(as_of_lap)
        time_b = cum_b.get(as_of_lap)

        if time_a is None or time_b is None:
            return {
                "driver_a": driver_a,
                "driver_b": driver_b,
                "gap": None,
                "ahead": None,
                "trend": None,
            }

        gap = round(time_a - time_b, 3)
        ahead = driver_b if gap > 0 else driver_a

        # Trend over last N laps
        gaps = []
        for lap in range(max(1, as_of_lap - last_n + 1), as_of_lap + 1):
            a = cum_a.get(lap)
            b = cum_b.get(lap)
            if a is not None and b is not None:
                gaps.append(a - b)

        trend = None
        rate = None
        if len(gaps) >= 2:
            delta = gaps[-1] - gaps[0]
            rate = round(delta / (len(gaps) - 1), 3)
            if abs(delta) < 0.1:
                trend = "stable"
            elif delta > 0:
                trend = "increasing"
            else:
                trend = "decreasing"

        return {
            "driver_a": driver_a,
            "driver_b": driver_b,
            "gap": abs(gap),
            "ahead": ahead,
            "trend": trend,
            "rate_per_lap": rate,
        }

    # ------------------------------------------------------------------
    # Track status
    # ------------------------------------------------------------------

    def get_track_status(self, as_of_lap: int) -> dict[str, Any]:
        """Current track status and history of changes."""
        status_map = {
            "1": "Green",
            "2": "Yellow",
            "4": "Safety Car",
            "5": "Red Flag",
            "6": "VSC",
            "7": "VSC Ending",
        }

        # Map track status changes to approximate lap numbers
        history = []
        if not self.track_status_data.empty:
            for _, row in self.track_status_data.iterrows():
                code = str(row["Status"])
                status_name = status_map.get(code, f"Unknown ({code})")
                msg = str(row.get("Message", ""))
                # Approximate lap from session time
                lap_approx = self._time_to_lap(row["Time"]) if pd.notna(row.get("Time")) else None
                if lap_approx is not None and lap_approx <= as_of_lap:
                    history.append({
                        "lap": lap_approx,
                        "status": status_name,
                        "message": msg,
                    })

        current = history[-1]["status"] if history else "Green"
        return {"current": current, "history": history}

    # ------------------------------------------------------------------
    # Weather
    # ------------------------------------------------------------------

    def get_weather(self, as_of_lap: int) -> dict[str, Any]:
        """Weather conditions at the given lap."""
        cached = self.feature_store.get_weather_for_lap(as_of_lap)
        if cached is not None:
            return cached

        if self.weather_data.empty:
            return {"error": "No weather data available"}

        # Find the weather sample closest to the lap completion time
        lap_rows = self.laps[self.laps["LapNumber"] == as_of_lap]
        if lap_rows.empty:
            return {"error": f"No lap data for lap {as_of_lap}"}

        lap_time = lap_rows["Time"].dropna().iloc[0] if not lap_rows["Time"].dropna().empty else None
        if lap_time is None:
            # Fallback: use the latest weather sample
            weather_row = self.weather_data.iloc[-1]
        else:
            idx = (self.weather_data["Time"] - lap_time).abs().idxmin()
            weather_row = self.weather_data.loc[idx]

        return {
            "air_temp": round(float(weather_row["AirTemp"]), 1) if pd.notna(weather_row.get("AirTemp")) else None,
            "track_temp": round(float(weather_row["TrackTemp"]), 1) if pd.notna(weather_row.get("TrackTemp")) else None,
            "humidity": round(float(weather_row["Humidity"]), 1) if pd.notna(weather_row.get("Humidity")) else None,
            "wind_speed": round(float(weather_row["WindSpeed"]), 1) if pd.notna(weather_row.get("WindSpeed")) else None,
            "rainfall": bool(weather_row.get("Rainfall", False)),
        }

    # ------------------------------------------------------------------
    # Race summary
    # ------------------------------------------------------------------

    def get_race_summary(self, as_of_lap: int) -> dict[str, Any]:
        """Key events: pit stops, safety cars, retirements, position changes from grid."""
        # Collect pit stops
        all_pits = []
        for driver in self.drivers:
            for stop in self.get_pit_stops(driver, as_of_lap):
                all_pits.append({"driver": driver, **stop})

        # Safety car laps
        track = self.get_track_status(as_of_lap)
        sc_events = [e for e in track["history"] if e["status"] in ("Safety Car", "VSC", "Red Flag")]

        # Retirements — drivers who stopped completing laps
        retirements = []
        for driver in self.drivers:
            driver_laps = self.laps[
                (self.laps["Driver"] == driver) & (self.laps["LapNumber"] <= as_of_lap)
            ]
            if not driver_laps.empty:
                last_lap = int(driver_laps["LapNumber"].max())
                if last_lap < as_of_lap:
                    retirements.append({"driver": driver, "last_lap": last_lap})

        # Position changes from grid
        standings = self.get_standings(as_of_lap)
        movers = []
        for entry in standings:
            grid = self.drivers.get(entry["driver"], {}).get("grid_position")
            if grid is not None and entry["position"] is not None:
                change = grid - entry["position"]
                if abs(change) >= 2:
                    movers.append({
                        "driver": entry["driver"],
                        "grid": grid,
                        "current": entry["position"],
                        "change": change,
                    })

        return {
            "lap": as_of_lap,
            "total_laps": self.total_laps,
            "pit_stops": all_pits,
            "safety_cars": sc_events,
            "retirements": retirements,
            "position_movers": sorted(movers, key=lambda x: abs(x["change"]), reverse=True),
        }

    # ------------------------------------------------------------------
    # Strategy options
    # ------------------------------------------------------------------

    def get_strategy_options(self, driver_code: str, as_of_lap: int) -> dict[str, Any]:
        """Available compounds and when competitors might pit."""
        stints = self.get_stints(driver_code, as_of_lap)
        used_compounds = {s["compound"] for s in stints if s["compound"]}
        all_compounds = {"SOFT", "MEDIUM", "HARD"}
        available = list(all_compounds - used_compounds) or list(all_compounds)

        # Competitors' tyre states
        standings = self.get_standings(as_of_lap)
        competitor_tyres = []
        for entry in standings:
            if entry["driver"] != driver_code:
                competitor_tyres.append({
                    "driver": entry["driver"],
                    "compound": entry["compound"],
                    "tyre_age": entry["tyre_age"],
                    "position": entry["position"],
                })

        remaining_laps = self.total_laps - as_of_lap

        return {
            "driver": driver_code,
            "remaining_laps": remaining_laps,
            "available_compounds": sorted(available),
            "used_compounds": sorted(used_compounds),
            "competitor_tyres": competitor_tyres,
        }

    # ------------------------------------------------------------------
    # Position history (for charts)
    # ------------------------------------------------------------------

    def get_position_history(self, as_of_lap: int) -> dict[str, list[int | None]]:
        """Position at each lap for all drivers, up to as_of_lap."""
        history: dict[str, list[int | None]] = {}
        for driver in self.drivers:
            positions = []
            for lap in range(1, as_of_lap + 1):
                lap_row = self.laps[
                    (self.laps["Driver"] == driver) & (self.laps["LapNumber"] == lap)
                ]
                if not lap_row.empty and pd.notna(lap_row.iloc[0]["Position"]):
                    positions.append(int(lap_row.iloc[0]["Position"]))
                else:
                    positions.append(None)
            history[driver] = positions
        return history

    def get_full_position_history(self) -> dict[str, list[dict[str, Any]]]:
        """Per-lap position for every driver in results (1..total_laps), JSON-serializable.

        Uses string-normalized driver codes so lap rows match ``self.drivers`` reliably.
        """
        if self.total_laps < 1:
            return {}

        laps_df = self.laps
        if laps_df.empty:
            return {d: [{"lap": lap, "position": None} for lap in range(1, self.total_laps + 1)] for d in self.drivers}

        driver_col = laps_df["Driver"].astype(str)
        result: dict[str, list[dict[str, Any]]] = {}
        for driver in self.drivers:
            d = str(driver)
            series: list[dict[str, Any]] = []
            for lap in range(1, self.total_laps + 1):
                mask = (driver_col == d) & (laps_df["LapNumber"] == lap)
                lap_row = laps_df[mask]
                if not lap_row.empty and pd.notna(lap_row.iloc[0].get("Position")):
                    series.append({"lap": lap, "position": int(lap_row.iloc[0]["Position"])})
                else:
                    series.append({"lap": lap, "position": None})
            result[d] = series
        return result

    def get_final_classification(self) -> list[dict[str, Any]]:
        """Official result order: classified by finishing position, then non-finishers."""
        rows: list[tuple[int | None, str, str | None]] = []
        for _, row in self.results.iterrows():
            code = str(row["Abbreviation"])
            pos = row.get("Position")
            p_int: int | None = None
            if pd.notna(pos):
                try:
                    p_int = int(pos)
                except (TypeError, ValueError):
                    p_int = None
            st = row.get("Status")
            status = str(st) if pd.notna(st) else None
            rows.append((p_int, code, status))

        classified = [r for r in rows if r[0] is not None]
        uncls = [r for r in rows if r[0] is None]
        classified.sort(key=lambda r: r[0] or 999)
        return [{"position": p, "driver": c, "status": s} for p, c, s in classified + uncls]

    # ------------------------------------------------------------------
    # Compare drivers
    # ------------------------------------------------------------------

    def compare_drivers(self, driver_a: str, driver_b: str, as_of_lap: int) -> dict[str, Any]:
        """Head-to-head comparison of two drivers."""
        info_a = self.get_driver_info(driver_a, as_of_lap)
        info_b = self.get_driver_info(driver_b, as_of_lap)
        gap = self.get_gap_to_driver(driver_a, driver_b, as_of_lap)
        pace_a = self.get_lap_times(driver_a, as_of_lap, last_n=5)
        pace_b = self.get_lap_times(driver_b, as_of_lap, last_n=5)

        return {
            "driver_a": info_a,
            "driver_b": info_b,
            "gap": gap,
            "pace_comparison": {
                driver_a: {
                    "avg_last_5": pace_a["average_pace"],
                    "avg_last_5_str": pace_a["average_pace_str"],
                },
                driver_b: {
                    "avg_last_5": pace_b["average_pace"],
                    "avg_last_5_str": pace_b["average_pace_str"],
                },
            },
        }

    # ------------------------------------------------------------------
    # Internal helpers
    # ------------------------------------------------------------------

    def _compute_cumulative_times(self) -> dict[str, dict[int, float]]:
        """Precompute cumulative race time per driver per lap."""
        result: dict[str, dict[int, float]] = {}
        for driver in self.laps["Driver"].unique():
            driver_laps = self.laps[self.laps["Driver"] == driver].sort_values("LapNumber")
            cumulative = 0.0
            times: dict[int, float] = {}
            for _, row in driver_laps.iterrows():
                if pd.notna(row["LapTime"]):
                    cumulative += row["LapTime"].total_seconds()
                    times[int(row["LapNumber"])] = round(cumulative, 3)
            result[str(driver)] = times
        return result

    def _compute_degradation(self, valid_laps: pd.DataFrame) -> float | None:
        """Compute tyre degradation rate (seconds per lap) via linear regression."""
        if len(valid_laps) < 3:
            return None
        try:
            x = valid_laps["TyreLife"].values.astype(float)
            y = valid_laps["LapTime"].apply(lambda t: t.total_seconds()).values
            if len(x) < 3 or np.isnan(x).any() or np.isnan(y).any():
                return None
            coeffs = np.polyfit(x, y, 1)
            return round(float(coeffs[0]), 4)
        except Exception:
            return None

    def _time_to_lap(self, session_time: pd.Timedelta) -> int | None:
        """Approximate which lap a session timestamp corresponds to."""
        try:
            completed = self.laps[self.laps["Time"].notna()].copy()
            if completed.empty:
                return None
            idx = (completed["Time"] - session_time).abs().idxmin()
            return int(completed.loc[idx, "LapNumber"])
        except Exception:
            return None
