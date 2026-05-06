"""Shared session state helpers for the Streamlit dashboard."""

from __future__ import annotations

import streamlit as st

from src.data_loader import F1DataLoader


def get_loader(year: int = 2025) -> F1DataLoader:
    """Return a cached F1DataLoader instance for the given year."""
    key = f"loader_{year}"
    if key not in st.session_state:
        st.session_state[key] = F1DataLoader(year=year)
    return st.session_state[key]


def get_session(year: int, round_number: int):
    """Return a cached FastF1 session, loading it if needed."""
    key = f"session_{year}_{round_number}"
    if key not in st.session_state:
        loader = get_loader(year)
        st.session_state[key] = loader.load_race(round_number)
    return st.session_state[key]
