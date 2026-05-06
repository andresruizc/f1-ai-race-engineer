import { getLlmPreferenceHeaders } from "./llm-preferences";
import { getLlmSessionId } from "./llm-session";

/**
 * Browser → FastAPI base URL.
 *
 * - Empty string: same-origin requests; Next.js rewrites forward to the API (recommended local dev).
 * - Set NEXT_PUBLIC_API_URL only if the UI must call the API on another origin.
 */
export function getPublicApiBase(): string {
  const raw = process.env.NEXT_PUBLIC_API_URL;
  if (raw == null) return "";
  const t = String(raw).trim();
  if (!t) return "";
  return t.replace(/\/$/, "");
}

/** Human-readable hint for connection failures (opaque "Failed to fetch" in browsers). */
export function apiReachabilityHint(): string {
  const base = getPublicApiBase();
  if (base) {
    return `Could not reach ${base}. Confirm the API is running and NEXT_PUBLIC_API_URL is correct.`;
  }
  return (
    "Could not reach the API through the Next.js proxy. "
    + "Run the backend (e.g. make dev-api on port 8002). "
    + "If the API uses another host/port, set API_PROXY_TARGET when starting Next.js, "
    + "or set NEXT_PUBLIC_API_URL to the full API URL (and fix CORS on the backend)."
  );
}

const MAX_RETRIES = 4;
const BASE_DELAY_MS = 1500;
const RETRYABLE_STATUS = new Set([502, 503, 504]);

function isNetworkError(msg: string): boolean {
  const l = msg.toLowerCase();
  return (
    msg === "Failed to fetch"
    || l.includes("networkerror")
    || l.includes("network")
    || l.includes("load failed")
    || l.includes("econnreset")
    || l.includes("socket hang up")
  );
}

export async function fetchApi(url: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  headers.set("X-LLM-Session-Id", getLlmSessionId());
  for (const [k, v] of Object.entries(getLlmPreferenceHeaders())) {
    if (v) headers.set(k, v);
  }
  const merged: RequestInit = { ...init, headers };
  let lastError: Error | undefined;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      const res = await fetch(url, merged);
      if (res.ok || !RETRYABLE_STATUS.has(res.status)) return res;
      if (attempt < MAX_RETRIES) {
        await new Promise((r) => setTimeout(r, BASE_DELAY_MS * 2 ** attempt));
        continue;
      }
      return res;
    } catch (e) {
      lastError = e instanceof Error ? e : new Error(String(e));
      if (attempt < MAX_RETRIES && isNetworkError(lastError.message)) {
        await new Promise((r) => setTimeout(r, BASE_DELAY_MS * 2 ** attempt));
        continue;
      }
      if (attempt === MAX_RETRIES || !isNetworkError(lastError.message)) break;
    }
  }
  const msg = lastError?.message ?? "Unknown error";
  if (isNetworkError(msg)) {
    throw new Error(`${apiReachabilityHint()} (${msg})`);
  }
  throw lastError ?? new Error("Request failed after retries");
}
