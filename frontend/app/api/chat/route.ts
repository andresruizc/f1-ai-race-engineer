/**
 * Long-running race-engineer chat must not use next.config rewrites alone: the dev/proxy
 * path can time out or reset while the agent runs (tools + LLM), which surfaces as
 * "Could not reach the API through the Next.js proxy". This handler forwards the POST
 * with a server-side fetch (no short proxy timeout) and propagates client disconnect.
 *
 * Keep default origin in sync with next.config.js (API_PROXY_TARGET / INTERNAL_API_URL).
 */
import { NextRequest, NextResponse } from "next/server";
import { getLlmSessionId } from "@/lib/llm-session";

export const runtime = "nodejs";

function backendOrigin(): string {
  return (
    process.env.API_PROXY_TARGET?.trim()
    || process.env.INTERNAL_API_URL?.trim()
    || "http://127.0.0.1:8002"
  ).replace(/\/$/, "");
}

export async function POST(request: NextRequest) {
  const url = `${backendOrigin()}/api/chat/`;
  const body = await request.arrayBuffer();
  const contentType = request.headers.get("content-type") || "application/json";
  const sessionFromClient = request.headers.get("x-llm-session-id");
  const sessionId = sessionFromClient?.trim() || getLlmSessionId();
  const fwdHeaders: Record<string, string> = {
    "Content-Type": contentType,
    "X-LLM-Session-Id": sessionId,
  };
  const llmProv = request.headers.get("x-llm-provider")?.trim();
  const llmModel = request.headers.get("x-llm-model")?.trim();
  if (llmProv) fwdHeaders["X-LLM-Provider"] = llmProv;
  if (llmModel) fwdHeaders["X-LLM-Model"] = llmModel;

  const upstream = await fetch(url, {
    method: "POST",
    headers: fwdHeaders,
    body,
    signal: request.signal,
  });

  const out = await upstream.arrayBuffer();
  const ct = upstream.headers.get("content-type") || "application/json";
  return new NextResponse(out, {
    status: upstream.status,
    headers: { "Content-Type": ct },
  });
}
