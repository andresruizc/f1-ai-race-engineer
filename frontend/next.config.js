/** Where the Next.js server forwards /api/* and /health (same-origin in the browser). */
const API_PROXY_TARGET = (
  process.env.API_PROXY_TARGET?.trim()
  || process.env.INTERNAL_API_URL?.trim()
  || "http://127.0.0.1:8002"
).replace(/\/$/, "");

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  output: "standalone",
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "avatars.githubusercontent.com", pathname: "/**" },
      { protocol: "https", hostname: "github.com", pathname: "/**" },
      { protocol: "https", hostname: "andresrcv.com", pathname: "/**" },
    ],
  },
  async rewrites() {
    return [
      { source: "/api/race/:path*", destination: `${API_PROXY_TARGET}/api/race/:path*` },
      // Long-running dashboard routes use app/api/dashboard/*/route.ts (server fetch + maxDuration)
      // so the dev proxy does not reset the socket (~30s). See replay, race-summary, telemetry-insights.
      { source: "/api/dashboard/:path*", destination: `${API_PROXY_TARGET}/api/dashboard/:path*` },
      // /api/chat is handled by app/api/chat/route.ts (long LLM + tool loop; avoids rewrite proxy timeouts).
      { source: "/api/v1/:path*", destination: `${API_PROXY_TARGET}/api/v1/:path*` },
      { source: "/health", destination: `${API_PROXY_TARGET}/health` },
    ];
  },
};

module.exports = nextConfig;

