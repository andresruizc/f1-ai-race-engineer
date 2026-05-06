"""Team colours for charts and replay (no Streamlit dependency)."""

from __future__ import annotations

# Team colours aligned with 2025 liveries
TEAM_COLORS: dict[str, str] = {
    "McLaren": "#FF8000",
    "Red Bull Racing": "#3671C6",
    "Mercedes": "#27F4D2",
    "Ferrari": "#E8002D",
    "Aston Martin": "#229971",
    "Alpine": "#0093CC",
    "Williams": "#64C4FF",
    "Racing Bulls": "#6692FF",
    "RB": "#6692FF",
    "AlphaTauri": "#5E8FAA",
    "Kick Sauber": "#52E252",
    "Alfa Romeo": "#C92D4B",
    "Haas F1 Team": "#B6BABD",
}


def team_color(team_name: str) -> str:
    """Return the hex colour for a team, with a grey fallback."""
    return TEAM_COLORS.get(team_name, "#888888")
