<h1 align="center">🏎️ F1 AI Race Engineer</h1>

<p align="center">
  <img src="docs/images/readme-screenshot-race-replay.png" alt="Race replay — track map, standings, lap intelligence" width="92%"/>
</p>

<p align="center">
  Load any completed <strong>F1 weekend</strong> and you get the full picture: <strong>race results</strong>, <strong>tyre strategy</strong>, <strong>position swings</strong>, <strong>weather</strong>, <strong>race control</strong>—all from <strong>FastF1</strong>, all in one place. And with <strong>AI fully integrated</strong>, you can go one step further: ask questions about the race, get insights on every driver, and understand what actually happened—right from the same screen.
</p>

<p align="center">
  <a href="https://www.youtube.com/watch?v=j3c2Ip9utkI">
    <img src="https://img.shields.io/static/v1?label=Video%20walkthrough&logo=youtube&message=Watch%20on%20YouTube&color=FF0000&style=for-the-badge&logoColor=white&scale=2" alt="Video walkthrough — Watch on YouTube" height="44">
  </a>
</p>

## Table of contents

- [Dashboard walkthrough](#dashboard-walkthrough)
- [Quick start](#quick-start)
- [AI capabilities](#ai-capabilities)
- [Choosing LLM models](#choosing-llm-models)
- [If no API key is configured](#if-no-api-key-is-configured)
- [How much does it cost?](#how-much-does-it-cost)
- [Tech stack](#tech-stack)
- [Project structure](#project-structure)
- [Next steps](#next-steps)
- [Acknowledgments](#acknowledgments)
- [About the Creator](#about-the-creator)
- [License](#license)


## Dashboard walkthrough

### Race picker

<p align="center"><img src="docs/images/readme-screenshot-race-picker.png" alt="Race picker — season tabs and circuit cards" width="92%" /></p>

<p align="center"><b>Race picker</b> — seasons <strong>2023–2026</strong>; load a completed round or see when replay unlocks.</p>

- Season / round selector with **circuit cards**; optional **real track outlines** from exported JSON under `frontend/public/track-shapes/`.
- **Change circuit** keeps mounted tabs instead of forcing a full remount.

### Race Overview

<p align="center"><img src="docs/images/readme-screenshot-race-overview.png" alt="Race Overview — podium and results table" width="92%" /></p>

<p align="center"><b>Race Overview</b> — podium, results grid, strategy charts (tab continues below the fold).</p>

- Single tab: **podium** (with headshots when FastF1 provides URLs), **full results** grid (grid delta, points, status), **retirements vs classification** notes.
- **Position history** chart, **tyre strategy** timeline, **stint detail** table.

### Race Replay

<p align="center"><img src="docs/images/readme-screenshot-race-replay.png" alt="Race Replay — track map, standings, lap intelligence" width="92%" /></p>

<p align="center"><b>Race Replay</b> — map, live order, race control, <strong>Lap intelligence</strong>.</p>

- Canvas **track map**, **1× / 2× / 4× / 10×** playback, live **order / gaps / tyres / speed**, **weather** strip, **race control** feed, driver focus cards.
- Map **layers**: **DRS**, **speed heat**, **throttle & brake**, **pit markers** (toggle as you like).
- **Lap intelligence** (headline, events, strategy) with refresh while you scrub.

### Race Engineer

<p align="center"><img src="docs/images/readme-screenshot-race-engineer.png" alt="Race Engineer — replay with pit-wall panels and chat" width="92%" /></p>

<p align="center"><b>Race Engineer</b> — replay + strategy context + focused-driver data cockpit.</p>

- Same replay engine with **focused-driver telemetry**, live classification, and strategy context at the playhead.
- **Pit-wall style panels** (e.g. tyre-phase and decision hints) stay available beside the map.
- **AI chat is currently disabled** in this tab and shows: **"AI Race Engineer feature is coming soon"**.

### Telemetry

<p align="center"><img src="docs/images/readme-screenshot-telemetry.png" alt="Telemetry — compare traces and AI telemetry coach" width="92%" /></p>

<p align="center"><b>Telemetry</b> — multi-driver compare and <strong>AI telemetry</strong> readout.</p>

- Up to **four drivers**, one **lap**; **telemetry-compare** charts (speed, throttle, brake, gear vs distance).
- **AI telemetry insights** (auto-generated for the selection) when an API key is configured.

### Race Summary

<p align="center"><img src="docs/images/readme-screenshot-race-summary.png" alt="Race Summary — AI-generated headline, race story, and lap-by-lap timeline" width="92%" /></p>

<p align="center"><b>Race Summary</b> — AI-generated race headline, narrative, and full lap-by-lap timeline of key moments.</p>

- **AI headline** and short narrative for the loaded grand prix — who dominated, what shaped the result.
- **Timeline**: lap-by-lap beats tagged by type — **INCIDENT**, **BATTLE**, **STRATEGY**, **WEATHER**, **NEUTRAL** — each with a short explanation grounded in the session data.
- Generated from the actual **FastF1 session**, not a generic race description.

### Driver Insights

<p align="center"><img src="docs/images/readme-screenshot-ai-insights.png" alt="Driver Insights — post-race driver Q&A and suggested prompts" width="92%" /></p>

<p align="center"><b>Driver Insights</b> — post-race driver insights with AI; Q&amp;A and suggested prompts.</p>

- Post-race **briefing** package; **regenerate** after you change models or want a fresh take.
- Threaded **Q&A** with **rotating suggested prompts** and **`@driver`**-style completion from final standings.

### Settings

<p align="center"><img src="docs/images/readme-screenshot-settings.png" alt="Settings — cost tracking, token usage, and model selector" width="92%" /></p>

<p align="center"><b>Settings</b> — session cost, token mix, calls by profile, and model override.</p>

- **Model & provider:** **Server defaults** come from [`config/settings.yaml`](config/settings.yaml) in this repo (change that file and **restart the API** to apply; for Docker, **rebuild the API image** if the file is copied in at build time). The **Settings** tab can also set a **per-browser** custom model (see [Choosing LLM models](#choosing-llm-models)); **API keys only** in the API **`.env`**, never in the browser.
- **Usage & cost** for the current session (tokens, estimated USD, per-profile rollups); **Clear session** resets server-side usage stats for that session.

---

## Quick start

Run the stack first; **AI keys and models are optional** and covered in the next sections.

**Working directory:** run **A** and **B** from the **repository root** — the folder that contains this `README.md`.

### A — Docker Compose (recommended)

```bash
# 1) One-time env file (API reads repo-root .env)
cp .env.example .env

# 2) Build & start API + frontend (wait for "healthy" / first build ~3–6 min)
make docker-up

# 3) Open dashboard → pick a completed race (http://localhost:3001/dashboard)
#    macOS: open … / Linux: xdg-open … / or paste the URL in a browser

# 4) Stop stack when finished
make docker-down
```

Then open **[http://localhost:3001/dashboard](http://localhost:3001/dashboard)** for the dashboard · API docs at **[http://localhost:8000/docs](http://localhost:8000/docs)**.

### B — Local development (uv + Node)

```bash
# 1) Install Python + JS deps (once per clone)
make init

cp .env.example .env

# 2) Optional: session data for the picker (example: one round)
uv run f1-data-loader --round 1

# 3) Terminal A — FastAPI (default port from config, often 8002)
make dev-api

# 4) Terminal B — Next.js
make dev-frontend
```

Then open **[http://localhost:3000](http://localhost:3000)** → redirects to **`/dashboard`**.

**Networking:** keep `NEXT_PUBLIC_API_URL` **unset** so the browser hits Next and **`/api/*`** is proxied ([`frontend/.env.example`](frontend/.env.example)). For direct browser → API, add your origin under **`api.cors_origins`** in [`config/settings.yaml`](config/settings.yaml).

#### Without AI vs with AI (quick reference)

| Goal | Configure | UI |
|------|-----------|-----|
| **Without AI** | `.env` from example, **leave provider keys blank** | Replay, overview, telemetry, **Race Engineer data cockpit**; lap intelligence, Driver Insights, AI telemetry, and Race Summary **disabled** |
| **With AI** | At least one key in repo-root `.env` + model ids in `config/settings.yaml` | Same F1 views + LLM tabs + **Settings** usage / cost. Note: **Race Engineer chat is coming soon** (tab stays available for replay/strategy data). |

---

## AI capabilities

| Surface | Role for you | What the model gets (short) |
|---------|----------------|------------------------------|
| **Race Engineer** | Focused-driver **replay + strategy cockpit** (chat coming soon) | Live race-state data for the selected driver (position, gaps, tyres, sectors, stint context) at the playhead. **AI chat is currently disabled in UI** and marked "coming soon". |
| **Lap intelligence** | Short **lap headline** while you **scrub** | **Lap markdown** for current lap + **prior laps** only (`llm.replay_lap_summary.backward_lap_window` in [`config/settings.yaml`](config/settings.yaml))—narrow window saves tokens. |
| **Telemetry AI** | Plain-language read for **≤4 drivers**, one **lap** | **Structured summary** of traces—not raw high-rate dumps. |
| **Driver Insights** | Post-race **briefing** + **Q&A**, suggested prompts, **`@driver`** picks | **Markdown race context**; prompts demand **evidence-only**; **Regenerate** after model changes. |
| **Settings** | **Defaults vs custom** provider/model; **usage / $** | **No prompts**—pick **provider + model** for **this browser** while **API keys stay on the server** only. **Session usage** (tokens, rough USD), **reset** when you want a clean tally, and **live-updating** totals while the panel stays open. |

**LiteLLM:** [`config/settings.yaml`](config/settings.yaml) routes **per feature** (`llm.model`, `replay_lap_summary`, `router`, `direct`, …)—e.g. **cheap** router + lap blurbs, **stronger** model for chat / Driver Insights. [Providers →](https://docs.litellm.ai/docs/providers)

## Choosing LLM models

#### Where to change models (repo vs Settings UI)

| Goal | What to edit |
|------|----------------|
| **Shared defaults** for everyone (Docker, deploys, other developers) | **[`config/settings.yaml`](config/settings.yaml)** — top-level `llm.provider` / `llm.model` plus nested **`llm.router`**, **`llm.direct`**, **`llm.replay_lap_summary`** when you want cheaper routing / lap blurbs. Restart the API after saving; for Compose, **rebuild** the API service if your image bakes in `config/`. |
| **Quick one-off override** without editing YAML | Set **`LLM_MODEL`** and/or **`LLM_PROVIDER`** in **`.env`** (loaded by the API; see [`src/utils/config.py`](src/utils/config.py)) — still server-side, not the frontend. |
| **Only your browser** | **Settings → Model & provider** (Anthropic and OpenAI only; sends **`X-LLM-Provider`** / **`X-LLM-Model`**; keys remain in **`.env`** on the API). |

Treat **[`config/settings.yaml`](config/settings.yaml)** as the source of truth for shared defaults—the UI does not define the server’s base model.

#### Credentials (API keys)

Put provider keys only in **`.env`** at the repo root (copy from [`.env.example`](.env.example)): e.g. `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`. Restart the API after changes.

#### Exact model IDs (LiteLLM)

The API uses **[LiteLLM](https://github.com/BerriAI/litellm)** — use **exact** model strings from the provider / [LiteLLM docs](https://docs.litellm.ai/docs/providers/) in [`config/settings.yaml`](config/settings.yaml) (`llm.provider` + `llm.model`, or feature-specific nested profiles).

**Anthropic** (examples):

| Model | Typical API id |
|-------|------------------|
| Claude Sonnet 4 (2025-05) | `claude-sonnet-4-20250514` |
| Claude Sonnet 4.6 | `claude-sonnet-4-6` |

**OpenAI** ([LiteLLM OpenAI](https://docs.litellm.ai/docs/providers/openai); examples):

| Model | Typical API id | Reference list pricing (USD / 1M tokens) |
|-------|----------------|-------------------------------------------|
| GPT-4o | `gpt-4o` | input / output per OpenAI |
| GPT-5 mini | `gpt-5-mini` | ~$0.25 / ~$2.00 |

**Settings picker** mirrors the above Anthropic and OpenAI ids; **reference pricing** in the app is approximate (invoice wins).

## How much does it cost?

**LLM API calls are the only meaningful cost** — providers charge per token once you add keys and use AI features. There is no app subscription. **Without API keys**, that spend is **zero**. Use **Settings** for session estimates (tokens and rough USD).


## Tech stack

<p align="center">
  <img src="https://img.shields.io/badge/Python-3.11+-3776AB?style=for-the-badge&logo=python&logoColor=white" alt="Python">
  <img src="https://img.shields.io/badge/FastAPI-API-009688?style=for-the-badge&logo=fastapi&logoColor=white" alt="FastAPI">
  <img src="https://img.shields.io/badge/Next.js-14-000000?style=for-the-badge&logo=next.js&logoColor=white" alt="Next.js">
  <img src="https://img.shields.io/badge/FastF1-Timing%20%26%20telemetry-E10600?style=for-the-badge" alt="FastF1">
  <img src="https://img.shields.io/badge/LiteLLM-Multi--provider-FF6B35?style=for-the-badge" alt="LiteLLM">
  <img src="https://img.shields.io/badge/License-MIT-F7DF1E?style=for-the-badge" alt="License">
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Uvicorn-4051B5?style=for-the-badge&logo=uvicorn&logoColor=white" alt="Uvicorn">
  <img src="https://img.shields.io/badge/React-20232A?style=for-the-badge&logo=react&logoColor=61DAFB" alt="React">
  <img src="https://img.shields.io/badge/Tailwind-38B2AC?style=for-the-badge&logo=tailwind-css&logoColor=white" alt="Tailwind CSS">
  <img src="https://img.shields.io/badge/shadcn--ui-000000?style=for-the-badge" alt="shadcn/ui">
  <img src="https://img.shields.io/badge/Recharts-8884d8?style=for-the-badge" alt="Recharts">
  <img src="https://img.shields.io/badge/Framer_Motion-0055FF?style=for-the-badge&logo=framer&logoColor=white" alt="Framer Motion">
</p>

<p align="center">
  <img src="https://img.shields.io/badge/uv-Astral-AC75FF?style=for-the-badge&logo=astral&logoColor=white" alt="uv">
  <img src="https://img.shields.io/badge/pandas-150458?style=for-the-badge&logo=pandas&logoColor=white" alt="pandas">
  <img src="https://img.shields.io/badge/Docker-2496ED?style=for-the-badge&logo=docker&logoColor=white" alt="Docker">
  <img src="https://img.shields.io/badge/Streamlit-FF4B4B?style=for-the-badge&logo=streamlit&logoColor=white" alt="Streamlit">
</p>


## Project structure

```
src/
├── race_state.py           # FastF1 loading + queryable race state
├── data_loader.py          # F1DataLoader — download/cache sessions (CLI + library)
├── agent.py                # Markdown + snapshot race engineer completion
├── agents/router_agent.py  # TOOLS vs DIRECT routing + chat entry
├── api/
│   ├── main.py
│   ├── llm_usage_middleware.py
│   ├── routes/race.py      # Schedules, load, standings, drivers, …
│   ├── routes/chat.py      # Race engineer chat
│   ├── routes/dashboard.py # Replay, overview, strategy, telemetry, Driver Insights, LLM usage
│   └── services.py         # Race state caching
├── llm/                    # LiteLLM factory, overrides, usage store, model pricing
├── context/                # Markdown / lap digest loading for prompts
├── features/               # Lap feature store (lap markdown snapshots, etc.)
├── dashboard/              # Optional Streamlit UI (app.py) + replay engine, plot pages
└── utils/                  # Config, prompts, logging

frontend/
├── app/
│   ├── page.tsx            # Redirect → /dashboard
│   ├── layout.tsx
│   ├── dashboard/page.tsx  # Shell: sidebar, tabs, race restore
│   └── api/chat/route.ts   # Next.js proxy → FastAPI chat
├── components/
│   ├── RaceSelector.tsx
│   ├── ChatInterface.tsx
│   ├── ThemeToggle.tsx
│   ├── TrackStatusBadge.tsx
│   ├── StandingsTable.tsx
│   └── dashboard/          # ReplayTab, EngineerTab, OverviewTab, StandingsStrategyTab,
│                             # PaceTab, StrategyTab, StandingsTab, TelemetryTab,
│                             # AIInsightsTab (Driver Insights), SettingsTab (usage & cost), AIBadge,
│                             # AiFeatureDisabledPanel, AboutMePanel, ContactPanel, …
└── lib/
    ├── api.ts
    ├── api-config.ts
    ├── dashboard-api.ts
    ├── types.ts
    ├── llm-preferences.ts
    ├── ai-capabilities-context.tsx
    └── site-config.ts        # also llm-session, lap helpers, toast hooks, tyre colors, …
```

## Next steps

Ideas and directions on the roadmap — not commitments, but where the project may grow next:

- **Voice mode** — hands-free questions and summaries while you watch replay or telemetry.
- **Race chat** — session-grounded conversation for the grand prix (distinct from Driver Insights and from pit-wall chat when it ships in Race Engineer).
- **World Championship tracker** — season-long standings, trends, and context across rounds, not only one loaded event.
- **MCP servers** — expose session data and tools to external assistants and editors via the [Model Context Protocol](https://modelcontextprotocol.io/).
- **Improved telemetry** — richer traces, smoother compare UX, and sharper AI readouts on the laps and drivers you pick.

---

## Acknowledgments

**F1 AI Race Engineer** exists because open data and open tools make it possible to ship a **pit-wall-grade dashboard** and **grounded LLM** features on the same stack. If the app saved you setup time or taught you something useful, a **GitHub star** on the repo helps others discover it — thank you.

- **[FastF1](https://github.com/theOehrly/Fast-F1)** — timing, telemetry, and session loading without which this dashboard would not exist.
- **Formula 1 teams & championship** — names, colours, and sporting context are for identification only; this project is **not** affiliated with Formula 1.
- **Open source ecosystem** — FastAPI, Uvicorn, Next.js, LiteLLM, React, Tailwind, Recharts, Framer Motion, uv, pandas, Docker, Streamlit, and the many smaller libraries in `package.json` / `pyproject.toml`.

---

## About the Creator

<table style="border-collapse: collapse; border: none;">
  <tr style="border: none;">
    <td width="20%" style="border: none;">
      <div style="text-align: center;">
        <img src="docs/images/profile.jpg" alt="Andrés Ruiz Calvo" width="150" style="border-radius: 50%;"/>
        <br><br>
      </div>
    </td>
    <td width="80%" style="border: none;">
      <div>
        <h2>Andrés Ruiz Calvo</h2>
        <p><strong>AI / ML engineer</strong> — production-grade LLM systems, teaching, and writing.</p>
        <p><strong>F1 AI Race Engineer</strong> is a hands-on stack for <strong>replay, strategy, telemetry, and grounded LLM features</strong> on real sessions. I also publish <strong><a href="https://adastraai.substack.com/">Ad Astra AI</a></strong> — deeper articles on shipping AI in the real world.</p>
      </div>
    </td>
  </tr>
</table>

**Connect**

- **Website:** [andresrcv.com](https://andresrcv.com/)
- **LinkedIn:** [linkedin.com/in/andresruizcalvo](https://www.linkedin.com/in/andresruizcalvo/)
- **Substack:** [Ad Astra AI](https://adastraai.substack.com/)

## License

This project is released under the [MIT License](LICENSE).
