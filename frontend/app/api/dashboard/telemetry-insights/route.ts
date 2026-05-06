/**
 * Telemetry Coach POST runs an LLM over downsampled lap JSON (often 30–120s+ on GPT‑5).
 * Plain next.config rewrites hit Node’s proxy with a ~30s effective timeout → ECONNRESET /
 * “socket hang up”. Forward here with server-side fetch + generous maxDuration (replay,
 * race-summary, chat).
 */
import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const maxDuration = 300;

function backendOrigin(): string {
  return (
    process.env.API_PROXY_TARGET?.trim()
    || process.env.INTERNAL_API_URL?.trim()
    || "http://127.0.0.1:8002"
  ).replace(/\/$/, "");
}

export async function POST(request: NextRequest) {
  const url = `${backendOrigin()}/api/dashboard/telemetry-insights`;
  const body = await request.arrayBuffer();

  const fwdHeaders: Record<string, string> = {
    "Content-Type": request.headers.get("content-type") || "application/json",
  };
  const sessionFromClient = request.headers.get("x-llm-session-id");
  if (sessionFromClient?.trim()) {
    fwdHeaders["X-LLM-Session-Id"] = sessionFromClient.trim();
  }
  const llmProv = request.headers.get("x-llm-provider")?.trim();
  const llmModel = request.headers.get("x-llm-model")?.trim();
  if (llmProv) fwdHeaders["X-LLM-Provider"] = llmProv;
  if (llmModel) fwdHeaders["X-LLM-Model"] = llmModel;

  const upstream = await fetch(url, {
    method: "POST",
    headers: fwdHeaders,
    body,
    cache: "no-store",
    signal: request.signal,
  });

  const out = await upstream.arrayBuffer();
  const ct = upstream.headers.get("content-type") || "application/json";
  return new NextResponse(out, {
    status: upstream.status,
    headers: { "Content-Type": ct },
  });
}
