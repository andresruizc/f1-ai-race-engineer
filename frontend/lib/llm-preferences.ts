/**
 * Browser-side LLM overrides sent as HTTP headers on each API request.
 * API keys are never stored or sent from the browser — only the API server's `.env`.
 *
 * Same model ids as in `config/settings.yaml` / LiteLLM provider docs.
 */

export type LlmProviderId = "anthropic" | "openai";

const LS_MODE = "f1_llm_pref_mode";
const LS_PROVIDER = "f1_llm_provider";
const LS_MODEL = "f1_llm_model";
/** Legacy; cleared on save so keys never remain in localStorage. */
const LS_API_KEY_LEGACY = "f1_llm_api_key";

export const LLM_PREFS_CHANGED = "f1-llm-prefs-changed";

/** Env var names on the FastAPI server (see `.env.example`). */
export const LLM_PROVIDER_ENV_VARS: Record<LlmProviderId, string> = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
};

/** Models shown in Settings; ids must match LiteLLM / provider APIs. */
export const MODELS_BY_PROVIDER: Record<LlmProviderId, { id: string; label: string }[]> = {
  anthropic: [
    { id: "claude-sonnet-4-20250514", label: "Claude Sonnet 4 (2025-05)" },
    { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6" },
  ],
  openai: [
    { id: "gpt-5-mini", label: "GPT-5 mini" },
    { id: "gpt-4o", label: "GPT-4o" },
  ],
};

export function isLlmProviderId(s: string): s is LlmProviderId {
  return s === "anthropic" || s === "openai";
}

/**
 * Pick a sensible default provider after `/capabilities` reports which env keys exist.
 * Exclusive OpenAI → openai; exclusive Anthropic → anthropic; both or neither → YAML/server default when valid, else Anthropic.
 */
export function inferDefaultProviderFromApiKeys(
  keys: Partial<Record<LlmProviderId, boolean>> | null | undefined,
  serverDefaultProvider?: string | null,
): LlmProviderId {
  const ha = keys?.anthropic === true;
  const ho = keys?.openai === true;
  if (ho && !ha) return "openai";
  if (ha && !ho) return "anthropic";
  const s = (serverDefaultProvider || "").trim().toLowerCase();
  if (s === "openai" || s === "anthropic") return s;
  return "anthropic";
}

export function loadLlmPreferenceMode(): "server" | "custom" {
  if (typeof window === "undefined") return "server";
  const m = window.localStorage.getItem(LS_MODE);
  return m === "custom" ? "custom" : "server";
}

export function loadLlmPreferences(): {
  mode: "server" | "custom";
  provider: LlmProviderId;
  model: string;
} {
  if (typeof window === "undefined") {
    return { mode: "server", provider: "anthropic", model: "" };
  }
  const mode = loadLlmPreferenceMode();
  const p = window.localStorage.getItem(LS_PROVIDER) || "anthropic";
  const provider: LlmProviderId = isLlmProviderId(p) ? p : "anthropic";
  const model = window.localStorage.getItem(LS_MODEL) || "";
  return { mode, provider, model };
}

export function saveLlmPreferences(prefs: {
  mode: "server" | "custom";
  provider: LlmProviderId;
  model: string;
}): void {
  if (typeof window === "undefined") return;
  window.localStorage.removeItem(LS_API_KEY_LEGACY);
  window.localStorage.setItem(LS_MODE, prefs.mode);
  window.localStorage.setItem(LS_PROVIDER, prefs.provider);
  window.localStorage.setItem(LS_MODEL, prefs.model);
  window.dispatchEvent(new Event(LLM_PREFS_CHANGED));
}

/** Headers for fetchApi / chat proxy. Empty when using server defaults only. */
export function getLlmPreferenceHeaders(): Record<string, string> {
  if (typeof window === "undefined") return {};
  const { mode, provider, model } = loadLlmPreferences();
  if (mode !== "custom") return {};
  const resolved = coerceModelToAllowed(provider, model);
  const h: Record<string, string> = {
    "X-LLM-Provider": provider,
    "X-LLM-Model": resolved,
  };
  return h;
}

/** First model per provider is the default for new picks and invalid stored ids. */
export function pickDefaultModelForProvider(provider: LlmProviderId): string {
  const list = MODELS_BY_PROVIDER[provider];
  return list[0]?.id ?? "";
}

/** If stored model is not in the guide-backed list, fall back to the provider default. */
export function coerceModelToAllowed(provider: LlmProviderId, model: string): string {
  const list = MODELS_BY_PROVIDER[provider];
  if (list.some((o) => o.id === model)) return model;
  return pickDefaultModelForProvider(provider);
}
