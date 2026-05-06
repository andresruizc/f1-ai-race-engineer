"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  dashboardApi,
  fetchReplayData,
  type ReplayData,
  type ReplayFrame,
  type ReplayDriver,
  type SectorData,
  type RcMessage,
  type ReplayLapSummaryData,
} from "@/lib/dashboard-api";
import { tyreColor } from "@/lib/tyre-colors";
import { humanizeLapEventText } from "@/lib/lap-intelligence-format";
import { AIBadge } from "@/components/dashboard/AIBadge";
import { DashboardPanelError } from "@/components/dashboard/DashboardPanelError";
import { AiFeatureDisabledPanel } from "@/components/dashboard/AiFeatureDisabledPanel";
import { LlmFailureCallout } from "@/components/dashboard/LlmFailureCallout";
import { Button } from "@/components/ui/button";
import { useAiCapabilities } from "@/lib/ai-capabilities-context";
import {
  applyTrackStatusCanvasEffect,
  trackStatusBannerLabel,
  trackStatusRibbonBarClass,
  trackStatusRibbonClass,
} from "@/lib/track-status-ui";
import { cn } from "@/lib/utils";
import { Sparkles } from "lucide-react";

const SPEEDS = [
  { label: "1×", rate: 0.5 },
  { label: "2×", rate: 1 },
  { label: "4×", rate: 2 },
  { label: "10×", rate: 5 },
];

// Keep standings/intervals visually in sync with car motion.
const REPLAY_SAMPLE_INTERVAL = 0.1;
const UI_SYNC_INTERVAL_MS = 33;

function useIsDark() {
  const [dark, setDark] = useState(false);
  useEffect(() => {
    const check = () => setDark(document.documentElement.classList.contains("dark"));
    check();
    const obs = new MutationObserver(check);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => obs.disconnect();
  }, []);
  return dark;
}

function speedHue(speed: number): string {
  const clamped = Math.min(350, Math.max(0, speed));
  const h = 240 - (clamped / 350) * 240;
  return `hsl(${h}, 85%, 50%)`;
}

function fmt(secs: number): string {
  return `${String(Math.floor(secs / 60)).padStart(2, "0")}:${String(Math.floor(secs % 60)).padStart(2, "0")}`;
}

function fmtSector(s: number | null): string {
  if (s == null) return "—";
  return s < 60 ? s.toFixed(3) : `${Math.floor(s / 60)}:${(s % 60).toFixed(3).padStart(6, "0")}`;
}

function tyreTextColor(compound?: string): string {
  const c = (compound ?? "").toUpperCase();
  if (c === "H" || c.startsWith("HARD")) return "hsl(var(--foreground))";
  return tyreColor(compound ?? "");
}

/**
 * Compute a tight bounding box from the track outline arrays and return the
 * transform parameters used by every draw/hit-test path.
 *
 * Centering on track-outline bounds (rather than the car-position x_range/y_range
 * that ships in the payload) keeps the circuit centered regardless of how the two
 * datasets were computed.
 */
function trackTransform(
  tx: number[],
  ty: number[],
  canvasW: number,
  canvasH: number,
  marginFraction = 0.06,
): { scale: number; cx: number; cy: number; xM: number; yM: number } {
  let xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity;
  const n = Math.min(tx.length, ty.length);
  for (let i = 0; i < n; i++) {
    const x = tx[i], y = ty[i];
    if (x < xMin) xMin = x;
    if (x > xMax) xMax = x;
    if (y < yMin) yMin = y;
    if (y > yMax) yMax = y;
  }
  if (!Number.isFinite(xMin)) return { scale: 1, cx: canvasW / 2, cy: canvasH / 2, xM: 0, yM: 0 };
  const rangeX = xMax - xMin || 1;
  const rangeY = yMax - yMin || 1;
  const margin = marginFraction;
  const scale = Math.min(canvasW / (rangeX * (1 + 2 * margin)), canvasH / (rangeY * (1 + 2 * margin)));
  return {
    scale,
    cx: canvasW / 2,
    cy: canvasH / 2,
    xM: (xMin + xMax) / 2,
    yM: (yMin + yMax) / 2,
  };
}

function getTrackStrokeWidths(viewW: number, viewH: number): { outer: number; inner: number; halfWorldPx: number } {
  const base = Math.min(viewW, viewH);
  const outer = Math.max(14, Math.min(20, base * 0.03));
  const inner = Math.max(9, outer - 5);
  return { outer, inner, halfWorldPx: inner * 0.5 };
}

function nearestTrackPointOnPolyline(
  x: number,
  y: number,
  trackX: number[],
  trackY: number[],
): { x: number; y: number; dist: number; segIdx: number } {
  let bestX = trackX[0] ?? x;
  let bestY = trackY[0] ?? y;
  let bestD2 = Number.POSITIVE_INFINITY;
  let bestSegIdx = 0;
  const n = Math.min(trackX.length, trackY.length) - 1;
  for (let i = 0; i < n; i++) {
    const x1 = trackX[i];
    const y1 = trackY[i];
    const x2 = trackX[i + 1];
    const y2 = trackY[i + 1];
    const vx = x2 - x1;
    const vy = y2 - y1;
    const len2 = vx * vx + vy * vy;
    const t = len2 > 1e-6 ? Math.max(0, Math.min(1, ((x - x1) * vx + (y - y1) * vy) / len2)) : 0;
    const px = x1 + vx * t;
    const py = y1 + vy * t;
    const dx = px - x;
    const dy = py - y;
    const d2 = dx * dx + dy * dy;
    if (d2 < bestD2) {
      bestD2 = d2;
      bestX = px;
      bestY = py;
      bestSegIdx = i;
    }
  }
  return { x: bestX, y: bestY, dist: Math.sqrt(bestD2), segIdx: bestSegIdx };
}

function buildTrackCumLengths(trackX: number[], trackY: number[]): { cum: number[]; total: number } {
  const n = Math.min(trackX.length, trackY.length);
  if (n < 2) return { cum: [0], total: 0 };
  const cum = new Array<number>(n).fill(0);
  for (let i = 1; i < n; i++) {
    cum[i] = cum[i - 1] + Math.hypot(trackX[i] - trackX[i - 1], trackY[i] - trackY[i - 1]);
  }
  return { cum, total: cum[n - 1] };
}

function projectProgressOnPolyline(
  x: number,
  y: number,
  trackX: number[],
  trackY: number[],
  cumLengths: number[],
  totalLength: number,
): number {
  const n = Math.min(trackX.length, trackY.length);
  if (n < 2 || totalLength <= 1e-6) return 0;
  let bestD2 = Number.POSITIVE_INFINITY;
  let bestProgressMeters = 0;
  for (let i = 0; i < n - 1; i++) {
    const x1 = trackX[i];
    const y1 = trackY[i];
    const x2 = trackX[i + 1];
    const y2 = trackY[i + 1];
    const vx = x2 - x1;
    const vy = y2 - y1;
    const len2 = vx * vx + vy * vy;
    const t = len2 > 1e-6 ? Math.max(0, Math.min(1, ((x - x1) * vx + (y - y1) * vy) / len2)) : 0;
    const px = x1 + vx * t;
    const py = y1 + vy * t;
    const dx = px - x;
    const dy = py - y;
    const d2 = dx * dx + dy * dy;
    if (d2 < bestD2) {
      bestD2 = d2;
      const segLen = Math.hypot(vx, vy);
      bestProgressMeters = cumLengths[i] + segLen * t;
    }
  }
  return Math.max(0, Math.min(0.999999, bestProgressMeters / totalLength));
}

function circularTrackDelta(currentFrac: number, previousFrac: number): number {
  let d = currentFrac - previousFrac;
  if (d > 0.5) d -= 1;
  if (d < -0.5) d += 1;
  return d;
}

function computeLappedDriverSet(
  standings: Array<{ d: string; gap?: string; interval?: string; _liveProgress?: number }>,
): Set<string> {
  // Prefer explicit interval/gap labels when available.
  const byLabels = standings
    .filter((s) => /\bLAP\b/i.test(s.gap ?? "") || /\bLAP\b/i.test(s.interval ?? ""))
    .map((s) => s.d);
  if (byLabels.length > 0) return new Set(byLabels);

  // Fallback for live standings where fractional progress is available.
  const withProgress = standings.filter(
    (s): s is { d: string; _liveProgress: number } => typeof s._liveProgress === "number",
  );
  if (!withProgress.length) return new Set();
  const leaderProgress = Math.max(...withProgress.map((s) => s._liveProgress));
  return new Set(
    withProgress
      .filter((s) => leaderProgress - s._liveProgress >= 0.98)
      .map((s) => s.d),
  );
}

function lockPointToTrack(
  x: number,
  y: number,
  trackX: number[],
  trackY: number[],
  maxOffTrackDistance: number,
): [number, number] {
  if (trackX.length < 2 || trackY.length < 2) return [x, y];
  const nearest = nearestTrackPointOnPolyline(x, y, trackX, trackY);
  if (nearest.dist > maxOffTrackDistance) {
    return [nearest.x, nearest.y];
  }
  return [x, y];
}

function inferStartFinishMarker(data: ReplayData): { x: number; y: number; segIdx: number } | null {
  const tx = data.track_outline.x;
  const ty = data.track_outline.y;
  if (tx.length < 2 || ty.length < 2) return null;

  // Source of truth for finish line: S3 marker.
  const s3Marker = (data.sector_markers ?? []).find(
    (marker) =>
      String(marker.label ?? "").toUpperCase() === "S3"
      && Number.isFinite(marker.x)
      && Number.isFinite(marker.y),
  );
  if (s3Marker) {
    const projected = nearestTrackPointOnPolyline(s3Marker.x, s3Marker.y, tx, ty);
    return { x: projected.x, y: projected.y, segIdx: projected.segIdx };
  }

  const frameKeys = Object.keys(data.frames)
    .map((k) => Number(k))
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b);
  if (!frameKeys.length) return null;

  // Prefer the race-start pole/leader position so the marker aligns with initial grid location.
  const first = data.frames[String(frameKeys[0])];
  const firstLeader = first?.standings.find((s) => !s.retired && s.p === 1);
  const firstLeaderDrv = firstLeader ? first?.drivers.find((d) => d.driver === firstLeader.d) : null;

  let probeX: number | null = firstLeaderDrv?.x ?? null;
  let probeY: number | null = firstLeaderDrv?.y ?? null;

  // Fallback to first observed lap-transition crossing if leader-at-start is unavailable.
  if (probeX == null || probeY == null) {
    for (let i = 1; i < frameKeys.length; i++) {
      const prev = data.frames[String(frameKeys[i - 1])];
      const cur = data.frames[String(frameKeys[i])];
      if (!prev || !cur) continue;
      const prevLeader = prev.standings.find((s) => !s.retired && s.p === 1);
      const curLeader = cur.standings.find((s) => !s.retired && s.p === 1);
      if (!prevLeader || !curLeader) continue;
      if (curLeader.l > prevLeader.l) {
        const leaderDrv = cur.drivers.find((d) => d.driver === curLeader.d);
        if (leaderDrv) {
          probeX = leaderDrv.x;
          probeY = leaderDrv.y;
          break;
        }
      }
    }
  }

  if (probeX == null || probeY == null) {
    probeX = tx[0];
    probeY = ty[0];
  }

  const projected = nearestTrackPointOnPolyline(probeX, probeY, tx, ty);
  return { x: projected.x, y: projected.y, segIdx: projected.segIdx };
}

function estimateDrsZonesFromTrack(
  trackX: number[],
  trackY: number[],
  maxZones = 2,
): Array<{ x: number[]; y: number[] }> {
  const n = Math.min(trackX.length, trackY.length);
  if (n < 24) return [];

  const curvature = new Array<number>(n).fill(Math.PI);
  for (let i = 1; i < n - 1; i++) {
    const ax = trackX[i] - trackX[i - 1];
    const ay = trackY[i] - trackY[i - 1];
    const bx = trackX[i + 1] - trackX[i];
    const by = trackY[i + 1] - trackY[i];
    const amag = Math.hypot(ax, ay);
    const bmag = Math.hypot(bx, by);
    if (amag < 1e-6 || bmag < 1e-6) continue;
    const dot = (ax * bx + ay * by) / (amag * bmag);
    const clamped = Math.max(-1, Math.min(1, dot));
    curvature[i] = Math.abs(Math.acos(clamped));
  }

  const isStraight = curvature.map((c) => c < 0.075);
  const minRun = Math.max(10, Math.floor(n * 0.035));
  const runs: Array<{ start: number; end: number; score: number }> = [];
  let i = 0;
  while (i < n) {
    if (!isStraight[i]) {
      i++;
      continue;
    }
    const start = i;
    while (i < n && isStraight[i]) i++;
    const end = i - 1;
    const lenPts = end - start + 1;
    if (lenPts < minRun) continue;
    let lengthScore = 0;
    for (let k = start + 1; k <= end; k++) {
      lengthScore += Math.hypot(trackX[k] - trackX[k - 1], trackY[k] - trackY[k - 1]);
    }
    runs.push({ start, end, score: lengthScore });
  }

  if (!runs.length) return [];
  runs.sort((a, b) => b.score - a.score);

  return runs.slice(0, maxZones).map((r) => ({
    x: trackX.slice(r.start, r.end + 1),
    y: trackY.slice(r.start, r.end + 1),
  }));
}

function countryToFlag(country?: string): string {
  if (!country) return "🏁";
  const map: Record<string, string> = {
    Italy: "🇮🇹",
    Bahrain: "🇧🇭",
    "Saudi Arabia": "🇸🇦",
    Australia: "🇦🇺",
    Japan: "🇯🇵",
    China: "🇨🇳",
    USA: "🇺🇸",
    "United States": "🇺🇸",
    Miami: "🇺🇸",
    Austria: "🇦🇹",
    Spain: "🇪🇸",
    Canada: "🇨🇦",
    Monaco: "🇲🇨",
    "United Kingdom": "🇬🇧",
    Hungary: "🇭🇺",
    Belgium: "🇧🇪",
    Netherlands: "🇳🇱",
    Azerbaijan: "🇦🇿",
    Singapore: "🇸🇬",
    Mexico: "🇲🇽",
    Brazil: "🇧🇷",
    Qatar: "🇶🇦",
    "United Arab Emirates": "🇦🇪",
  };
  return map[country] ?? "🏁";
}

function getRecentRc(messages: RcMessage[], elapsed: number, count = 4): RcMessage[] {
  return messages.filter((m) => m.t <= elapsed).slice(-count);
}

const FLAG_COLORS: Record<string, string> = {
  GREEN: "#22c55e", YELLOW: "#eab308", RED: "#ef4444",
  "DOUBLE YELLOW": "#f59e0b", BLUE: "#3b82f6", BLACK: "#111",
  CHEQUERED: "#888",
};

const DEFAULT_RENDER_LAYERS = {
  drs: true,
  speedHeat: false,
  throttleBrake: false,
  pitInfluence: true,
} as const;

function hasValidImage(src?: string | null): boolean {
  if (!src) return false;
  const value = src.trim().toLowerCase();
  return value !== "none" && value !== "null" && value !== "nan";
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function interpolateDriver(a: ReplayDriver, b: ReplayDriver | undefined, t: number): ReplayDriver {
  if (!b) return a;
  return {
    ...a,
    x: lerp(a.x, b.x, t),
    y: lerp(a.y, b.y, t),
    speed: lerp(a.speed, b.speed, t),
    throttle: lerp(a.throttle, b.throttle, t),
    brake: lerp(a.brake, b.brake, t),
    gear: Math.round(lerp(a.gear, b.gear, t)),
    drs: Math.round(lerp(a.drs, b.drs, t)),
    rpm: Math.round(lerp(a.rpm, b.rpm, t)),
  };
}

function getRenderFrame(data: ReplayData, playhead: number): ReplayFrame | null {
  const maxFrame = data.total_frames - 1;
  if (maxFrame < 0) return null;
  const clamped = Math.max(0, Math.min(playhead, maxFrame));
  const baseIdx = Math.floor(clamped);
  const nextIdx = Math.min(maxFrame, baseIdx + 1);
  const t = clamped - baseIdx;
  const base = data.frames[String(baseIdx)];
  const next = data.frames[String(nextIdx)] ?? base;
  if (!base) return null;
  if (!next || t <= 0) return base;

  const nextMap = new Map(next.drivers.map((d) => [d.driver, d]));
  const drivers = base.drivers.map((d) => interpolateDriver(d, nextMap.get(d.driver), t));

  return {
    ...base,
    drivers,
    elapsed: lerp(base.elapsed, next.elapsed, t),
    lap: t < 0.5 ? base.lap : next.lap,
    status: t < 0.5 ? base.status : next.status,
    standings: t < 0.5 ? base.standings : next.standings,
  };
}

/* ─── Driver Avatar ─── */
function DriverAvatar({ src, code, size = 20, border }: { src?: string; code: string; size?: number; border?: string }) {
  return hasValidImage(src) ? (
    <img
      src={src}
      alt={code}
      width={size}
      height={size}
      className="rounded-full object-cover bg-muted shrink-0"
      style={{ width: size, height: size, border: border ? `2px solid ${border}` : undefined }}
      onError={(e) => { (e.target as HTMLImageElement).style.display = "none"; }}
    />
  ) : null;
}

/* ─── Telemetry Card ─── */
function TelemetryCard({ d, color, team, compound, tyreLife, sector, inPit, headshot, onClose }: {
  d: ReplayDriver; color: string; team: string;
  compound: string; tyreLife: number; sector: SectorData | null; inPit: boolean; headshot?: string; onClose: () => void;
}) {
  return (
    <div className="rounded-lg border border-border bg-card/95 backdrop-blur px-3 py-2 flex-1 min-w-0">
      <div className="flex items-center gap-2 mb-1.5">
        <DriverAvatar src={headshot} code={d.driver} size={24} border={color} />
        <div className="w-1 h-5 rounded-full" style={{ backgroundColor: color }} />
        <span className="font-bold text-xs" style={{ color }}>{d.driver}</span>
        <span className="text-[10px] text-muted-foreground truncate">{team}</span>
        {inPit && <span className="text-[8px] font-black px-1.5 py-0.5 rounded bg-yellow-500/20 text-yellow-600 animate-pulse">PIT</span>}
        <button onClick={onClose} className="ml-auto text-muted-foreground hover:text-foreground text-[10px]">✕</button>
      </div>
      <div className="grid grid-cols-6 gap-1.5">
        <div className="text-center">
          <p className="text-[8px] text-muted-foreground uppercase">Spd</p>
          <p className="text-base font-black leading-none" style={{ color: speedHue(d.speed) }}>{Math.round(d.speed)}</p>
          <p className="text-[7px] text-muted-foreground">km/h</p>
        </div>
        <div className="text-center">
          <p className="text-[8px] text-muted-foreground uppercase">Thr</p>
          <div className="w-full h-1 rounded-full bg-muted overflow-hidden mt-0.5">
            <div className="h-full bg-green-500 transition-all" style={{ width: `${d.throttle}%` }} />
          </div>
          <p className="text-[10px] font-bold mt-0.5">{Math.round(d.throttle)}%</p>
        </div>
        <div className="text-center">
          <p className="text-[8px] text-muted-foreground uppercase">Brk</p>
          <div className="w-full h-1 rounded-full bg-muted overflow-hidden mt-0.5">
            <div className="h-full bg-red-500 transition-all" style={{ width: `${Math.min(100, d.brake * 100)}%` }} />
          </div>
          <p className="text-[10px] font-bold mt-0.5">{d.brake > 0 ? "ON" : "OFF"}</p>
        </div>
        <div className="text-center">
          <p className="text-[8px] text-muted-foreground uppercase">Gear</p>
          <p className="text-lg font-black leading-none mt-px">{d.gear}</p>
        </div>
        <div className="text-center">
          <p className="text-[8px] text-muted-foreground uppercase">DRS</p>
          <p className={`text-[9px] font-bold mt-0.5 px-1 py-px rounded ${d.drs >= 10 ? "bg-green-500/20 text-green-500" : "bg-muted text-muted-foreground"}`}>
            {d.drs >= 10 ? "OPEN" : "—"}
          </p>
        </div>
        <div className="text-center">
          <p className="text-[8px] text-muted-foreground uppercase">Tyre</p>
          <p className="text-[9px] font-bold mt-0.5 px-1 py-px rounded" style={{ backgroundColor: tyreColor(compound) + "22", color: tyreTextColor(compound) }}>
            {compound ? compound.charAt(0) : "?"} L{tyreLife}
          </p>
        </div>
      </div>
      {/* Sector times row */}
      {sector && (
        <div className="flex gap-1.5 mt-1.5 pt-1.5 border-t border-border/40">
          {(["s1", "s2", "s3"] as const).map((k, i) => {
            const val = sector[k];
            const isBest = sector[`${k}_best` as keyof SectorData];
            const isPb = sector.pb && val != null;
            return (
              <div key={k} className="flex-1 text-center">
                <p className="text-[7px] text-muted-foreground uppercase">S{i + 1}</p>
                <p className={`text-[10px] font-bold font-mono ${isBest ? "text-purple-500" : isPb ? "text-green-500" : "text-foreground"}`}>
                  {fmtSector(val)}
                </p>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ════════════════════════════════════════════════════════════════════
   REPLAY TAB — Immersive full-screen race viewer
   ════════════════════════════════════════════════════════════════════ */
export default function ReplayTab({
  raceKey,
  isActive,
}: {
  raceKey: string;
  isActive: boolean;
}) {
  const [data, setData] = useState<ReplayData | null>(null);
  const [loading, setLoading] = useState(true);
  const [retryCount, setRetryCount] = useState(0);
  const [uiPlayhead, setUiPlayhead] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speedIdx, setSpeedIdx] = useState(0);
  const [showDrsOnTrack, setShowDrsOnTrack] = useState(true);
  const [showLappedMarkers, setShowLappedMarkers] = useState(false);
  const [leaderTrainOn, setLeaderTrainOn] = useState(false);
  const [isResetting, setIsResetting] = useState(false);
  const [focused, setFocused] = useState<string[]>([]);
  const [gapMode, setGapMode] = useState<"interval" | "gap">("interval");
  const [lapSummary, setLapSummary] = useState<ReplayLapSummaryData | null>(null);
  const [lapSummaryForLap, setLapSummaryForLap] = useState<number | null>(null);
  const [lapSummaryLoading, setLapSummaryLoading] = useState(false);
  const [lapSummaryError, setLapSummaryError] = useState<string | null>(null);
  const lapSummaryFetchGen = useRef(0);
  const { aiEnabled } = useAiCapabilities();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const labelWidthCacheRef = useRef<Record<string, number>>({});
  const staticLayerRef = useRef<HTMLCanvasElement | null>(null);
  const staticLayerKeyRef = useRef<string>("");
  const animRef = useRef<number | null>(null);
  const resetTimerRef = useRef<number | null>(null);
  const lastTsRef = useRef<number | null>(null);
  const lastUiTsRef = useRef<number>(0);
  const playheadRef = useRef(0);
  const isDark = useIsDark();

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
      setPlaying(false);
      setLeaderTrainOn(false);
    setFocused([]);
    setUiPlayhead(0);
    playheadRef.current = 0;
    fetchReplayData(raceKey, REPLAY_SAMPLE_INTERVAL)
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((err) => {
        if (!cancelled) {
          console.error(err);
          setData(null);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [raceKey, retryCount]);

  const frameIndex = data ? Math.floor(Math.max(0, Math.min(uiPlayhead, data.total_frames - 1))) : 0;
  const baseFrame: ReplayFrame | null = data?.frames[String(frameIndex)] ?? null;
  const renderFrame = data ? getRenderFrame(data, uiPlayhead) : null;
  const currentFrame = renderFrame ?? baseFrame;
  const chequeredElapsed = useMemo(() => {
    if (!data) return null;
    const chequered = data.rc_messages
      .filter((m) => {
        const flag = String(m.flag ?? "").toUpperCase();
        const msg = String(m.msg ?? "").toUpperCase();
        return flag.includes("CHEQUERED") || msg.includes("CHEQUERED");
      })
      .map((m) => m.t);
    if (!chequered.length) return null;
    return Math.min(...chequered);
  }, [data]);
  const leaderTrainCodesForEffect = (currentFrame?.standings ?? [])
    .filter((s) => !s.retired)
    .slice(0, 5)
    .map((s) => s.d);
  const approxTrackKm = useMemo(() => {
    if (!data) return null;
    const xs = data.track_outline.x;
    const ys = data.track_outline.y;
    if (xs.length < 3 || ys.length < 3) return null;
    let sum = 0;
    for (let i = 1; i < Math.min(xs.length, ys.length); i++) {
      sum += Math.hypot(xs[i] - xs[i - 1], ys[i] - ys[i - 1]);
    }
    sum += Math.hypot(xs[0] - xs[xs.length - 1], ys[0] - ys[ys.length - 1]);
    const km = sum / 1000;
    return Number.isFinite(km) && km > 1 ? km : null;
  }, [data]);
  const avgLapSec = useMemo(() => {
    if (!data || data.total_laps <= 0) return 90;
    const total = data.race_end - data.race_start;
    if (!Number.isFinite(total) || total <= 0) return 90;
    return Math.max(60, total / data.total_laps);
  }, [data]);
  const trackCum = useMemo(() => {
    if (!data) return { cum: [0], total: 0 };
    return buildTrackCumLengths(data.track_outline.x, data.track_outline.y);
  }, [data]);
  const renderLayers = useMemo(
    () => ({ ...DEFAULT_RENDER_LAYERS, drs: showDrsOnTrack }),
    [showDrsOnTrack],
  );
  const startFinishMarker = useMemo(() => (data ? inferStartFinishMarker(data) : null), [data]);

  const toggleFocus = useCallback((code: string) => {
    setLeaderTrainOn(false);
    setFocused((prev) =>
      prev.includes(code) ? prev.filter((d) => d !== code) : [...prev, code],
    );
  }, []);

  const seekPlayhead = useCallback(
    (next: number) => {
      if (!data) return;
      const clamped = Math.max(0, Math.min(next, data.total_frames - 1));
      playheadRef.current = clamped;
      setUiPlayhead(clamped);
    },
    [data],
  );

  const handleReset = useCallback(() => {
    seekPlayhead(0);
    setPlaying(false);
    setIsResetting(true);
    if (resetTimerRef.current != null) {
      window.clearTimeout(resetTimerRef.current);
    }
    resetTimerRef.current = window.setTimeout(() => {
      setIsResetting(false);
      resetTimerRef.current = null;
    }, 450);
  }, [seekPlayhead]);

  const handleTogglePlay = useCallback(() => {
    if (!data) return;
    if (playing) {
      setPlaying(false);
      return;
    }
    // If user presses play at race end, restart from lap 1.
    const maxFrame = Math.max(0, data.total_frames - 1);
    if (playheadRef.current >= maxFrame - 1e-3) {
      seekPlayhead(0);
    }
    lastTsRef.current = null;
    setPlaying(true);
  }, [data, playing, seekPlayhead]);

  useEffect(() => () => {
    if (resetTimerRef.current != null) {
      window.clearTimeout(resetTimerRef.current);
    }
  }, []);

  /* ── Canvas click → pick driver ── */
  const handleCanvasClick = useCallback(
    (e: React.MouseEvent<HTMLCanvasElement>) => {
      if (!data || !canvasRef.current) return;
      const frameForHit = getRenderFrame(data, playheadRef.current) ?? currentFrame;
      if (!frameForHit) return;
      const canvas = canvasRef.current;
      const rect = canvas.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const cX = e.clientX - rect.left;
      const cY = e.clientY - rect.top;
      const w = canvas.width / dpr, h = canvas.height / dpr;
      const { scale, cx, cy, xM, yM } = trackTransform(data.track_outline.x, data.track_outline.y, w, h);

      let closest: string | null = null;
      let minD = 28;
      const retiredSet = new Set(frameForHit.standings.filter((s) => s.retired).map((s) => s.d));
      const { halfWorldPx } = getTrackStrokeWidths(w, h);
      const worldTrackHalfWidth = halfWorldPx / Math.max(scale, 1e-6);
      for (const d of frameForHit.drivers) {
        if (retiredSet.has(d.driver)) continue;
        const [lx, ly] = lockPointToTrack(
          d.x,
          d.y,
          data.track_outline.x,
          data.track_outline.y,
          worldTrackHalfWidth,
        );
        const sx = cx + (lx - xM) * scale;
        const sy = cy - (ly - yM) * scale;
        const dist = Math.hypot(cX - sx, cY - sy);
        if (dist < minD) { minD = dist; closest = d.driver; }
      }
      if (closest) toggleFocus(closest);
    },
    [data, currentFrame, toggleFocus],
  );

  /* ── Draw one frame on canvas ── */
  const drawFrame = useCallback(
    (
      ctx: CanvasRenderingContext2D,
      f: ReplayFrame,
      rd: ReplayData,
      dark: boolean,
      focusSet: Set<string>,
      lowDetail: boolean,
      layers: { drs: boolean; speedHeat: boolean; throttleBrake: boolean; pitInfluence: boolean },
      showLapped: boolean,
      lappedDrivers: Set<string>,
      startMarker: { x: number; y: number; segIdx: number } | null,
    ) => {
      const dpr = window.devicePixelRatio || 1;
      const w = ctx.canvas.width / dpr, h = ctx.canvas.height / dpr;
      const tx = rd.track_outline.x, ty = rd.track_outline.y;
      const { scale, cx, cy, xM, yM } = trackTransform(tx, ty, w, h);
      const trackStroke = getTrackStrokeWidths(w, h);
      const toS = (x: number, y: number): [number, number] => [cx + (x - xM) * scale, cy - (y - yM) * scale];

      if (tx.length < 3) return;

      const staticLayerKey = [
        ctx.canvas.width,
        ctx.canvas.height,
        dark ? "1" : "0",
        xM.toFixed(2), yM.toFixed(2), scale.toFixed(4),
        tx.length,
        rd.corners?.x.length ?? 0,
        rd.sector_markers?.length ?? 0,
        (rd.sector_markers ?? [])
          .map((m) => `${m.label}:${m.x.toFixed(1)},${m.y.toFixed(1)}`)
          .join("|"),
        layers.drs ? "drs1" : "drs0",
        startMarker ? `${startMarker.x.toFixed(2)}|${startMarker.y.toFixed(2)}|${startMarker.segIdx}` : "default-start",
      ].join("|");

      if (!staticLayerRef.current || staticLayerKeyRef.current !== staticLayerKey) {
        const staticCanvas = document.createElement("canvas");
        staticCanvas.width = ctx.canvas.width;
        staticCanvas.height = ctx.canvas.height;
        const sctx = staticCanvas.getContext("2d");
        if (sctx) {
          sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          sctx.clearRect(0, 0, w, h);
          sctx.fillStyle = dark ? "#151c28" : "#f0f2f7";
          sctx.fillRect(0, 0, w, h);

          const trackPath = () => {
            sctx.beginPath();
            const [s0x, s0y] = toS(tx[0], ty[0]);
            sctx.moveTo(s0x, s0y);
            for (let i = 1; i < tx.length; i++) {
              const [px, py] = toS(tx[i], ty[i]);
              sctx.lineTo(px, py);
            }
          };

          trackPath();
          sctx.strokeStyle = dark ? "#1e2140" : "#a8b0c4";
          sctx.lineWidth = trackStroke.outer;
          sctx.lineCap = "round";
          sctx.lineJoin = "round";
          sctx.stroke();

          trackPath();
          sctx.strokeStyle = dark ? "#10132a" : "#d0d5e3";
          sctx.lineWidth = trackStroke.inner;
          sctx.stroke();

          trackPath();
          sctx.strokeStyle = dark ? "rgba(255,255,255,0.03)" : "rgba(0,0,0,0.04)";
          sctx.lineWidth = 0.8;
          sctx.setLineDash([14, 10]);
          sctx.stroke();
          sctx.setLineDash([]);

          // Start/finish marker
          if (tx.length > 1) {
            const marker = startMarker ?? { x: tx[0], y: ty[0], segIdx: 0 };
            const segIdx = Math.max(0, Math.min(marker.segIdx, tx.length - 2));
            const [sx0, sy0] = toS(marker.x, marker.y);
            const [sx1, sy1] = toS(tx[segIdx + 1], ty[segIdx + 1]);
            const vx = sx1 - sx0;
            const vy = sy1 - sy0;
            const mag = Math.hypot(vx, vy) || 1;
            const nx = -vy / mag;
            const ny = vx / mag;
            const half = 12;
            const ax = sx0 + nx * half;
            const ay = sy0 + ny * half;
            const bx = sx0 - nx * half;
            const by = sy0 - ny * half;

            sctx.strokeStyle = dark ? "#fff" : "#111";
            sctx.lineWidth = 4;
            sctx.beginPath();
            sctx.moveTo(ax, ay);
            sctx.lineTo(bx, by);
            sctx.stroke();

            const blocks = 6;
            for (let i = 0; i < blocks; i++) {
              const t0 = i / blocks;
              const t1 = (i + 1) / blocks;
              const x0 = ax + (bx - ax) * t0;
              const y0 = ay + (by - ay) * t0;
              const x1 = ax + (bx - ax) * t1;
              const y1 = ay + (by - ay) * t1;
              sctx.strokeStyle = i % 2 === 0 ? "#fff" : "#000";
              sctx.lineWidth = 2;
              sctx.beginPath();
              sctx.moveTo(x0, y0);
              sctx.lineTo(x1, y1);
              sctx.stroke();
            }

            // Keep a visible checkered marker outside the circuit near finish.
            const mx = (ax + bx) * 0.5;
            const my = (ay + by) * 0.5;
            const flagX = mx + nx * 40;
            const flagY = my + ny * 40;
            const flagText = "🏁";
            sctx.font = "700 12px system-ui";
            const chipW = 20;
            const chipH = 20;
            sctx.fillStyle = dark ? "rgba(17,24,39,0.86)" : "rgba(255,255,255,0.9)";
            sctx.strokeStyle = dark ? "rgba(248,250,252,0.25)" : "rgba(15,23,42,0.18)";
            sctx.lineWidth = 1;
            sctx.beginPath();
            sctx.roundRect(flagX - chipW / 2, flagY - chipH / 2, chipW, chipH, 5);
            sctx.fill();
            sctx.stroke();
            sctx.fillStyle = dark ? "rgba(248,250,252,0.9)" : "rgba(15,23,42,0.84)";
            sctx.textAlign = "center";
            sctx.textBaseline = "middle";
            sctx.fillText(flagText, flagX, flagY + 0.5);
          }

          if (rd.corners) {
            sctx.font = "600 10px system-ui";
            sctx.textAlign = "center";
            sctx.textBaseline = "middle";

            const labels: Array<{
              px: number;
              py: number;
              label: string;
              chipW: number;
              chipH: number;
              baseX: number;
              baseY: number;
              lx: number;
              ly: number;
              nx: number;
              ny: number;
            }> = [];

            for (let i = 0; i < rd.corners.x.length; i++) {
              const [px, py] = toS(rd.corners.x[i], rd.corners.y[i]);
              const label = "T" + rd.corners.numbers[i];
              const tw = sctx.measureText(label).width;
              const chipW = Math.max(18, tw + 8);
              const chipH = 12;

              // Compute a local outward normal so labels sit next to turns, not on top of track.
              const prevIdx = i === 0 ? rd.corners.x.length - 1 : i - 1;
              const nextIdx = i === rd.corners.x.length - 1 ? 0 : i + 1;
              const [pPrevX, pPrevY] = toS(rd.corners.x[prevIdx], rd.corners.y[prevIdx]);
              const [pNextX, pNextY] = toS(rd.corners.x[nextIdx], rd.corners.y[nextIdx]);
              const txv = pNextX - pPrevX;
              const tyv = pNextY - pPrevY;
              const tmag = Math.hypot(txv, tyv) || 1;
              let nx = -tyv / tmag;
              let ny = txv / tmag;

              // Flip the normal so it points away from the circuit center.
              const awayX = px - cx;
              const awayY = py - cy;
              if (awayX * nx + awayY * ny < 0) {
                nx = -nx;
                ny = -ny;
              }

              const baseOffset = 15;
              const baseX = px + nx * baseOffset;
              const baseY = py + ny * baseOffset;
              labels.push({
                px,
                py,
                label,
                chipW,
                chipH,
                baseX,
                baseY,
                lx: baseX,
                ly: baseY,
                nx,
                ny,
              });
            }

            // De-overlap pass for dense areas (e.g. opposite sides close in projection).
            for (let iter = 0; iter < 10; iter++) {
              for (let i = 0; i < labels.length; i++) {
                for (let j = i + 1; j < labels.length; j++) {
                  const a = labels[i];
                  const b = labels[j];
                  const pad = 4;
                  const dx = a.lx - b.lx;
                  const dy = a.ly - b.ly;
                  const minX = (a.chipW + b.chipW) * 0.5 + pad;
                  const minY = (a.chipH + b.chipH) * 0.5 + pad;
                  if (Math.abs(dx) < minX && Math.abs(dy) < minY) {
                    const pushX = (minX - Math.abs(dx)) * 0.24;
                    const pushY = (minY - Math.abs(dy)) * 0.24;
                    const sx = dx >= 0 ? 1 : -1;
                    const sy = dy >= 0 ? 1 : -1;
                    a.lx += sx * pushX;
                    b.lx -= sx * pushX;
                    a.ly += sy * pushY;
                    b.ly -= sy * pushY;
                  }
                }
              }

              // Keep labels near their curve while still allowing separation.
              for (const l of labels) {
                l.lx = l.lx * 0.84 + l.baseX * 0.16 + l.nx * 0.25;
                l.ly = l.ly * 0.84 + l.baseY * 0.16 + l.ny * 0.25;
              }
            }

            for (const l of labels) {
              const chipX = l.lx - l.chipW / 2;
              const chipY = l.ly - l.chipH / 2;

              // Small corner anchor + leader line to keep association clear in dense sections.
              sctx.beginPath();
              sctx.arc(l.px, l.py, 1.8, 0, Math.PI * 2);
              sctx.fillStyle = dark ? "rgba(248,250,252,0.55)" : "rgba(15,23,42,0.45)";
              sctx.fill();
              sctx.beginPath();
              sctx.moveTo(l.px, l.py);
              sctx.lineTo(l.lx - l.nx * 2, l.ly - l.ny * 2);
              sctx.strokeStyle = dark ? "rgba(248,250,252,0.3)" : "rgba(15,23,42,0.22)";
              sctx.lineWidth = 1;
              sctx.stroke();

              // Lighter chip so it does not dominate the map.
              sctx.fillStyle = dark ? "rgba(17,24,39,0.55)" : "rgba(255,255,255,0.6)";
              sctx.strokeStyle = dark ? "rgba(248,250,252,0.22)" : "rgba(15,23,42,0.2)";
              sctx.beginPath();
              sctx.roundRect(chipX, chipY, l.chipW, l.chipH, 4);
              sctx.fill();
              sctx.stroke();

              sctx.fillStyle = dark ? "rgba(248,250,252,0.86)" : "rgba(15,23,42,0.72)";
              sctx.fillText(l.label, l.lx, l.ly + 0.2);
            }
          }

          if (rd.sector_markers?.length) {
            const markerColors: Record<string, string> = {
              S1: "#22c55e",
              S2: "#f59e0b",
              S3: "#a855f7",
            };
            const markerHalfLen = Math.max(7, Math.min(11, Math.min(w, h) * 0.014));
            const markerFont = Math.max(7, Math.min(10, Math.min(w, h) * 0.012));
            sctx.textAlign = "center";
            sctx.textBaseline = "middle";
            for (const marker of rd.sector_markers) {
              if (!Number.isFinite(marker.x) || !Number.isFinite(marker.y)) continue;
              const label = String(marker.label ?? "").toUpperCase();
              const [mx, my] = toS(marker.x, marker.y);
              const color = markerColors[label] ?? "#38bdf8";
              sctx.font = `700 ${markerFont}px monospace`;
              const chipW = Math.max(18, sctx.measureText(label).width + 8);
              const chipH = markerFont + 5;
              const nearest = nearestTrackPointOnPolyline(marker.x, marker.y, tx, ty);
              const segIdx = Math.max(0, Math.min(nearest.segIdx, tx.length - 2));
              const [sx1, sy1] = toS(tx[segIdx], ty[segIdx]);
              const [sx2, sy2] = toS(tx[segIdx + 1], ty[segIdx + 1]);
              const vx = sx2 - sx1;
              const vy = sy2 - sy1;
              const mag = Math.hypot(vx, vy) || 1;
              const nx = -vy / mag;
              const ny = vx / mag;
              const ax = mx + nx * markerHalfLen;
              const ay = my + ny * markerHalfLen;
              const bx = mx - nx * markerHalfLen;
              const by = my - ny * markerHalfLen;

              // Thin cross-track marker so it reads as a split line, not a wall.
              sctx.strokeStyle = dark ? "rgba(248,250,252,0.92)" : "rgba(15,23,42,0.85)";
              sctx.lineWidth = 1.1;
              sctx.beginPath();
              sctx.moveTo(ax, ay);
              sctx.lineTo(bx, by);
              sctx.stroke();
              sctx.strokeStyle = color;
              sctx.lineWidth = 0.75;
              sctx.beginPath();
              sctx.moveTo(ax, ay);
              sctx.lineTo(bx, by);
              sctx.stroke();

              sctx.fillStyle = dark ? "rgba(17,24,39,0.78)" : "rgba(255,255,255,0.88)";
              sctx.strokeStyle = dark ? "rgba(248,250,252,0.22)" : "rgba(15,23,42,0.18)";
              sctx.beginPath();
              sctx.roundRect(mx - chipW / 2, my - markerHalfLen - chipH - 4, chipW, chipH, 3);
              sctx.fill();
              sctx.stroke();
              sctx.fillStyle = color;
              sctx.fillText(label, mx, my - markerHalfLen - (chipH / 2) - 4 + 0.4);
            }
          }

          if (layers.drs) {
            const drsZones = rd.drs_zones?.length
              ? rd.drs_zones
              : estimateDrsZonesFromTrack(rd.track_outline.x, rd.track_outline.y);
            for (const zone of drsZones) {
              const n = Math.min(zone.x.length, zone.y.length);
              if (n < 2) continue;
              sctx.beginPath();
              const [zx0, zy0] = toS(zone.x[0], zone.y[0]);
              sctx.moveTo(zx0, zy0);
              for (let i = 1; i < n; i++) {
                const [zx, zy] = toS(zone.x[i], zone.y[i]);
                sctx.lineTo(zx, zy);
              }
              sctx.strokeStyle = rd.drs_zones?.length ? "rgba(34,197,94,0.7)" : "rgba(56,189,248,0.68)";
              sctx.lineWidth = 3;
              sctx.setLineDash(rd.drs_zones?.length ? [] : [7, 5]);
              sctx.stroke();
              sctx.setLineDash([]);
            }
          }
        }
        staticLayerRef.current = staticCanvas;
        staticLayerKeyRef.current = staticLayerKey;
      }

      ctx.clearRect(0, 0, w, h);
      if (staticLayerRef.current) {
        ctx.drawImage(staticLayerRef.current, 0, 0, w, h);
      }
      applyTrackStatusCanvasEffect(ctx, w, h, f.status, "tint", "replay");

      // Drivers: backmarkers first so leaders render on top.
      // Ignore retired drivers so DNF cars disappear from map position.
      const standingsByDriver = new Map(f.standings.map((s) => [s.d, s]));
      const sorted = [...f.drivers]
        .filter((d) => {
          const st = standingsByDriver.get(d.driver);
          return !!st && !st.retired;
        })
        .sort((a, b) => {
          const aP = standingsByDriver.get(a.driver)?.p ?? 99;
          const bP = standingsByDriver.get(b.driver)?.p ?? 99;
          return bP - aP;
        });
      const labelsToDraw: Array<{
        driver: string;
        color: string;
        isFoc: boolean;
        px: number;
        py: number;
        r: number;
      }> = [];

      for (const d of sorted) {
        const st = standingsByDriver.get(d.driver);
        const isLapped = !!st && lappedDrivers.has(d.driver);
        const worldTrackHalfWidth = trackStroke.halfWorldPx / Math.max(scale, 1e-6);
        const [lx, ly] = lockPointToTrack(d.x, d.y, tx, ty, worldTrackHalfWidth);
        const [px, py] = toS(lx, ly);
        const isFoc = focusSet.has(d.driver);
        const r = isFoc ? 9 : lowDetail ? 4.5 : 5.5;
        const showExtra = !lowDetail || isFoc;

        if (showExtra) {
          // Glow
          const glow = ctx.createRadialGradient(px, py, 0, px, py, r + 14);
          glow.addColorStop(0, d.color + (isFoc ? "70" : "30"));
          glow.addColorStop(1, d.color + "00");
          ctx.beginPath();
          ctx.arc(px, py, r + 14, 0, Math.PI * 2);
          ctx.fillStyle = glow;
          ctx.fill();
        }

        // Dot
        ctx.beginPath();
        ctx.arc(px, py, r, 0, Math.PI * 2);
        ctx.fillStyle = layers.speedHeat ? speedHue(d.speed) : d.color;
        ctx.fill();
        ctx.strokeStyle = isFoc ? "#fff" : (dark ? "rgba(255,255,255,0.5)" : "#fff");
        ctx.lineWidth = isFoc ? 2.5 : 1.2;
        ctx.stroke();

        // DRS indicator
        if (showExtra && d.drs >= 10) {
          ctx.beginPath();
          ctx.arc(px, py, r + 4, -Math.PI * 0.8, -Math.PI * 0.2);
          ctx.strokeStyle = "#22c55e";
          ctx.lineWidth = 2;
          ctx.stroke();
        }
        // Brake indicator
        if (showExtra && d.brake > 50) {
          ctx.beginPath();
          ctx.arc(px, py, r + 4, Math.PI * 0.2, Math.PI * 0.8);
          ctx.strokeStyle = "#ef4444";
          ctx.lineWidth = 2;
          ctx.stroke();
        }

        if (layers.throttleBrake) {
          const ringColor = d.brake > 30 ? "#ef4444" : d.throttle > 75 ? "#22c55e" : "#f59e0b";
          ctx.beginPath();
          ctx.arc(px, py, r + 2.8, 0, Math.PI * 2);
          ctx.strokeStyle = ringColor + "AA";
          ctx.lineWidth = 1.7;
          ctx.stroke();
        }

        if (layers.pitInfluence) {
          const st = f.standings.find((s) => s.d === d.driver);
          if (st?.inPit) {
            ctx.beginPath();
            ctx.arc(px, py, r + 8, 0, Math.PI * 2);
            ctx.strokeStyle = "rgba(250,204,21,0.95)";
            ctx.lineWidth = 2.5;
            ctx.stroke();
          }
        }

        if (showLapped && isLapped) {
          ctx.beginPath();
          ctx.arc(px, py, r + 8.8, 0, Math.PI * 2);
          ctx.strokeStyle = "rgba(59,130,246,0.95)";
          ctx.lineWidth = 2.4;
          ctx.stroke();
        }
        labelsToDraw.push({ driver: d.driver, color: d.color, isFoc, px, py, r });
      }

      // Draw all labels in a final pass so they stay visible above dots/glows.
      for (const label of labelsToDraw) {
        ctx.font = `bold ${label.isFoc ? 11 : 9}px system-ui`;
        const cached = labelWidthCacheRef.current[label.driver];
        const tw = cached ?? ctx.measureText(label.driver).width;
        if (cached == null) labelWidthCacheRef.current[label.driver] = tw;
        const labelX = label.px - tw / 2 - 3;
        const labelY = label.py - label.r - 12;
        ctx.fillStyle = dark ? "rgba(0,0,0,0.75)" : "rgba(255,255,255,0.88)";
        ctx.beginPath();
        ctx.roundRect(labelX, labelY, tw + 6, 13, 3);
        ctx.fill();
        ctx.strokeStyle = label.color + (label.isFoc ? "bb" : "44");
        ctx.lineWidth = label.isFoc ? 1.2 : 0.4;
        ctx.stroke();
        ctx.fillStyle = dark ? "#eee" : "#1a1a2e";
        ctx.textAlign = "center";
        ctx.fillText(label.driver, label.px, labelY + 10);
      }

      applyTrackStatusCanvasEffect(ctx, w, h, f.status, "frame", "replay");
    },
    [],
  );

  /* ── Canvas resize ── */
  const resizeCanvas = useCallback(() => {
    const c = canvasRef.current;
    if (!c) return;
    const p = c.parentElement;
    if (!p) return;
    const dpr = window.devicePixelRatio || 1;
    const r = p.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    // Only invalidate the static layer cache when dimensions actually change.
    const newW = Math.round(r.width * dpr);
    const newH = Math.round(r.height * dpr);
    if (c.width === newW && c.height === newH) return;
    c.width = newW;
    c.height = newH;
    c.style.width = `${r.width}px`;
    c.style.height = `${r.height}px`;
    // Invalidate cached static layer so it is redrawn at the new size.
    staticLayerRef.current = null;
    staticLayerKeyRef.current = "";
  }, []);

  const drawAtPlayhead = useCallback(
    (ph: number) => {
      if (!data || !canvasRef.current) return;
      const frameToDraw = getRenderFrame(data, ph);
      if (!frameToDraw) return;
      const frameLappedDriverSet = computeLappedDriverSet(frameToDraw.standings);
      const ctx = canvasRef.current.getContext("2d");
      if (!ctx) return;
      const dpr = window.devicePixelRatio || 1;
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawFrame(
        ctx,
        frameToDraw,
        data,
        isDark,
        new Set(focused),
        playing,
        renderLayers,
        showLappedMarkers,
        frameLappedDriverSet,
        startFinishMarker,
      );
      ctx.restore();
    },
    [data, drawFrame, focused, isDark, playing, renderLayers, showLappedMarkers, startFinishMarker],
  );

  // ResizeObserver on the canvas parent — reacts to sidebar open/close,
  // tab switches, focused-driver bar, any flex layout change (not just window resize).
  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const p = c.parentElement;
    if (!p) return;
    resizeCanvas();
    const ro = new ResizeObserver(() => {
      resizeCanvas();
      drawAtPlayhead(playheadRef.current);
    });
    ro.observe(p);
    return () => ro.disconnect();
  }, [resizeCanvas, drawAtPlayhead, data]);

  useEffect(() => {
    drawAtPlayhead(playheadRef.current);
  }, [drawAtPlayhead]);

  useEffect(() => {
    drawAtPlayhead(uiPlayhead);
  }, [uiPlayhead, drawAtPlayhead]);

  useEffect(() => {
    if (!isActive) return;
    const raf = requestAnimationFrame(() => {
      resizeCanvas();
      drawAtPlayhead(playheadRef.current);
    });
    return () => cancelAnimationFrame(raf);
  }, [isActive, resizeCanvas, drawAtPlayhead]);

  /* ── Animation loop ── */
  useEffect(() => {
    if (!playing || !data) return;
    const tick = (ts: number) => {
      if (lastTsRef.current == null) lastTsRef.current = ts;
      const dtMs = ts - lastTsRef.current;
      lastTsRef.current = ts;
      const frameAdvance = (dtMs / (data.sample_interval * 1000)) * SPEEDS[speedIdx].rate;
      let next = playheadRef.current + frameAdvance;
      if (next >= data.total_frames - 1) {
        next = data.total_frames - 1;
        playheadRef.current = next;
        drawAtPlayhead(next);
        setUiPlayhead(next);
        setPlaying(false);
        return;
      }
      playheadRef.current = next;
      drawAtPlayhead(next);
      if (ts - lastUiTsRef.current >= UI_SYNC_INTERVAL_MS) {
        lastUiTsRef.current = ts;
        setUiPlayhead(next);
      }
      animRef.current = requestAnimationFrame(tick);
    };
    animRef.current = requestAnimationFrame(tick);
    return () => {
      lastTsRef.current = null;
      if (animRef.current) cancelAnimationFrame(animRef.current);
    };
  }, [playing, data, speedIdx, drawAtPlayhead]);

  useEffect(() => {
    if (!leaderTrainOn) return;
    setFocused((prev) =>
      prev.length === leaderTrainCodesForEffect.length && prev.every((d, i) => d === leaderTrainCodesForEffect[i])
        ? prev
        : leaderTrainCodesForEffect,
    );
  }, [leaderTrainOn, leaderTrainCodesForEffect]);

  const standingsForUi = useMemo(() => {
    if (!currentFrame || !data) return [];
    const raceFinished =
      (chequeredElapsed != null && currentFrame.elapsed >= chequeredElapsed - 0.05)
      || uiPlayhead >= data.total_frames - 1 - 1e-3;
    const standingByDriver = new Map(currentFrame.standings.map((s) => [s.d, s]));
    const speedByDriver = new Map(currentFrame.drivers.map((d) => [d.driver, Math.round(d.speed)]));

    // After checkered, freeze to official race-order standings instead of map position.
    if (raceFinished) {
      return currentFrame.standings
        .filter((s) => !s.retired)
        .map((s) => ({
          ...s,
          speed: speedByDriver.get(s.d) ?? s.speed,
          _liveProgress: s.l,
        }));
    }
    const prevKey = String(Math.max(0, frameIndex - 1));
    const prevFrame = data.frames[prevKey];
    const prevFracByDriver = new Map<string, number>();
    if (prevFrame) {
      for (const d of prevFrame.drivers) {
        prevFracByDriver.set(
          d.driver,
          projectProgressOnPolyline(
            d.x,
            d.y,
            data.track_outline.x,
            data.track_outline.y,
            trackCum.cum,
            trackCum.total,
          ),
        );
      }
    }

    // Infer lap direction from observed movement between two nearby frames.
    let signedDeltaSum = 0;
    let signedDeltaCount = 0;
    for (const d of currentFrame.drivers) {
      const prevFrac = prevFracByDriver.get(d.driver);
      if (prevFrac == null) continue;
      const curFrac = projectProgressOnPolyline(
        d.x,
        d.y,
        data.track_outline.x,
        data.track_outline.y,
        trackCum.cum,
        trackCum.total,
      );
      const delta = circularTrackDelta(curFrac, prevFrac);
      if (Math.abs(delta) < 1e-4) continue;
      signedDeltaSum += delta;
      signedDeltaCount += 1;
    }
    const reverseDirection = signedDeltaCount > 0 && signedDeltaSum < 0;

    const projected = currentFrame.drivers
      .map((d) => {
        const s = standingByDriver.get(d.driver);
        if (!s || s.retired) return null;
        const rawFrac = projectProgressOnPolyline(
          d.x,
          d.y,
          data.track_outline.x,
          data.track_outline.y,
          trackCum.cum,
          trackCum.total,
        );
        const frac = reverseDirection ? 1 - rawFrac : rawFrac;
        return {
          ...s,
          speed: Math.round(d.speed),
          _liveProgress: s.l + frac,
        };
      })
      .filter((s): s is ReplayFrame["standings"][number] & { _liveProgress: number } => s != null)
      .sort((a, b) => b._liveProgress - a._liveProgress);

    if (!projected.length) return [];

    const out = projected.map((s, idx) => ({
      ...s,
      p: idx + 1,
      gap: "",
      interval: "",
    }));

    const leader = projected[0];
    for (let i = 1; i < out.length; i++) {
      const cur = projected[i];
      const prev = projected[i - 1];
      const gapLaps = Math.max(0, leader._liveProgress - cur._liveProgress);
      const intLaps = Math.max(0, prev._liveProgress - cur._liveProgress);
      if (gapLaps >= 0.98) {
        const lapsDown = Math.max(1, Math.floor(gapLaps + 1e-6));
        out[i].gap = `+${lapsDown} LAP${lapsDown > 1 ? "S" : ""}`;
      } else {
        const gapSec = gapLaps * avgLapSec;
        out[i].gap = gapSec > 0.05 ? `+${gapSec.toFixed(1)}s` : "";
      }
      if (intLaps >= 0.98) {
        const lapsDown = Math.max(1, Math.floor(intLaps + 1e-6));
        out[i].interval = `+${lapsDown} LAP${lapsDown > 1 ? "S" : ""}`;
      } else {
        const intSec = intLaps * avgLapSec;
        out[i].interval = intSec > 0.05 ? `+${intSec.toFixed(1)}s` : "";
      }
    }

    return out;
  }, [avgLapSec, chequeredElapsed, currentFrame, data, frameIndex, trackCum.cum, trackCum.total, uiPlayhead]);
  const pitStopCountByDriver = useMemo(() => {
    if (!data) return new Map<string, number>();
    const counts = new Map<string, number>();
    const lastInPit = new Map<string, boolean>();
    for (let i = 0; i <= frameIndex; i++) {
      const f = data.frames[String(i)];
      if (!f) continue;
      for (const s of f.standings) {
        const prev = lastInPit.get(s.d) ?? false;
        if (!prev && s.inPit) {
          counts.set(s.d, (counts.get(s.d) ?? 0) + 1);
        }
        lastInPit.set(s.d, s.inPit);
      }
    }
    return counts;
  }, [data, frameIndex]);

  /** Lap number for Lap Intelligence: follows the replay leader lap (same as frame `lap`), not the slowest car on track. */
  const summaryLap = useMemo(() => {
    if (!data || data.total_laps < 1) return null;
    const raw = currentFrame?.lap ?? data.frames["0"]?.lap ?? 1;
    if (!Number.isFinite(raw)) return 1;
    return Math.max(1, Math.min(data.total_laps, Math.round(raw)));
  }, [data, currentFrame?.lap]);

  const lapReportReady =
    summaryLap != null &&
    lapSummary != null &&
    lapSummaryForLap === summaryLap &&
    !lapSummaryError;
  const emphasizeLapGenerate =
    aiEnabled === true &&
    summaryLap != null &&
    !lapSummaryLoading &&
    !lapReportReady;

  const fetchLapSummary = useCallback((lap: number, forceRefresh = false) => {
    const gen = ++lapSummaryFetchGen.current;
    setLapSummaryLoading(true);
    setLapSummaryError(null);
    dashboardApi
      .replayLapSummary(lap, undefined, forceRefresh)
      .then((res) => {
        if (lapSummaryFetchGen.current !== gen) return;
        setLapSummary(res);
        setLapSummaryForLap(lap);
      })
      .catch((err) => {
        if (lapSummaryFetchGen.current !== gen) return;
        setLapSummary(null);
        setLapSummaryForLap(null);
        setLapSummaryError(err instanceof Error ? err.message : "Failed to load lap intelligence.");
      })
      .finally(() => {
        if (lapSummaryFetchGen.current !== gen) return;
        setLapSummaryLoading(false);
      });
  }, []);

  useEffect(() => {
    lapSummaryFetchGen.current += 1;
    setLapSummary(null);
    setLapSummaryForLap(null);
    setLapSummaryError(null);
    setLapSummaryLoading(false);
  }, [summaryLap, raceKey]);

  useEffect(() => {
    if (aiEnabled === false) {
      lapSummaryFetchGen.current += 1;
      setLapSummary(null);
      setLapSummaryForLap(null);
      setLapSummaryError(null);
      setLapSummaryLoading(false);
    }
  }, [aiEnabled]);

  /* ── Loading / Error ── */
  if (loading) {
    return (
      <div className="flex h-full min-h-0 w-full items-center justify-center rounded-lg bg-muted/5 text-muted-foreground ring-1 ring-inset ring-border/30">
        <div
          className="flex flex-col items-center justify-center gap-4 px-4 py-12"
          role="status"
          aria-live="polite"
          aria-busy="true"
        >
          <div className="h-10 w-10 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          <div className="space-y-1 text-center">
            <p className="text-sm font-semibold text-foreground">Building replay data...</p>
            <p className="mx-auto max-w-xs text-xs leading-relaxed text-muted-foreground">
              Interpolating telemetry for all 20 drivers - this usually takes a few seconds.
            </p>
          </div>
        </div>
      </div>
    );
  }
  if (!data) {
    return (
      <DashboardPanelError
        variant="fill"
        message="Failed to load replay data"
        onRetry={() => setRetryCount((c) => c + 1)}
      />
    );
  }

  const activeStandings = standingsForUi;
  const retiredStandings = currentFrame?.standings.filter((s) => s.retired) ?? [];
  const activeDriverSet = new Set(activeStandings.map((s) => s.d));
  const focusedDrivers = currentFrame?.drivers.filter((d) => focused.includes(d.driver) && activeDriverSet.has(d.driver)) ?? [];
  const leaderTrainCodes = activeStandings.slice(0, 5).map((s) => s.d);
  const recentRc = currentFrame ? getRecentRc(data.rc_messages, currentFrame.elapsed) : [];
  const eventFlag = countryToFlag(data.country);
  const raceFinished =
    !!currentFrame
    && (
      (chequeredElapsed != null && currentFrame.elapsed >= chequeredElapsed - 0.05)
      || uiPlayhead >= data.total_frames - 1 - 1e-3
    );
  const drsOpenDrivers = currentFrame?.drivers.filter((d) => d.drs >= 10).length ?? 0;
  const hasDrsZones = (data.drs_zones?.length ?? 0) > 0;
  const hasEstimatedDrsZones = !hasDrsZones && estimateDrsZonesFromTrack(data.track_outline.x, data.track_outline.y).length > 0;
  const lappedDriverSet = computeLappedDriverSet(activeStandings);
  const lappedCount = lappedDriverSet.size;

  const raceFinishedNow =
    !!currentFrame
    && (
      (chequeredElapsed != null && currentFrame.elapsed >= chequeredElapsed - 0.05)
      || uiPlayhead >= data.total_frames - 1 - 1e-3
      || currentFrame.lap >= data.total_laps
    );

  const selectedDriverCode = focused[0] ?? activeStandings[0]?.d ?? null;
  const selectedStanding = selectedDriverCode
    ? activeStandings.find((s) => s.d === selectedDriverCode) ?? null
    : null;

  const strategyIntel = (() => {
    if (!selectedStanding) return null;
    const pitLossSec = 22;
    const projectedTyreLife = selectedStanding.tyreLife + Math.max(0, Math.round((data.total_laps - selectedStanding.l) * 0.32));
    let rejoinPos = selectedStanding.p + Math.round(pitLossSec / 3.3);
    rejoinPos = Math.max(1, Math.min(rejoinPos, activeStandings.length || 20));
    const undercutDelta = Math.max(-2.8, Math.min(2.8, (20 - selectedStanding.tyreLife) * 0.06));
    const overcutDelta = Math.max(-2.8, Math.min(2.8, (selectedStanding.tyreLife - 14) * 0.05));
    return { pitLossSec, projectedTyreLife, rejoinPos, undercutDelta, overcutDelta };
  })();

  const tyreCliff = (() => {
    if (!selectedDriverCode || !selectedStanding) return null;
    const drvSectors = data.sectors[selectedDriverCode] ?? {};
    const laps: number[] = [];
    for (let l = Math.max(2, selectedStanding.l - 7); l <= selectedStanding.l; l++) {
      const lt = drvSectors[l]?.lapTime;
      if (typeof lt === "number") laps.push(lt);
    }
    if (laps.length < 4) return null;
    const early = laps.slice(0, Math.floor(laps.length / 2));
    const late = laps.slice(Math.floor(laps.length / 2));
    const meanEarly = early.reduce((a, b) => a + b, 0) / early.length;
    const meanLate = late.reduce((a, b) => a + b, 0) / late.length;
    const delta = meanLate - meanEarly;
    return { delta, risk: delta > 0.9 ? "HIGH" : delta > 0.45 ? "MEDIUM" : "LOW" };
  })();

  const restartPerf = (() => {
    if (!selectedDriverCode || !currentFrame) return null;
    const frames = Object.values(data.frames);
    const idx = Math.floor(Math.max(0, Math.min(uiPlayhead, data.total_frames - 1)));
    let restartIdx = -1;
    for (let i = Math.max(1, idx - 250); i <= idx; i++) {
      const prev = frames[i - 1];
      const cur = frames[i];
      if (!prev || !cur) continue;
      if (prev.status !== "Green" && cur.status === "Green") restartIdx = i;
    }
    if (restartIdx < 1) return null;
    const p0 = frames[Math.max(0, restartIdx - 1)]?.standings.find((s) => s.d === selectedDriverCode)?.p;
    const p2 = frames[Math.min(frames.length - 1, restartIdx + 30)]?.standings.find((s) => s.d === selectedDriverCode)?.p;
    if (!p0 || !p2) return null;
    return p0 - p2;
  })();

  return (
    <div className="flex h-full min-h-[calc(100dvh-9rem)] flex-col overflow-hidden rounded-lg border border-border/55 bg-muted/[0.09] shadow-sm dark:bg-muted/12">
      {/* ── Top bar: event identity ── */}
      <div className="flex shrink-0 items-center justify-center gap-2 border-b border-border/35 bg-muted/10 px-3 py-2.5 backdrop-blur-sm dark:bg-muted/15">
        <span className="text-base leading-none">{eventFlag}</span>
        <div className="text-center leading-tight">
          <p className="font-black text-sm md:text-base uppercase tracking-wide text-foreground">
            {(data.event_name ?? "Grand Prix")} {data.year ?? ""}
          </p>
          <p className="text-[10px] text-muted-foreground">
            {data.circuit ?? "Circuit"}{data.country ? `, ${data.country}` : ""}
            {" · "}
            {data.corners?.numbers?.length ?? 0} turns
            {approxTrackKm != null ? ` · ${approxTrackKm.toFixed(2)} km` : ""}
          </p>
        </div>
      </div>

      {/* Race context ribbon + actions */}
      <div
        className={cn(
          "flex flex-wrap items-center gap-1.5 border-b px-3 py-1 text-[9px]",
          trackStatusRibbonBarClass(currentFrame?.status),
        )}
      >
        {currentFrame ? (
          <span
            className={cn(
              "inline-flex shrink-0 items-center rounded-md border px-2 py-0.5 font-semibold tabular-nums leading-none",
              "border-primary/35 bg-primary/[0.10] text-foreground dark:border-primary/40 dark:bg-primary/15",
            )}
            title="Lap and elapsed race time"
          >
            <span>{raceFinishedNow ? "Finished" : `Lap ${currentFrame.lap}`}</span>
            <span className="mx-1 text-muted-foreground">·</span>
            <span className="font-mono">{fmt(currentFrame.elapsed)}</span>
          </span>
        ) : null}
        <span
          className={cn(
            "inline-flex shrink-0 items-center rounded-md border px-2 py-0.5 font-black uppercase tracking-wider leading-none",
            trackStatusRibbonClass(currentFrame?.status ?? "Green"),
          )}
        >
          {trackStatusBannerLabel(currentFrame?.status)}
        </span>
        {recentRc.length > 0 && (() => {
          const rc = recentRc[recentRc.length - 1];
          const flagKey = (rc.flag ?? "").toUpperCase();
          const flagColor = FLAG_COLORS[flagKey] ?? "#3b82f6";
          const isRedRc = flagKey === "RED" || flagKey.includes("RED FLAG");
          return (
            <div
              className={cn(
                "inline-flex max-w-[min(100%,24rem)] min-h-0 items-center gap-1 rounded-md border border-border/70 bg-background/90 px-2 py-0.5 text-[9px] leading-none shadow-sm dark:border-border/60 dark:bg-card/70",
                isRedRc &&
                  "border-red-500/50 bg-red-950/20 ring-1 ring-red-500/60 dark:bg-red-950/35 dark:ring-red-500/50",
              )}
              style={{ boxShadow: `inset 0 0 0 1px ${flagColor}33` }}
              title={rc.msg}
            >
              <span
                className="h-1.5 w-1.5 shrink-0 rounded-full"
                style={{ backgroundColor: flagColor }}
              />
              <span
                className={cn(
                  "min-w-0 max-w-[14rem] truncate font-semibold text-foreground sm:max-w-[18rem]",
                  isRedRc && "font-black text-red-100 dark:text-red-50",
                )}
              >
                {rc.msg}
              </span>
              <span className="shrink-0 font-mono text-muted-foreground">{fmt(rc.t)}</span>
              {rc.cat && (
                <span
                  className="shrink-0 rounded-full px-1 py-px text-[8px] font-semibold uppercase tracking-wider"
                  style={{ backgroundColor: `${flagColor}22`, color: flagColor }}
                >
                  {rc.cat}
                </span>
              )}
            </div>
          );
        })()}
        <div className="ml-auto flex flex-wrap items-center gap-1">
          <button
            onClick={() => setShowDrsOnTrack((v) => !v)}
            className={`rounded border px-2 py-0.5 text-[9px] font-semibold leading-none transition ${
              showDrsOnTrack
                ? "text-green-600 border-green-500/45 bg-green-500/10"
                : "text-muted-foreground border-border bg-card hover:text-foreground"
            }`}
            title={
              hasDrsZones
                ? "Toggle DRS zones overlay on the track"
                : hasEstimatedDrsZones
                  ? "Official DRS data unavailable: showing estimated DRS zones"
                  : "DRS zones unavailable for this circuit data"
            }
          >
            DRS track {showDrsOnTrack ? "ON" : "OFF"} · {drsOpenDrivers}
          </button>
          <button
            onClick={() => setShowLappedMarkers((v) => !v)}
            className={`rounded border px-2 py-0.5 text-[9px] font-semibold leading-none transition ${
              showLappedMarkers
                ? "text-blue-600 border-blue-500/45 bg-blue-500/10"
                : "text-muted-foreground border-border bg-card hover:text-foreground"
            }`}
            title="Toggle blue markers for lapped cars"
          >
            Lapped {showLappedMarkers ? "ON" : "OFF"} · {lappedCount}
          </button>
          <button
              onClick={() => {
              setLeaderTrainOn((prev) => {
                const next = !prev;
                setFocused(next ? leaderTrainCodes : []);
                return next;
              });
            }}
            className={`rounded border px-2 py-0.5 text-[9px] font-semibold leading-none transition ${
              leaderTrainOn
                ? "text-primary border-primary/50 bg-primary/10"
                : "border-border bg-card text-muted-foreground hover:text-foreground"
            }`}
          >
            Focus leader train {leaderTrainOn ? "ON" : "OFF"}
          </button>
        </div>
      </div>

      {/* ── Main area: Track + Standings ── */}
      <div className="flex min-h-0 overflow-hidden flex-1">
        {/* Track + chat area */}
        <div className="flex-1 min-w-0 flex flex-col">
          {/* Track canvas + overlays — min height scales with viewport so the map stays usable vs the fixed lap panel below */}
          <div
            className="relative flex-1 min-h-[max(20rem,min(56vh,46rem))] overflow-hidden"
            style={{ background: isDark ? "#151c28" : "#f0f2f7" }}
          >
            <canvas
              ref={canvasRef}
              className="absolute inset-0 w-full h-full cursor-crosshair"
              onClick={handleCanvasClick}
            />
            <div className="absolute bottom-2 right-2 z-10 flex w-[250px] max-w-[45%] flex-col gap-1 rounded-lg bg-background/90 px-1 py-1 shadow-sm ring-1 ring-black/5 backdrop-blur-sm dark:bg-card/75 dark:ring-white/10">
              <div className="flex flex-wrap items-center justify-center gap-1">
                <span className="text-[7px] font-semibold uppercase tracking-wider text-muted-foreground">Replay</span>
                <button
                  onClick={handleTogglePlay}
                  className="flex h-5 w-5 items-center justify-center rounded bg-primary text-[9px] font-bold text-primary-foreground transition hover:bg-primary/90"
                  title={playing ? "Pause replay" : "Play replay"}
                >
                  {playing ? "▮▮" : "▶"}
                </button>
                <button
                  onClick={handleReset}
                  disabled={isResetting}
                  className="flex h-5 w-5 items-center justify-center rounded border border-border bg-background text-[9px] font-mono transition hover:bg-muted disabled:opacity-70"
                  title="Reset replay"
                >
                  {isResetting ? <span className="h-2.5 w-2.5 animate-spin rounded-full border border-foreground/70 border-t-transparent" /> : "↺"}
                </button>
                <div className="flex overflow-hidden rounded border border-border">
                  {SPEEDS.map((s, i) => (
                    <button
                      key={s.label}
                      onClick={() => setSpeedIdx(i)}
                      className={`px-1 py-0 text-[8px] font-mono transition-colors ${
                        speedIdx === i ? "bg-primary font-bold text-primary-foreground" : "bg-background text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="border-t border-border/45 pt-1">
                <input
                  type="range"
                  min={0}
                  max={Math.max(1, data.total_frames - 1)}
                  step={1}
                  value={Math.round(uiPlayhead)}
                  onChange={(e) => seekPlayhead(Number(e.target.value))}
                  className="h-0.5 w-full cursor-pointer accent-primary"
                  aria-label="Replay progress"
                />
                <div className="mt-0.5 flex h-2.5 items-center justify-between text-[7px] leading-none text-muted-foreground">
                  <span>START</span>
                  <span>{currentFrame ? `${raceFinishedNow ? "Race Finished" : `Lap ${currentFrame.lap}`} · ${fmt(currentFrame.elapsed)}` : "—"}</span>
                  <span>FINISH</span>
                </div>
              </div>
            </div>

          </div>

          {/* Replay lap intelligence panel — slightly shorter on small heights so the track keeps more space */}
          <div className="h-[200px] shrink-0 border-t border-border/55 bg-muted/12 p-2 sm:h-[220px] md:h-[240px] lg:h-[260px] xl:h-[280px] dark:bg-muted/[0.08]">
            <div className="flex h-full min-h-0 flex-col rounded-lg border border-border/65 bg-card/55 p-2 shadow-sm ring-1 ring-inset ring-black/[0.06] dark:border-border/50 dark:bg-card/40 dark:ring-white/[0.09]">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono">
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="shrink-0 text-[11px] font-bold uppercase tracking-[0.12em] text-foreground drop-shadow-[0_1px_0_hsl(var(--background))] dark:drop-shadow-[0_1px_0_hsl(var(--card))]">
                    Lap Intelligence
                  </span>
                  <AIBadge title="AI-generated briefing for the lap at your replay position (lap snapshots: timing, flags, race control)" />
                  <span className="min-w-0 text-[8px] font-normal font-sans normal-case leading-snug tracking-normal text-muted-foreground">
                    Lap-by-lap written recap: who moved, pit and tyre story, flags.
                  </span>
                </div>
                {aiEnabled === true ? (
                  <div
                    className="flex shrink-0 overflow-hidden rounded-md border border-border bg-background/90 shadow-sm ring-1 ring-inset ring-black/[0.04] dark:bg-card/60 dark:ring-white/[0.06]"
                    title={
                      summaryLap != null
                        ? lapReportReady
                          ? `AI report is for lap ${summaryLap}. Regenerate to refresh.`
                          : `Generate an AI report for lap ${summaryLap} (matches replay lap counter).`
                        : "Lap summaries are unavailable for this session."
                    }
                  >
                    <span className="flex items-center border-r border-border bg-primary/10 px-2 py-1.5 text-[10px] font-bold tabular-nums text-primary">
                      {summaryLap != null ? `LAP ${summaryLap}` : "—"}
                    </span>
                    <Button
                      type="button"
                      variant={emphasizeLapGenerate ? "default" : "secondary"}
                      size="sm"
                      className="h-8 gap-1 rounded-none border-0 px-2.5 text-[10px] font-semibold shadow-none"
                      disabled={summaryLap == null || lapSummaryLoading}
                      onClick={() =>
                        summaryLap != null &&
                        fetchLapSummary(summaryLap, lapReportReady)
                      }
                    >
                      {lapSummaryLoading ? (
                        <>
                          <span className="h-3 w-3 animate-spin rounded-full border-2 border-primary border-t-transparent" />
                          Generating…
                        </>
                      ) : (
                        <>
                          <Sparkles className="h-3 w-3 opacity-90" aria-hidden />
                          {lapReportReady ? "Regenerate" : "Generate report with AI"}
                        </>
                      )}
                    </Button>
                  </div>
                ) : (
                  <span className="shrink-0 rounded border border-primary/40 px-2 py-1 text-[10px] font-bold tabular-nums text-primary">
                    {summaryLap != null ? `LAP ${summaryLap}` : "WAITING"}
                  </span>
                )}
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto rounded-lg border border-border/55 bg-background/75 p-3 text-sm shadow-[inset_0_1px_0_0_hsl(0_0%_0%/0.04)] dark:border-border/45 dark:bg-card/45 dark:shadow-[inset_0_1px_0_0_hsl(0_0%_100%/0.06)]">
                {aiEnabled === false && (
                  <div className="h-full min-h-[200px] py-1">
                    <AiFeatureDisabledPanel variant="compact" featureLabel="Lap Intelligence" />
                  </div>
                )}
                {aiEnabled === null && (
                  <div className="flex h-full min-h-[160px] flex-col items-center justify-center gap-2 text-xs text-muted-foreground">
                    <span className="h-4 w-4 animate-spin rounded-full border-2 border-primary border-t-transparent" />
                    Checking AI configuration…
                  </div>
                )}
                {aiEnabled === true && lapSummaryLoading && (
                  <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
                    Generating lap intelligence…
                  </div>
                )}
                {aiEnabled === true && !lapSummaryLoading && summaryLap != null && lapSummaryError && (
                  <div className="py-1">
                    <LlmFailureCallout title="Lap intelligence unavailable">
                      <p className="whitespace-pre-wrap">{lapSummaryError}</p>
                    </LlmFailureCallout>
                  </div>
                )}
                {aiEnabled === true &&
                  !lapSummaryLoading &&
                  summaryLap != null &&
                  !lapSummaryError &&
                  !lapSummary && (
                    <div className="flex h-full min-h-[120px] items-center justify-center px-2">
                      <p className="rounded-md border border-dashed border-border/70 bg-muted/15 px-3 py-2 text-center text-[11px] leading-snug text-muted-foreground">
                        No report yet for lap {summaryLap}. Use{" "}
                        <span className="font-semibold text-foreground">Generate report with AI</span> above.
                      </p>
                    </div>
                  )}
                {aiEnabled === true && !lapSummaryLoading && summaryLap != null && !lapSummaryError && lapSummary && (
                  <div className="space-y-3">
                    <div className="rounded-lg border border-border/70 border-l-[3px] border-l-primary bg-card/95 px-3 py-2.5 shadow-sm ring-1 ring-inset ring-primary/12 dark:border-border/55 dark:bg-card/85 dark:ring-primary/20">
                      <p className="text-sm font-semibold leading-snug text-foreground">{lapSummary.headline}</p>
                    </div>

                    <div>
                      <p className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Key Events</p>
                      <ul className="space-y-1.5">
                        {lapSummary.key_events.map((event, idx) => (
                          <li
                            key={`${event}-${idx}`}
                            className="flex gap-2 text-xs text-foreground leading-snug"
                          >
                            <span className="text-muted-foreground shrink-0 select-none" aria-hidden>
                              •
                            </span>
                            <span>{humanizeLapEventText(event)}</span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    <div>
                      <p className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Strategic Context</p>
                      <p className="text-xs text-foreground">{lapSummary.strategic_context}</p>
                    </div>
                    {lapSummary.deep_dive && (
                      <div className="rounded border border-amber-500/35 bg-amber-500/10 p-2">
                        <p className="text-[10px] uppercase tracking-wider text-amber-600 mb-1">High-Impact Lap Detail</p>
                        <p className="text-xs text-foreground">{lapSummary.deep_dive}</p>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Standings panel */}
        <div className="flex w-80 shrink-0 flex-col min-h-0 overflow-hidden border-l border-border/40 bg-muted/5">
          {/* Header */}
          <div className="shrink-0 border-b border-border/35 bg-muted/15 px-3 py-2">
            <h3
              className="text-xs font-bold uppercase tracking-wider text-foreground"
              title="Tap a row to highlight that driver on the track. Use INT/GAP to switch timing column."
            >
              Live Standings
            </h3>
          </div>

          {/* Column headers — same grid as rows for alignment */}
          <div className="grid shrink-0 grid-cols-[20px_22px_4px_40px_36px_20px_28px_minmax(0,1fr)] items-center gap-x-0.5 border-b border-border/30 px-2.5 py-1 text-[8px] font-bold uppercase tracking-wider text-muted-foreground">
            <span className="text-center">P</span>
            <span />
            <span />
            <span>DRV</span>
            <span className="text-center" title="In pit lane">
              IN
            </span>
            <span className="text-center">T</span>
            <span className="text-center">#</span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setGapMode((m) => (m === "interval" ? "gap" : "interval"));
              }}
              className="min-w-0 pr-1 text-right font-bold uppercase tracking-wider hover:text-foreground"
              title={gapMode === "interval" ? "Showing gap to car ahead — click for gap to leader" : "Showing gap to leader — click for interval"}
            >
              {gapMode === "interval" ? "INT" : "GAP"}
            </button>
          </div>

          {/* Driver rows — full remaining sidebar height */}
          <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
            {activeStandings.map((s, i) => {
              const color = data.drivers[s.d]?.color ?? "#888";
              const isFoc = focused.includes(s.d);
              const gapVal = gapMode === "interval" ? s.interval : s.gap;
              const isTop3 = i < 3;

              return (
                <div
                  key={s.d}
                  onClick={() => toggleFocus(s.d)}
                  className={`grid grid-cols-[20px_22px_4px_40px_36px_20px_28px_minmax(0,1fr)] items-center gap-x-0.5 px-2.5 py-[5px] cursor-pointer transition-colors border-b border-border/10 ${
                    isFoc
                      ? "bg-primary/8 border-l-[3px] border-l-primary"
                      : "hover:bg-muted/30"
                  }`}
                >
                  <span className={`text-center font-bold text-[11px] ${isTop3 ? "text-foreground" : "text-muted-foreground"}`}>
                    {s.p}
                  </span>
                  <span className="flex justify-center">
                    <DriverAvatar src={data.drivers[s.d]?.headshot} code={s.d} size={18} border={color} />
                  </span>
                  <div className="h-[18px] w-[4px] justify-self-center rounded-full" style={{ backgroundColor: color }} />
                  <span className="font-bold text-[11px] truncate" style={{ color }}>{s.d}</span>
                  <span className="text-center text-[7px] font-black leading-none">
                    {s.inPit ? (
                      <span className="rounded bg-yellow-500/20 px-0.5 py-px text-yellow-600 animate-pulse">PIT</span>
                    ) : (
                      <span className="text-transparent">·</span>
                    )}
                  </span>
                  <span className="text-center text-[9px] font-bold" style={{ color: tyreTextColor(s.compound) }}>
                    {s.compound ? s.compound.charAt(0) : "?"}
                  </span>
                  <span className="text-center text-[9px] font-mono text-muted-foreground tabular-nums">
                    {pitStopCountByDriver.get(s.d) ?? 0}
                  </span>
                  <span
                    className={`min-w-0 text-right text-[9px] font-mono tabular-nums ${
                      raceFinished ? "text-emerald-600 font-bold" : "text-muted-foreground"
                    }`}
                  >
                    <span className="inline-flex max-w-full items-center justify-end gap-0.5">
                      <span className="truncate">
                        {raceFinished ? "FIN" : (i === 0 ? `L${s.l}` : gapVal || `L${s.l}`)}
                      </span>
                    </span>
                  </span>
                </div>
              );
            })}

            {/* Retired block */}
            {retiredStandings.length > 0 && (
              <div className="px-2.5 py-1.5 border-t border-border/30">
                <p className="text-[9px] text-muted-foreground font-bold uppercase mb-1">Retired / DNF</p>
                <div className="flex flex-wrap gap-1">
                  {retiredStandings.map((s) => {
                    const color = data.drivers[s.d]?.color ?? "#888";
                    return (
                      <span key={s.d} className="text-[9px] font-bold px-1.5 py-0.5 rounded" style={{ backgroundColor: color + "18", color }}>
                        {s.d} DNF
                      </span>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

        </div>
      </div>

      {/* ── Bottom: Focused drivers telemetry ── */}
      <AnimatePresence>
        {focusedDrivers.length > 0 && currentFrame && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="shrink-0 border-t border-border/40 bg-muted/10 backdrop-blur-sm"
          >
            <div className="flex flex-nowrap gap-2 p-2 overflow-x-auto overflow-y-hidden">
              {focusedDrivers.map((d) => {
                const s = currentFrame.standings.find((st) => st.d === d.driver);
                const sectorData = (s && data.sectors[d.driver])
                  ? (data.sectors[d.driver][s.l] ?? data.sectors[d.driver][s.l - 1] ?? null)
                  : null;
                return (
                  <div key={d.driver} className="w-[320px] min-w-[280px] max-w-[360px] shrink-0">
                    <TelemetryCard
                      d={d}
                      color={d.color}
                      team={data.drivers[d.driver]?.team ?? ""}
                      compound={s?.compound ?? ""}
                      tyreLife={s?.tyreLife ?? 0}
                      sector={sectorData}
                      inPit={s?.inPit ?? false}
                      headshot={data.drivers[d.driver]?.headshot}
                      onClose={() => toggleFocus(d.driver)}
                    />
                  </div>
                );
              })}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
