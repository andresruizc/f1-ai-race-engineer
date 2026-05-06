/**
 * First-time race replay JSON can take minutes (cold ProcessPool + FastF1 in Docker).
 * next.config rewrites use Node's proxy with a short default timeout (~30s), which cuts
 * the connection and surfaces as "Failed to load replay data" / telemetry offline until
 * the API cache is warm. Forward here with a plain server fetch (same pattern as
 * app/api/chat/route.ts).
 */
import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
/** Self-hosted / Docker — generous cap; Vercel clamps per plan. */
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
  const url = `${backendOrigin()}/api/dashboard/replay${qs}`;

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
