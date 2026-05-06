"""Race data endpoints — schedules, load, standings, position history, track status, drivers."""

import asyncio
from datetime import UTC, datetime

import fastf1
import pandas as pd
from fastapi import APIRouter, HTTPException, Query
from fastf1.exceptions import DataNotLoadedError
from loguru import logger
from pydantic import BaseModel

from src.api.services import RaceService
from src.utils.config import settings

router = APIRouter()


def _race_session_start_utc(row: pd.Series) -> datetime | None:
    """Scheduled race session start in UTC (from FastF1 schedule)."""
    ts = row.get("Session5DateUtc")
    if ts is not None and pd.notna(ts):
        t = pd.Timestamp(ts)
        if t.tzinfo is None:
            t = t.tz_localize("UTC")
        else:
            t = t.tz_convert("UTC")
        return t.to_pydatetime()
    ts = row.get("EventDate")
    if ts is not None and pd.notna(ts):
        return pd.Timestamp(ts).tz_localize("UTC").to_pydatetime()
    return None


def _session_start_utc_iso(row: pd.Series) -> str | None:
    start = _race_session_start_utc(row)
    if start is None:
        return None
    return start.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


class LoadRaceRequest(BaseModel):
    year: int
    round_number: int


@router.get("/schedules/{year}")
async def get_schedule(year: int) -> list[dict]:
    """Return list of races for a given year.

    Returns:
        List of dicts with round number, name, and country.
    """
    min_year = settings.get("fastf1", {}).get("min_year", 2018)
    max_year = settings.get("fastf1", {}).get("max_year", 2026)

    if year < min_year or year > max_year:
        raise HTTPException(
            status_code=400,
            detail=f"Year must be between {min_year} and {max_year}",
        )

    try:
        schedule = fastf1.get_event_schedule(year)
        races = []
        for _, row in schedule.iterrows():
            round_num = int(row["RoundNumber"])
            if round_num == 0:
                continue  # Skip pre-season testing
            races.append({
                "round": round_num,
                "name": str(row.get("EventName", "")),
                "country": str(row.get("Country", "")),
                "location": str(row.get("Location", "")),
                "session_start_utc": _session_start_utc_iso(row),
            })
        return races
    except Exception as e:
        logger.error("Failed to get schedule for {}: {}", year, e)
        raise HTTPException(status_code=500, detail=f"Could not load schedule: {e}") from e


async def _precompute_replay_background(state) -> None:
    """Pre-compute replay frames in background so the first frontend request is a cache hit.

    Uses _get_or_build_replay so this task and any concurrent frontend requests all share
    the same asyncio Task — only one thread ever runs at a time.
    """
    from src.api.routes.dashboard import (
        _REPLAY_CACHE,
        _REPLAY_CACHE_VERSION,
        _REPLAY_IN_FLIGHT,
        _get_or_build_replay,
    )

    interval = 0.1
    cache_key = (
        int(state.year),
        str(state.event_name),
        str(state.circuit_name),
        round(interval, 3),
        _REPLAY_CACHE_VERSION,
    )
    if cache_key in _REPLAY_CACHE or cache_key in _REPLAY_IN_FLIGHT:
        return
    logger.info("Background: pre-computing replay for {} {}", state.event_name, state.year)
    try:
        await _get_or_build_replay(state, interval, cache_key)
        logger.info("Background: replay ready for {} {}", state.event_name, state.year)
    except Exception as exc:
        logger.error("Background: replay pre-computation failed: {}", exc)


@router.post("/load")
async def load_race(request: LoadRaceRequest) -> dict:
    """Load a race session from FastF1. Returns session metadata.

    This is slow on first load (~10-30s) because FastF1 downloads data.
    Subsequent loads of the same race are cached.

    After loading, the session snapshot (circuit info, telemetry track shape, etc.)
    is extracted in a thread so it is ready before any frontend requests arrive —
    this eliminates GIL contention that previously caused ECONNRESET errors.
    Then the replay data is pre-computed in a background subprocess so the
    Race Replay and Race Engineer tabs load instantly.
    """
    min_year = settings.get("fastf1", {}).get("min_year", 2018)
    max_year = settings.get("fastf1", {}).get("max_year", 2026)
    if request.year < min_year or request.year > max_year:
        raise HTTPException(
            status_code=400,
            detail=f"Year must be between {min_year} and {max_year}",
        )

    try:
        schedule = fastf1.get_event_schedule(request.year)
        match = schedule[schedule["RoundNumber"] == request.round_number]
        if match.empty:
            raise HTTPException(
                status_code=404,
                detail=f"There is no round {request.round_number} in the {request.year} calendar.",
            )
        start = _race_session_start_utc(match.iloc[0])
        now = datetime.now(UTC)
        if start is not None and now < start:
            when = start.astimezone(UTC).strftime("%d %b %Y, %H:%M UTC")
            raise HTTPException(
                status_code=400,
                detail=(
                    f"This Grand Prix is not until {when}. "
                    "Timing data and replay unlock here after the race has been run."
                ),
            )
    except HTTPException:
        raise
    except Exception as exc:
        logger.warning("Schedule pre-check skipped (continuing with load): {}", exc)

    try:
        service = RaceService.get_instance()
        metadata = await service.load_race(request.year, request.round_number)

        try:
            from src.api.routes.dashboard import _warm_snapshot_cache
            await asyncio.to_thread(_warm_snapshot_cache, service.race_state)
        except Exception as exc:
            logger.warning("Snapshot pre-build failed (will retry later): {}", exc)

        asyncio.create_task(_precompute_replay_background(service.race_state))
        return metadata
    except HTTPException:
        raise
    except DataNotLoadedError as exc:
        logger.error("FastF1 session has no loadable timing data: {}", exc)
        raise HTTPException(
            status_code=400,
            detail=(
                "No timing data is available for this race yet. "
                "If the Grand Prix has not happened yet, choose an earlier round; "
                "otherwise wait for Formula 1 data to sync and try again."
            ),
        ) from exc
    except Exception as e:
        logger.error("Failed to load race: {}", e)
        raise HTTPException(status_code=500, detail=f"Could not load race data: {e}") from e


@router.get("/current")
async def get_current_race() -> dict | None:
    """Return metadata for the currently cached race, if any."""
    service = RaceService.get_instance()
    if not service.is_loaded:
        return None
    return service.race_state.get_metadata()


@router.get("/standings")
async def get_standings(lap: int = Query(..., ge=1, description="Lap number")) -> list[dict]:
    """Get race standings as of a specific lap."""
    service = RaceService.get_instance()
    if not service.is_loaded:
        raise HTTPException(status_code=400, detail="No race loaded.")
    return service.race_state.get_standings(lap)


@router.get("/position-history")
async def get_position_history(
    lap: int = Query(..., ge=1, description="Up to this lap"),
) -> dict:
    """Get position history for all drivers up to a specific lap (for charts)."""
    service = RaceService.get_instance()
    if not service.is_loaded:
        raise HTTPException(status_code=400, detail="No race loaded.")
    return service.race_state.get_position_history(lap)


@router.get("/track-status")
async def get_track_status(
    lap: int = Query(..., ge=1, description="As of this lap"),
) -> dict:
    """Get current track status and weather."""
    service = RaceService.get_instance()
    if not service.is_loaded:
        raise HTTPException(status_code=400, detail="No race loaded.")

    track = service.race_state.get_track_status(lap)
    weather = service.race_state.get_weather(lap)

    return {"status": track["current"], "history": track["history"], "weather": weather}


@router.get("/drivers")
async def get_drivers() -> list[dict]:
    """Get list of drivers with team info and colors."""
    service = RaceService.get_instance()
    if not service.is_loaded:
        raise HTTPException(status_code=400, detail="No race loaded.")

    return [
        {
            "code": code,
            "name": info["name"],
            "team": info["team"],
            "color": info["color"],
            "headshot": info.get("headshot") or "",
        }
        for code, info in service.race_state.drivers.items()
    ]
