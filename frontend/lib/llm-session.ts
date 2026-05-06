/**
 * LLM usage is bucketed on the API by `X-LLM-Session-Id`.
 *
 * Use one id per **full page load** (in-memory). A browser refresh starts a new id so Settings
 * “session” counters match a fresh visit; SPA navigations within the same load keep the same id.
 * (Previously sessionStorage reused the id across reloads, which made totals look stale.)
 */
let documentLlmSessionId: string | null = null;

const LEGACY_STORAGE_KEY = "f1-llm-usage-session";

export function getLlmSessionId(): string {
  if (typeof window === "undefined") {
    return "default";
  }
  try {
    if (!documentLlmSessionId) {
      documentLlmSessionId =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `sess-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      try {
        sessionStorage.removeItem(LEGACY_STORAGE_KEY);
      } catch {
        /* private mode / blocked storage */
      }
    }
    return documentLlmSessionId;
  } catch {
    return "default";
  }
}
