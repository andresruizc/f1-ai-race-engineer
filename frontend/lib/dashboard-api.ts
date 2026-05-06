/**
 * API client for the dashboard endpoints.
 * All data is fetched from FastAPI /api/dashboard/* routes.
 */

import { fetchApi, getPublicApiBase } from "./api-config";

const API_BASE = getPublicApiBase();

async function parseApiError(res: Response): Promise<Error> {
  const raw = await res.text();
  let detail = res.statusText;
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as { detail?: string; message?: string };
      detail = parsed.detail || parsed.message || raw;
    } catch {
      detail = raw;
    }
  }
  return new Error(`API error ${res.status}: ${detail}`);
}

async function get<T>(path: string): Promise<T> {
  const res = await fetchApi(`${API_BASE}${path}`);
  if (!res.ok) throw await parseApiError(res);
  return res.json();
}

// -- Types --

export interface OverviewResult {
  position: number | null;
  driver: string;
  name: string;
  team: string;
  color: string;
  grid: number | null;
  status: string;
  points: number;
  headshot: string;
}

export interface OverviewRaceMeta {
  event_name: string;
  circuit: string;
  country: string;
  year: number;
}

export interface OverviewSummaryPole {
  driver: string;
  name: string;
  team: string;
  color: string;
}

export interface OverviewBiggestMover {
  driver: string;
  name: string;
  team: string;
  color: string;
  grid: number;
  position: number;
  places: number;
}

export interface OverviewWinner {
  driver: string;
  name: string;
  team: string;
  color: string;
  race_time_seconds: number | null;
  points: number;
}

export interface OverviewTrackSummary {
  safety_car: number;
  vsc: number;
  red_flag: number;
}

export interface OverviewData {
  results: OverviewResult[];
  fastest_lap: { driver: string; lap: number; time: number } | null;
  total_laps: number;
  race?: OverviewRaceMeta;
  summary?: {
    pole: OverviewSummaryPole | null;
    biggest_mover: OverviewBiggestMover | null;
    worst_grid_loss: OverviewBiggestMover | null;
    issue_count: number;
    winner: OverviewWinner | null;
    gap_to_p2_seconds: number | null;
    classified_count: number;
    starters: number;
    track: OverviewTrackSummary;
  };
}

export interface QualifyingRow {
  position: number | null;
  driver: string;
  name: string;
  team: string;
  color: string;
  headshot: string;
  q1: string;
  q2: string;
  q3: string;
  gap_to_pole_seconds: number | null;
  status: string;
  race_grid_position?: number;
}

export interface QualifyingKnockoutDriver {
  driver: string;
  team: string;
  color: string;
  q1_seconds?: number | null;
  q2_seconds?: number | null;
  gap_to_cut_seconds?: number | null;
}

export interface QualifyingKnockout {
  q1: QualifyingKnockoutDriver[];
  q2: QualifyingKnockoutDriver[];
  cut_q1_seconds: number | null;
  cut_q2_seconds: number | null;
  cut_q1_formatted: string;
  cut_q2_formatted: string;
}

export interface QualifyingPole {
  driver: string;
  lap_time_seconds: number | null;
  lap_time_formatted: string;
  sector1_seconds: number | null;
  sector2_seconds: number | null;
  sector3_seconds: number | null;
  speed_trap_kph: number | null;
  speed_fl_kph: number | null;
}

export interface QualifyingWeather {
  air_temp_c: number | null;
  track_temp_c: number | null;
  humidity_pct: number | null;
  wind_speed_m_s: number | null;
  wind_direction_deg: number | null;
  rain: boolean | null;
}

export interface QualifyingData {
  error: string | null;
  session_name: string;
  event_format: string;
  format_note: string;
  rows: QualifyingRow[];
  knockout: QualifyingKnockout;
  pole: QualifyingPole | null;
  weather: QualifyingWeather | null;
}

export interface DriverStint {
  stint: number;
  compound: string;
  start_lap: number;
  end_lap: number;
  laps: number;
}

export interface StrategyData {
  stints: Record<string, DriverStint[]>;
  drivers: Record<string, { team: string; color: string }>;
  total_laps: number;
}

export interface PaceLap {
  driver: string;
  lap: number;
  time: number;
  compound: string;
  tyre_life: number;
  team: string;
}

export interface TelemetryPoint {
  distance?: number | null;
  speed?: number | null;
  throttle?: number | null;
  brake?: number | null;
  ngear?: number | null;
  drs?: number | null;
}

export interface TelemetryData {
  telemetry: TelemetryPoint[];
  driver: string;
  lap: number;
}

export interface TelemetryCompareTrace {
  points: TelemetryPoint[];
  color: string;
  team: string;
}

export interface TelemetryCompareData {
  traces: Record<string, TelemetryCompareTrace>;
  lap: number;
}

export interface TrackMapData {
  outline: { x: number[]; y: number[] } | null;
  corners: { x: number[]; y: number[]; numbers: number[] } | null;
  rotation: number;
}

export interface ReplayDriver {
  driver: string;
  x: number;
  y: number;
  speed: number;
  throttle: number;
  brake: number;
  gear: number;
  drs: number;
  rpm: number;
  color: string;
}

export interface ReplayStanding {
  p: number;
  d: string;
  l: number;
  compound: string;
  tyreLife: number;
  speed: number;
  gap: string;
  interval: string;
  retired: boolean;
  inPit: boolean;
}

export interface DrsZone {
  x: number[];
  y: number[];
}

export interface SectorMarker {
  label: "S1" | "S2" | "S3" | string;
  x: number;
  y: number;
}

export interface WeatherEntry {
  t: number;
  airTemp: number;
  trackTemp: number;
  humidity: number;
  rainfall: boolean;
  windSpeed: number;
  windDir: number;
}

export interface SectorData {
  s1: number | null;
  s2: number | null;
  s3: number | null;
  pb: boolean;
  s1_best: boolean;
  s2_best: boolean;
  s3_best: boolean;
  lapTime: number | null;
  speedI1: number | null;
  speedI2: number | null;
  speedFL: number | null;
  speedST: number | null;
  stint: number | null;
  freshTyre: boolean | null;
}

export interface RcMessage {
  t: number;
  cat: string;
  msg: string;
  flag: string;
  lap: number;
}

export interface ReplayFrame {
  drivers: ReplayDriver[];
  elapsed: number;
  lap: number;
  status: string;
  standings: ReplayStanding[];
}

export interface ReplayData {
  frames: Record<string, ReplayFrame>;
  total_frames: number;
  total_laps: number;
  event_name?: string;
  circuit?: string;
  country?: string;
  year?: number;
  race_start: number;
  race_end: number;
  sample_interval: number;
  track_outline: { x: number[]; y: number[] };
  corners: { x: number[]; y: number[]; numbers: number[] } | null;
  drs_zones: DrsZone[];
  sector_markers?: SectorMarker[];
  weather: WeatherEntry[];
  sectors: Record<string, Record<number, SectorData>>;
  lap_windows?: Record<string, Array<[number, number | null, number, number | null]>>;
  rc_messages: RcMessage[];
  x_range: [number, number];
  y_range: [number, number];
  drivers: Record<string, { team: string; color: string; headshot: string; name?: string }>;
}

export interface PositionEntry {
  lap: number;
  position: number | null;
}

/** Official classification: finishers ordered by position, then non-finishers. */
export interface FinalClassificationRow {
  position: number | null;
  driver: string;
  status: string | null;
}

export interface PositionHistoryData {
  positions: Record<string, PositionEntry[]>;
  drivers: Record<string, { team: string; color: string }>;
  total_laps: number;
  final_order?: FinalClassificationRow[];
}

export interface InsightEvidence {
  lap_or_range: string;
  metric: string;
  value: string | number;
}

export interface AIInsightItem {
  title: string;
  summary: string;
  evidence: InsightEvidence[];
  confidence: number;
  impact: "high" | "medium" | "low" | string;
}

export interface StrategyHypothesis {
  hypothesis: string;
  likely_outcome: string;
  rationale: string;
  confidence: number;
}

export interface AnomalyItem {
  driver: string;
  lap_or_range: string;
  anomaly: string;
  severity: string;
  confidence: number;
}

export type RaceSummaryTone = "strategy" | "battle" | "incident" | "weather" | "neutral";

export interface RaceSummaryMoment {
  lap: number;
  headline: string;
  detail: string;
  tone: RaceSummaryTone | string;
}

export interface RaceSummaryBigNumber {
  label: string;
  value: string;
  context: string;
}

/** Tabbed stat panels from the Race Summary LLM (`stat_groups`); legacy payloads use `big_numbers` only. */
export interface RaceSummaryStatGroup {
  title: string;
  stats: RaceSummaryBigNumber[];
}

export interface RaceSummaryChapter {
  title: string;
  paragraph: string;
}

/** Sizes and config for the Race Summary LLM call (no full prompt text — see Settings / llm-usage for tokens). */
export interface RaceSummaryPromptContext {
  system_chars: number;
  user_chars: number;
  corpus_chars: number;
  lap_markdown_files: number;
  corpus_truncated: boolean;
  combined_prompt_chars: number;
  approx_input_tokens_heuristic: number;
  max_output_tokens_config: number;
  temperature_config: number;
  model_configured: string;
  provider_configured: string;
}

export interface RaceSummaryPayload {
  race_key: { year: number; event_name: string; circuit: string };
  headline: string;
  deck: string;
  timeline_moments: RaceSummaryMoment[];
  big_numbers: RaceSummaryBigNumber[];
  stat_groups?: RaceSummaryStatGroup[];
  story_chapters: RaceSummaryChapter[];
  data_gaps: string[];
  corpus_truncated: boolean;
  lap_files_included?: number;
  generated_at: string;
  pipeline_error?: string | null;
  prompt_context?: RaceSummaryPromptContext | null;
}

export interface AIInsightsPayload {
  race_key: { year: number; event_name: string; circuit: string };
  context_payload: Record<string, unknown>;
  /** Present when the LLM or serialization step failed; UI still gets deterministic fallback insights. */
  pipeline_error?: string | null;
  insights: {
    executive_summary: string;
    race_in_5_bullets: string[];
    turning_points: AIInsightItem[];
    key_insights: AIInsightItem[];
    by_section: {
      overview: AIInsightItem[];
      standings_strategy: AIInsightItem[];
      telemetry: AIInsightItem[];
    };
    strategy_hypotheses: StrategyHypothesis[];
    anomalies: AnomalyItem[];
    data_gaps: string[];
    generated_at: string;
  };
}

export interface PostRaceQAResponse {
  answer: string;
  confidence?: string | null;
  generated_at: string;
  prompt_observability?: Record<string, unknown> | null;
  debug_context?: Record<string, unknown> | null;
}

export type AIAnswerScope = "one_driver";

/** Token/cost hints for replay lap intelligence (see /api/dashboard/replay-lap-summary). */
export interface ReplayLapSummaryLlmObservability {
  model_configured: string;
  model_resolved?: string;
  prompt_chars: { system: number; user: number; total: number };
  /** ceil(total_chars/4) — rough budget only; prefer usage when present. */
  approx_input_tokens_heuristic: number;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  } | null;
  source: "llm" | "fallback_parse" | "fallback_error";
  error?: string;
}

export interface ReplayLapSummaryData {
  lap: number;
  source_laps: number[];
  headline: string;
  key_events: string[];
  strategic_context: string;
  deep_dive: string;
  generated_at: string;
  llm_observability?: ReplayLapSummaryLlmObservability;
}

export interface TelemetryInsightsData {
  lap: number;
  drivers: string[];
  headline: string;
  comparison_ideas: string[];
  driver_patterns: Record<string, string>;
  what_to_watch: string[];
  generated_at: string;
}

export interface DashboardCapabilities {
  ai_enabled: boolean;
  /** Which providers have a non-empty API key in the API server's environment (never the key itself). */
  provider_api_keys_configured: Partial<
    Record<"anthropic" | "openai" | "google" | "groq", boolean>
  >;
  /** Base `llm.provider` / `llm.model` from the API process (settings.yaml + env). */
  default_llm: {
    provider: string;
    model: string;
  };
}

export interface LlmUsageCall {
  at: string;
  profile: string;
  model: string;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  cost_usd: number | null;
  cost_source: string;
}

export interface LlmUsageProfileRollup {
  calls: number;
  prompt_tokens: number;
  completion_tokens: number;
  cost_usd_sum: number;
  cost_known_calls: number;
}

export interface LlmUsageTotals {
  calls: number;
  prompt_tokens: number;
  completion_tokens: number;
  cost_usd_sum: number | null;
  cost_known_calls: number;
  by_profile: Record<string, LlmUsageProfileRollup>;
}

export interface LlmPricingRow {
  /** Anthropic, OpenAI, Google, Groq, or Other — from API reference table. */
  provider?: string;
  match: string;
  display: string;
  input_usd_per_1m_tokens: number;
  output_usd_per_1m_tokens: number;
}

export interface LlmUsageSummary {
  session_id: string;
  totals: LlmUsageTotals;
  display_total_cost_usd: number | null;
  recent_calls: LlmUsageCall[];
  pricing_reference: LlmPricingRow[];
  estimated_cost_usd_from_table: number | null;
  disclaimer: string;
}

// -- Replay client cache (one build shared by Race Replay + Race Engineer) --

const replayResultByKey = new Map<string, ReplayData>();
const replayInflightByKey = new Map<string, Promise<ReplayData>>();

function replayClientCacheKey(raceKey: string, interval: number): string {
  return `${raceKey}::${interval}`;
}

/**
 * Fetches `/api/dashboard/replay` once per loaded race + sample interval.
 * Dashboard prefetch + Replay tab warm the cache so Engineer opens with the track already resolved (play still manual).
 */
export async function fetchReplayData(raceKey: string, interval: number): Promise<ReplayData> {
  if (raceKey === "no-race") {
    throw new Error("No race loaded");
  }
  const key = replayClientCacheKey(raceKey, interval);
  const cached = replayResultByKey.get(key);
  if (cached) return cached;
  let inflight = replayInflightByKey.get(key);
  if (!inflight) {
    inflight = get<ReplayData>(`/api/dashboard/replay?interval=${interval}`)
      .then((data) => {
        replayResultByKey.set(key, data);
        replayInflightByKey.delete(key);
        return data;
      })
      .catch((err) => {
        replayInflightByKey.delete(key);
        throw err;
      });
    replayInflightByKey.set(key, inflight);
  }
  return inflight;
}

/** Drop cached replay JSON (e.g. after loading a different circuit). */
export function clearReplayClientCache(): void {
  replayResultByKey.clear();
  replayInflightByKey.clear();
}

// -- Race Summary client cache (dedupe React Strict Mode double-mount + same-race revisits) --

const raceSummaryResultByKey = new Map<string, RaceSummaryPayload>();
const raceSummaryInflightByKey = new Map<string, Promise<RaceSummaryPayload>>();

function raceSummaryClientCacheKey(raceKey: string, forceRefresh: boolean): string {
  return `${raceKey}::${forceRefresh ? "1" : "0"}`;
}

/**
 * Fetches `/api/dashboard/race-summary` once per `raceKey` + refresh flag; concurrent callers (e.g. Strict Mode in dev) share one request.
 * Successful non-refresh loads are cached per `raceKey` until `clearRaceSummaryClientCache()` or a new race is loaded.
 */
export async function fetchRaceSummaryData(raceKey: string, forceRefresh = false): Promise<RaceSummaryPayload> {
  if (raceKey === "no-race") {
    throw new Error("No race loaded");
  }
  const key = raceSummaryClientCacheKey(raceKey, forceRefresh);
  if (!forceRefresh) {
    const cached = raceSummaryResultByKey.get(raceSummaryClientCacheKey(raceKey, false));
    if (cached) return cached;
  }
  let inflight = raceSummaryInflightByKey.get(key);
  if (!inflight) {
    const qs = forceRefresh ? "?force_refresh=true" : "";
    inflight = get<RaceSummaryPayload>(`/api/dashboard/race-summary${qs}`)
      .then((data) => {
        raceSummaryResultByKey.set(raceSummaryClientCacheKey(raceKey, false), data);
        raceSummaryInflightByKey.delete(key);
        return data;
      })
      .catch((err) => {
        raceSummaryInflightByKey.delete(key);
        throw err;
      });
    raceSummaryInflightByKey.set(key, inflight);
  }
  return inflight;
}

/** Drop cached Race Summary (after loading a different circuit). */
export function clearRaceSummaryClientCache(): void {
  raceSummaryResultByKey.clear();
  raceSummaryInflightByKey.clear();
}

// -- API calls --

export const dashboardApi = {
  capabilities: () => get<DashboardCapabilities>("/api/dashboard/capabilities"),
  overview: () => get<OverviewData>("/api/dashboard/overview"),
  qualifying: () => get<QualifyingData>("/api/dashboard/qualifying"),
  strategy: () => get<StrategyData>("/api/dashboard/strategy"),
  pace: (filter?: string, driver?: string) => {
    const params = new URLSearchParams();
    if (filter) params.set("filter_type", filter);
    if (driver) params.set("driver", driver);
    const qs = params.toString();
    return get<{ laps: PaceLap[] }>(`/api/dashboard/pace${qs ? "?" + qs : ""}`);
  },
  telemetry: (driver: string, lap: number) =>
    get<TelemetryData>(`/api/dashboard/telemetry?driver=${driver}&lap=${lap}`),
  telemetryCompare: (drivers: string[], lap: number) =>
    get<TelemetryCompareData>(`/api/dashboard/telemetry-compare?drivers=${drivers.join(",")}&lap=${lap}`),
  trackMap: (driver?: string) =>
    get<TrackMapData>(`/api/dashboard/track-map${driver ? "?driver=" + driver : ""}`),
  replay: (interval = 0.25) =>
    get<ReplayData>(`/api/dashboard/replay?interval=${interval}`),
  /** Omit `window` to use server default from settings.yaml (`backward_lap_window`). */
  replayLapSummary: (lap: number, window?: number, forceRefresh = false) => {
    const qs = new URLSearchParams();
    qs.set("lap", String(lap));
    if (window !== undefined) qs.set("window", String(window));
    if (forceRefresh) qs.set("force_refresh", "true");
    return get<ReplayLapSummaryData>(`/api/dashboard/replay-lap-summary?${qs.toString()}`);
  },
  telemetryInsights: async (
    drivers: string[],
    lap: number,
    options?: { signal?: AbortSignal },
  ) => {
    const res = await fetchApi(`${API_BASE}/api/dashboard/telemetry-insights`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ drivers, lap }),
      signal: options?.signal,
    });
    if (!res.ok) throw await parseApiError(res);
    return res.json() as Promise<TelemetryInsightsData>;
  },
  positionHistory: () =>
    get<PositionHistoryData>("/api/dashboard/position-history-full"),
  aiInsights: (forceRefresh = false) =>
    get<AIInsightsPayload>(`/api/dashboard/ai-insights${forceRefresh ? "?force_refresh=true" : ""}`),
  aiInsightsSection: (section: "overview" | "standings_strategy" | "telemetry") =>
    get<{ section: string; insights: AIInsightItem[] }>(`/api/dashboard/ai-insights?section=${section}`),
  queryPostRace: async (
    question: string,
    driverCode: string,
    conversationHistory: Array<{ role: "user" | "assistant"; content: string }> = [],
  ) => {
    const res = await fetchApi(`${API_BASE}/api/dashboard/ai-insights/query`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        question,
        driver_code: driverCode,
        context_scope: "one_driver" as AIAnswerScope,
        include_debug_context: true,
        conversation_history: conversationHistory,
      }),
    });
    if (!res.ok) throw await parseApiError(res);
    return res.json() as Promise<PostRaceQAResponse>;
  },
  llmUsage: () => get<LlmUsageSummary>("/api/dashboard/llm-usage"),
  resetLlmUsage: async () => {
    const res = await fetchApi(`${API_BASE}/api/dashboard/llm-usage/reset`, { method: "POST" });
    if (!res.ok) throw await parseApiError(res);
    return res.json() as Promise<{ status: string; session_id: string }>;
  },
};
