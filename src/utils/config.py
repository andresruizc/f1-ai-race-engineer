"""Configuration loading for YAML + env var overrides."""

from __future__ import annotations

import copy
import os
from pathlib import Path
from typing import Any

import yaml
from dotenv import load_dotenv

_PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent

# Load repo-root .env regardless of process cwd (uvicorn / make may start elsewhere).
load_dotenv(_PROJECT_ROOT / ".env")
load_dotenv()

_settings_cache: dict[str, Any] | None = None


def _config_path() -> Path:
    return _PROJECT_ROOT / "config" / "settings.yaml"


def _set_nested(config: dict[str, Any], path: list[str], value: Any) -> None:
    """Set value in nested dict, creating intermediate dicts as needed."""
    current: dict[str, Any] = config
    for key in path[:-1]:
        if key not in current or not isinstance(current[key], dict):
            current[key] = {}
        current = current[key]
    current[path[-1]] = value


def _apply_env_overrides(config: dict[str, Any]) -> None:
    """Apply known environment variable overrides."""
    if os.getenv("LLM_MODEL"):
        _set_nested(config, ["llm", "model"], os.getenv("LLM_MODEL"))
    if os.getenv("LLM_PROVIDER"):
        _set_nested(config, ["llm", "provider"], os.getenv("LLM_PROVIDER"))
    if os.getenv("API__CORS_ORIGINS"):
        cors_str = os.getenv("API__CORS_ORIGINS", "")
        _set_nested(
            config,
            ["api", "cors_origins"],
            [origin.strip() for origin in cors_str.split(",") if origin.strip()],
        )
    if os.getenv("LOG_LEVEL"):
        _set_nested(config, ["logging", "level"], os.getenv("LOG_LEVEL"))


def load_settings(yaml_path: Path | None = None) -> dict[str, Any]:
    """Load settings from YAML file, then apply env var overrides."""
    path = yaml_path or _config_path()
    with open(path, encoding="utf-8") as file:
        config = yaml.safe_load(file) or {}

    _apply_env_overrides(config)
    return config


def get_settings(reload: bool = False) -> dict[str, Any]:
    """Return global settings with optional cache reload."""
    global _settings_cache
    if reload or _settings_cache is None:
        _settings_cache = load_settings()
    return _settings_cache


def get_llm_config(profile: str | None = None) -> dict[str, Any]:
    """Return LLM config profile merged with base llm settings."""
    config = get_settings()
    llm = copy.deepcopy(config.get("llm", {}))
    if profile and isinstance(llm.get(profile), dict):
        merged = {**llm, **llm[profile]}
        return merged
    return llm


def get_replay_lap_summary_backward_window() -> int:
    """Default backward lap window for /replay-lap-summary (clamped 0..3)."""
    cfg = get_llm_config("replay_lap_summary")
    raw = cfg.get("backward_lap_window", 1)
    try:
        w = int(raw)
    except (TypeError, ValueError):
        w = 1
    return max(0, min(3, w))


# API keys are always loaded from environment variables.
OPENAI_API_KEY = os.getenv("OPENAI_API_KEY")
ANTHROPIC_API_KEY = os.getenv("ANTHROPIC_API_KEY")
GOOGLE_API_KEY = os.getenv("GOOGLE_API_KEY")
GROQ_API_KEY = os.getenv("GROQ_API_KEY")

# Backward-compatible module-level singleton used across existing code.
settings = get_settings()
