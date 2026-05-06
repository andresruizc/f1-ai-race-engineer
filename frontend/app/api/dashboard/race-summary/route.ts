/**
 * Race Summary runs one LLM call over the full lap-markdown corpus (can be very large).
 * next.config rewrites proxy /api/dashboard/* with a short default timeout (~30s), which
 * drops the connection (socket hang up / ECONNRESET). Forward here with a server-side
 * fetch and a generous maxDuration (same pattern as app/api/dashboard/replay/route.ts).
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

export async function GET(request: NextRequest) {
  const qs = request.nextUrl.search;
  const url = `${backendOrigin()}/api/dashboard/race-summary${qs}`;

  const fwdHeaders: Record<string, string> = {};
  const sessionFromClient = request.headers.get("x-llm-session-id");
  if (sessionFromClient?.trim()) {
    fwdHeaders["X-LLM-Session-Id"] = sessionFromClient.trim();
  }
  const llmProv = request.headers.get("x-llm-provider")?.trim();
  const llmModel = request.headers.get("x-llm-model")?.trim();
  if (llmProv) fwdHeaders["X-LLM-Provider"] = llmProv;
  if (llmModel) fwdHeaders["X-LLM-Model"] = llmModel;

  const upstream = await fetch(url, {
    method: "GET",
    headers: Object.keys(fwdHeaders).length ? fwdHeaders : undefined,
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
