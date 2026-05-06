"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { RotateCcw } from "lucide-react";
import ChatInterface from "@/components/ChatInterface";
import { AIBadge } from "@/components/dashboard/AIBadge";
import { DashboardPanelError } from "@/components/dashboard/DashboardPanelError";
import {
  fetchReplayData,
  type ReplayData,
  type ReplayFrame,
  type ReplayDriver,
  type ReplayStanding,
  type WeatherEntry,
  type SectorData,
  type RcMessage,
} from "@/lib/dashboard-api";
import { tyreColor } from "@/lib/tyre-colors";
import {
  applyTrackStatusCanvasEffect,
  trackStatusBannerLabel,
  trackStatusIsDisrupted,
  trackStatusRibbonClass,
} from "@/lib/track-status-ui";
import { cn } from "@/lib/utils";

const SPEEDS = [
  { label: "1×", rate: 0.5 },
  { label: "2×", rate: 1 },
  { label: "4×", rate: 2 },
  { label: "10×", rate: 5 },
];

const ENGINEER_CHAT_COMING_SOON = true;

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

function fmt(secs: number): string {
  return `${String(Math.floor(secs / 60)).padStart(2, "0")}:${String(Math.floor(secs % 60)).padStart(2, "0")}`;
}

function fmtSector(s: number | null): string {
  if (s == null) return "——.———";
  return s < 60 ? s.toFixed(3) : `${Math.floor(s / 60)}:${(s % 60).toFixed(3).padStart(6, "0")}`;
}

function parseGapSeconds(gap?: string | null): number | null {
  if (!gap) return null;
  const m = gap.match(/(\d+(?:\.\d+)?)/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

function isStandingLapped(standing: ReplayStanding | undefined, leaderLap: number): boolean {
  if (!standing) return false;
  const timingText = `${standing.interval ?? ""} ${standing.gap ?? ""}`.toUpperCase();
  if (/\bLAP\b|\bLAPPED\b|\+\s*\d+\s*L\b|\b\d+\s*L\b/.test(timingText)) return true;
  // Conservative fallback in case timing strings are missing.
  return leaderLap - standing.l >= 2;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function getWeatherAt(weather: WeatherEntry[], elapsed: number): WeatherEntry | null {
  if (!weather.length) return null;
  let best = weather[0];
  for (const w of weather) {
    if (w.t <= elapsed) best = w;
    else break;
  }
  return best;
}

function getRecentRc(messages: RcMessage[], elapsed: number, count = 6): RcMessage[] {
  return messages.filter((m) => m.t <= elapsed).slice(-count);
}

function hasValidImage(src?: string | null): boolean {
  if (!src) return false;
  const value = src.trim().toLowerCase();
  return value !== "none" && value !== "null" && value !== "nan";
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

const FLAG_COLORS: Record<string, string> = {
  GREEN: "#22c55e", YELLOW: "#eab308", RED: "#ef4444",
  "DOUBLE YELLOW": "#f59e0b", BLUE: "#3b82f6", CLEAR: "#666",
  CHEQUERED: "#888",
};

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

/* ── Monospace data cell ── */
function DataCell({ label, value, unit, color, large }: {
  label: string; value: string | number; unit?: string; color?: string; large?: boolean;
}) {
  return (
    <div className="bg-slate-800/70 border border-slate-600/60 rounded px-2 py-1.5">
      <p className="text-[9px] font-mono uppercase tracking-widest text-slate-300">{label}</p>
      <p className={`font-mono font-bold leading-none mt-0.5 ${large ? "text-2xl" : "text-lg"}`} style={{ color: color ?? "#f1f5f9" }}>
        {value}
        {unit && <span className="text-[10px] text-slate-300 ml-0.5">{unit}</span>}
      </p>
    </div>
  );
}

/* ── Bar gauge (horizontal) ── */
function BarGauge({ label, value, max, color, suffix }: {
  label: string; value: number; max: number; color: string; suffix?: string;
}) {
  const pct = Math.min(100, Math.max(0, (value / max) * 100));
  return (
    <div className="bg-slate-800/70 border border-slate-600/60 rounded px-2 py-1.5">
      <div className="flex items-center justify-between mb-1">
        <span className="text-[9px] font-mono uppercase tracking-widest text-slate-300">{label}</span>
        <span className="text-xs font-mono font-bold" style={{ color }}>{Math.round(value)}{suffix}</span>
      </div>
      <div className="h-2 rounded-full bg-slate-600/70 overflow-hidden">
        <div className="h-full rounded-full transition-all duration-100" style={{ width: `${pct}%`, backgroundColor: color }} />
      </div>
    </div>
  );
}

/* ── Sector time cell ── */
function SectorCell({ label, value, isBest, isPb }: {
  label: string; value: number | null; isBest: boolean; isPb: boolean;
}) {
  const color = isBest ? "#a855f7" : isPb ? "#22c55e" : "#e2e8f0";
  return (
    <div className="bg-slate-800/70 border border-slate-600/60 rounded px-2 py-1.5 text-center flex-1">
      <p className="text-[8px] font-mono uppercase tracking-widest text-slate-300">{label}</p>
      <p className="text-sm font-mono font-bold mt-0.5" style={{ color }}>{fmtSector(value)}</p>
    </div>
  );
}

/* ════════════════════════════════════════════════════════════════════
   ENGINEER TAB — Race engineer's cockpit view for a single driver
   ════════════════════════════════════════════════════════════════════ */
export default function EngineerTab({
  raceKey,
  isActive,
}: {
  raceKey: string;
  isActive: boolean;
}) {
  const isDark = useIsDark();
  const [data, setData] = useState<ReplayData | null>(null);
  const [loading, setLoading] = useState(true);
  const [retryCount, setRetryCount] = useState(0);
  const [playhead, setPlayhead] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speedIdx, setSpeedIdx] = useState(0);
  const [selectedDriver, setSelectedDriver] = useState<string>("");
  const [engineerHeaderHeadshotBroken, setEngineerHeaderHeadshotBroken] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const canvasContainerRef = useRef<HTMLDivElement>(null);
  const animRef = useRef<number | null>(null);
  const lastTsRef = useRef<number | null>(null);
  const [canvasSize, setCanvasSize] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setPlaying(false);
    setPlayhead(0);
    fetchReplayData(raceKey, 0.1)
      .then((d) => {
        if (cancelled) return;
        setData(d);
        const codes = Object.keys(d.drivers);
        if (codes.length > 0) setSelectedDriver(codes[0]);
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

  const frameIndex = data ? Math.floor(Math.max(0, Math.min(playhead, data.total_frames - 1))) : 0;
  const baseFrame: ReplayFrame | null = data?.frames[String(frameIndex)] ?? null;
  const renderFrame = data ? getRenderFrame(data, playhead) : null;
  const currentFrame = renderFrame ?? baseFrame;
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
  const liveActiveStandings = useMemo(() => {
    if (!currentFrame || !data) return [];
    const standingByDriver = new Map(currentFrame.standings.map((s) => [s.d, s]));
    const prevFrame = data.frames[String(Math.max(0, frameIndex - 1))];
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
      .filter((s): s is ReplayStanding & { _liveProgress: number } => s != null)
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
  }, [avgLapSec, currentFrame, data, frameIndex, trackCum.cum, trackCum.total]);
  const retiredStandings = useMemo(
    () => currentFrame?.standings.filter((s) => s.retired) ?? [],
    [currentFrame],
  );
  const standingsForUi = useMemo(
    () => [...liveActiveStandings, ...retiredStandings],
    [liveActiveStandings, retiredStandings],
  );

  const driverData: ReplayDriver | null = currentFrame?.drivers.find((d) => d.driver === selectedDriver) ?? null;
  const standing: ReplayStanding | null = liveActiveStandings.find((s) => s.d === selectedDriver) ?? null;
  const driverInfo = data?.drivers[selectedDriver];
  useEffect(() => {
    setEngineerHeaderHeadshotBroken(false);
  }, [selectedDriver, driverInfo?.headshot]);
  const sectorData: SectorData | null = (standing && data?.sectors[selectedDriver])
    ? (data.sectors[selectedDriver][standing.l] ?? data.sectors[selectedDriver][standing.l - 1] ?? null)
    : null;
  const liveSectorSnapshot = useMemo(() => {
    if (!data || !currentFrame) {
      return {
        lap: 1,
        isLapComplete: false,
        lapElapsed: 0,
        latestCompletedLap: 0,
        s1: null as number | null,
        s2: null as number | null,
        s3: null as number | null,
      };
    }

    const fallbackLap = Math.max(1, standing?.l ?? currentFrame.lap ?? 1);
    const sessionTime = data.race_start + currentFrame.elapsed;
    const windows = data.lap_windows?.[selectedDriver] ?? [];

    // Use absolute replay session time to identify the true active lap window.
    let activeWindow = windows.find((w) => {
      const start = w[0];
      const end = w[1];
      return start <= sessionTime && (end == null || sessionTime <= end + 0.05);
    });
    if (!activeWindow && windows.length > 0) {
      const previous = windows
        .filter((w) => w[0] <= sessionTime)
        .sort((a, b) => b[0] - a[0])[0];
      activeWindow = previous ?? windows[0];
    }

    const activeLap = activeWindow?.[2] ?? fallbackLap;
    const lapStart = activeWindow?.[0] ?? sessionTime;
    const lapEnd = activeWindow?.[1] ?? null;
    const lapDuration = lapEnd != null && lapEnd > lapStart ? lapEnd - lapStart : null;
    const rawElapsed = Math.max(0, sessionTime - lapStart);
    const lapElapsed = lapDuration != null ? Math.min(rawElapsed, lapDuration) : rawElapsed;
    const isLapComplete = lapEnd != null && sessionTime >= lapEnd - 0.05;

    const finalLap = data.sectors[selectedDriver]?.[activeLap] ?? null;
    const s1Final = finalLap?.s1 ?? null;
    const s2Final = finalLap?.s2 ?? null;
    const s3Final = finalLap?.s3 ?? null;
    const s2Threshold = s1Final != null && s2Final != null ? s1Final + s2Final : null;
    const s3Threshold = s2Threshold != null && s3Final != null ? s2Threshold + s3Final : null;

    const s1 = s1Final != null && lapElapsed >= s1Final ? s1Final : null;
    const s2 = s2Final != null && s2Threshold != null && lapElapsed >= s2Threshold ? s2Final : null;
    const s3 = s3Final != null && s3Threshold != null && lapElapsed >= s3Threshold ? s3Final : null;

    return {
      lap: activeLap,
      isLapComplete,
      lapElapsed,
      latestCompletedLap: Math.max(0, isLapComplete ? activeLap : activeLap - 1),
      s1,
      s2,
      s3,
    };
  }, [currentFrame, data, selectedDriver, standing]);
  const weather = currentFrame ? getWeatherAt(data?.weather ?? [], currentFrame.elapsed) : null;
  const rcMessages = currentFrame ? getRecentRc(data?.rc_messages ?? [], currentFrame.elapsed) : [];

  // Rival: car directly ahead
  const rival: ReplayStanding | null = (() => {
    if (!standing) return null;
    const ahead = liveActiveStandings.filter((s) => s.p < standing.p);
    return ahead.length > 0 ? ahead[ahead.length - 1] : null;
  })();

  // Car behind (used by battle intel and chat snapshot; must exist before loading early-return)
  const carBehind: ReplayStanding | null = (() => {
    if (!standing) return null;
    const behind = liveActiveStandings.filter((s) => s.p > standing.p);
    return behind.length > 0 ? behind[0] : null;
  })();

  // Lap sector history for the selected driver (last 5 laps)
  const lapHistory: { lap: number; s: SectorData }[] = (() => {
    if (!standing || !data?.sectors[selectedDriver]) return [];
    const drvSectors = data.sectors[selectedDriver];
    const latestCompletedLap = liveSectorSnapshot.latestCompletedLap;
    if (latestCompletedLap < 1) return [];
    const entries: { lap: number; s: SectorData }[] = [];
    for (let l = Math.max(1, latestCompletedLap - 4); l <= latestCompletedLap; l++) {
      const s = drvSectors[l];
      if (s) entries.push({ lap: l, s });
    }
    return entries;
  })();

  const liveReplaySnapshotForChat = useMemo(() => {
    if (!data || !currentFrame || !selectedDriver) return null;
    const elapsed = currentFrame.elapsed;
    const rc = (data.rc_messages ?? [])
      .filter((m) => m.t <= elapsed)
      .slice(-20)
      .map((m) => {
        const msg = m.msg ?? "";
        return {
          t: m.t,
          lap: m.lap,
          flag: m.flag ?? "",
          cat: m.cat ?? "",
          msg: msg.length > 240 ? `${msg.slice(0, 240)}…` : msg,
        };
      });
    return {
      source: "replay_playhead",
      focused_driver: selectedDriver,
      session_elapsed_seconds: elapsed,
      frame_lap: currentFrame.lap,
      timing_lap: liveSectorSnapshot.lap,
      lap_complete: liveSectorSnapshot.isLapComplete,
      lap_elapsed_seconds: liveSectorSnapshot.lapElapsed,
      sector_times_seconds: {
        s1: liveSectorSnapshot.s1,
        s2: liveSectorSnapshot.s2,
        s3: liveSectorSnapshot.s3,
      },
      position: standing?.p ?? null,
      gap_to_leader: standing?.gap ?? null,
      interval_to_car_ahead: standing?.interval ?? null,
      driver_ahead_code: rival?.d ?? null,
      interval_car_behind_to_us: carBehind?.interval ?? null,
      driver_behind_code: carBehind?.d ?? null,
      compound: standing?.compound ?? null,
      tyre_age_laps: standing?.tyreLife ?? null,
      track_status: currentFrame.status ?? null,
      in_pit: Boolean(standing?.inPit),
      recent_race_control: rc,
    };
  }, [
    data,
    currentFrame,
    selectedDriver,
    liveSectorSnapshot,
    standing,
    rival,
    carBehind,
  ]);

  /* ── Mini circuit drawing ── */
  const drawMiniCircuit = useCallback(
    (
      ctx: CanvasRenderingContext2D,
      rd: ReplayData,
      drivers: ReplayDriver[],
      standings: ReplayStanding[],
      selected: string,
      dark: boolean,
      trackStatus: string,
    ) => {
      const w = Math.max(1, ctx.canvas.clientWidth);
      const h = Math.max(1, ctx.canvas.clientHeight);
      const tx = rd.track_outline.x, ty = rd.track_outline.y;

      // Compute centering from the track outline itself so asymmetric circuits stay centred.
      let txMin = Infinity, txMax = -Infinity, tyMin = Infinity, tyMax = -Infinity;
      for (let i = 0; i < Math.min(tx.length, ty.length); i++) {
        if (tx[i] < txMin) txMin = tx[i];
        if (tx[i] > txMax) txMax = tx[i];
        if (ty[i] < tyMin) tyMin = ty[i];
        if (ty[i] > tyMax) tyMax = ty[i];
      }
      if (!Number.isFinite(txMin)) { txMin = 0; txMax = 1; tyMin = 0; tyMax = 1; }
      const trackW = Math.max(1e-6, txMax - txMin);
      const trackH = Math.max(1e-6, tyMax - tyMin);
      const minDim = Math.min(w, h);
      const margin = Math.max(16, minDim * 0.055);
      const usableW = Math.max(1, w - margin * 2);
      const usableH = Math.max(1, h - margin * 2);
      const scale = Math.min(usableW / trackW, usableH / trackH);
      const cx = w / 2, cy = h / 2;
      const xM = (txMin + txMax) / 2, yM = (tyMin + tyMax) / 2;
      const toS = (x: number, y: number): [number, number] => [cx + (x - xM) * scale, cy - (y - yM) * scale];
      const lw = Math.max(6, minDim * 0.04);

      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = dark ? "#151c28" : "#f0f2f7";
      ctx.fillRect(0, 0, w, h);
      applyTrackStatusCanvasEffect(ctx, w, h, trackStatus, "tint", "mini-map");
      if (tx.length < 3) return;

      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, w, h);
      ctx.clip();
      const retiredSet = new Set(standings.filter((s) => s.retired).map((s) => s.d));
      const activeStandings = standings.filter((s) => !s.retired);
      const leaderLap =
        activeStandings.find((s) => s.p === 1)?.l ??
        (activeStandings.length ? Math.max(...activeStandings.map((s) => s.l)) : 0);
      const standingMap = new Map(standings.map((s) => [s.d, s]));

      const trackPath = () => {
        ctx.beginPath();
        const [s0x, s0y] = toS(tx[0], ty[0]);
        ctx.moveTo(s0x, s0y);
        for (let i = 1; i < tx.length; i++) {
          const [px, py] = toS(tx[i], ty[i]);
          ctx.lineTo(px, py);
        }
      };

      trackPath();
      ctx.strokeStyle = dark ? "#1e2140" : "#a8b0c4";
      ctx.lineWidth = lw;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.stroke();

      trackPath();
      ctx.strokeStyle = dark ? "#10132a" : "#d0d5e3";
      ctx.lineWidth = lw * 0.7;
      ctx.stroke();

      // Source of truth for finish line in replay views: S3 marker.
      let sfX = tx[0];
      let sfY = ty[0];
      let sfSegIdx = 0;
      const s3Marker = (rd.sector_markers ?? []).find(
        (marker) =>
          String(marker.label ?? "").toUpperCase() === "S3"
          && Number.isFinite(marker.x)
          && Number.isFinite(marker.y),
      );
      if (s3Marker) {
        const projected = nearestTrackPointOnPolyline(s3Marker.x, s3Marker.y, tx, ty);
        sfX = projected.x;
        sfY = projected.y;
        sfSegIdx = projected.segIdx;
      }
      if (tx.length > 1) {
        const segIdx = Math.max(0, Math.min(sfSegIdx, tx.length - 2));
        const [sx0, sy0] = toS(sfX, sfY);
        const [sx1, sy1] = toS(tx[segIdx + 1], ty[segIdx + 1]);
        const vx = sx1 - sx0;
        const vy = sy1 - sy0;
        const mag = Math.hypot(vx, vy) || 1;
        const nx = -vy / mag;
        const ny = vx / mag;
        const half = Math.max(8, lw * 0.95);
        const ax = sx0 + nx * half;
        const ay = sy0 + ny * half;
        const bx = sx0 - nx * half;
        const by = sy0 - ny * half;

        ctx.strokeStyle = dark ? "#fff" : "#111";
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.stroke();

        const blocks = 6;
        for (let i = 0; i < blocks; i++) {
          const t0 = i / blocks;
          const t1 = (i + 1) / blocks;
          const x0 = ax + (bx - ax) * t0;
          const y0 = ay + (by - ay) * t0;
          const x1 = ax + (bx - ax) * t1;
          const y1 = ay + (by - ay) * t1;
          ctx.strokeStyle = i % 2 === 0 ? "#fff" : "#000";
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.moveTo(x0, y0);
          ctx.lineTo(x1, y1);
          ctx.stroke();
        }

        // Keep a visible checkered marker outside the circuit near finish.
        const mx = (ax + bx) * 0.5;
        const my = (ay + by) * 0.5;
        const flagX = mx + nx * (half + 24);
        const flagY = my + ny * (half + 24);
        const flagText = "🏁";
        ctx.font = `700 ${Math.max(10, minDim * 0.028)}px system-ui`;
        const chipW = Math.max(18, minDim * 0.052);
        const chipH = chipW;
        ctx.fillStyle = dark ? "rgba(17,24,39,0.86)" : "rgba(255,255,255,0.9)";
        ctx.strokeStyle = dark ? "rgba(248,250,252,0.25)" : "rgba(15,23,42,0.18)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(flagX - chipW / 2, flagY - chipH / 2, chipW, chipH, 5);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = dark ? "rgba(248,250,252,0.9)" : "rgba(15,23,42,0.84)";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(flagText, flagX, flagY + 0.4);
      }

      if (rd.corners?.x?.length && rd.corners?.numbers?.length) {
        const cornerLabelSize = Math.max(6, minDim * 0.016);
        ctx.font = `600 ${cornerLabelSize}px system-ui`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const labels: Array<{
          px: number;
          py: number;
          lx: number;
          ly: number;
          nx: number;
          ny: number;
          chipW: number;
          chipH: number;
          label: string;
        }> = [];
        for (let i = 0; i < rd.corners.x.length; i++) {
          const [px, py] = toS(rd.corners.x[i], rd.corners.y[i]);
          const label = `T${rd.corners.numbers[i]}`;
          const tw = ctx.measureText(label).width;
          const chipW = Math.max(14, tw + 6);
          const chipH = Math.max(10, cornerLabelSize + 2);
          const prevIdx = i === 0 ? rd.corners.x.length - 1 : i - 1;
          const nextIdx = i === rd.corners.x.length - 1 ? 0 : i + 1;
          const [pPrevX, pPrevY] = toS(rd.corners.x[prevIdx], rd.corners.y[prevIdx]);
          const [pNextX, pNextY] = toS(rd.corners.x[nextIdx], rd.corners.y[nextIdx]);
          const txv = pNextX - pPrevX;
          const tyv = pNextY - pPrevY;
          const tmag = Math.hypot(txv, tyv) || 1;
          let nx = -tyv / tmag;
          let ny = txv / tmag;
          const awayX = px - cx;
          const awayY = py - cy;
          if (awayX * nx + awayY * ny < 0) {
            nx = -nx;
            ny = -ny;
          }
          const outsideOffset = Math.max(16, lw * 1.6);
          const lx = px + nx * outsideOffset;
          const ly = py + ny * outsideOffset;
          labels.push({ px, py, lx, ly, nx, ny, chipW, chipH, label });
        }
        for (const l of labels) {
          ctx.beginPath();
          ctx.arc(l.px, l.py, 1.4, 0, Math.PI * 2);
          ctx.fillStyle = dark ? "rgba(248,250,252,0.55)" : "rgba(15,23,42,0.45)";
          ctx.fill();
          ctx.beginPath();
          ctx.moveTo(l.px, l.py);
          ctx.lineTo(l.lx - l.nx * 2, l.ly - l.ny * 2);
          ctx.strokeStyle = dark ? "rgba(248,250,252,0.28)" : "rgba(15,23,42,0.2)";
          ctx.lineWidth = 0.9;
          ctx.stroke();
          ctx.fillStyle = dark ? "rgba(17,24,39,0.55)" : "rgba(255,255,255,0.7)";
          ctx.strokeStyle = dark ? "rgba(248,250,252,0.2)" : "rgba(15,23,42,0.2)";
          ctx.beginPath();
          ctx.roundRect(l.lx - l.chipW / 2, l.ly - l.chipH / 2, l.chipW, l.chipH, 3);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = dark ? "rgba(248,250,252,0.86)" : "rgba(15,23,42,0.75)";
          ctx.fillText(l.label, l.lx, l.ly + 0.1);
        }
      }

      if (rd.sector_markers?.length) {
        const markerColors: Record<string, string> = {
          S1: "#22c55e",
          S2: "#f59e0b",
          S3: "#a855f7",
        };
        const markerHalfLen = Math.max(7, minDim * 0.016);
        const markerFont = Math.max(6, minDim * 0.015);
        for (const marker of rd.sector_markers) {
          if (!Number.isFinite(marker.x) || !Number.isFinite(marker.y)) continue;
          const nearest = nearestTrackPointOnPolyline(marker.x, marker.y, tx, ty);
          const segIdx = Math.max(0, Math.min(nearest.segIdx, tx.length - 2));
          const [mx, my] = toS(marker.x, marker.y);
          const color = markerColors[String(marker.label).toUpperCase()] ?? "#38bdf8";
          const label = String(marker.label).toUpperCase();
          ctx.font = `700 ${markerFont}px monospace`;
          const chipW = Math.max(18, ctx.measureText(label).width + 7);
          const chipH = markerFont + 5;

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

          // Thin split marker line across track, not a dot.
          ctx.strokeStyle = dark ? "rgba(248,250,252,0.92)" : "rgba(15,23,42,0.85)";
          ctx.lineWidth = 1.1;
          ctx.beginPath();
          ctx.moveTo(ax, ay);
          ctx.lineTo(bx, by);
          ctx.stroke();
          ctx.strokeStyle = color;
          ctx.lineWidth = 0.75;
          ctx.beginPath();
          ctx.moveTo(ax, ay);
          ctx.lineTo(bx, by);
          ctx.stroke();

          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillStyle = dark ? "rgba(15,23,42,0.78)" : "rgba(255,255,255,0.88)";
          ctx.beginPath();
          ctx.roundRect(mx - chipW / 2, my - markerHalfLen - chipH - 4, chipW, chipH, 3);
          ctx.fill();
          ctx.strokeStyle = dark ? "rgba(248,250,252,0.2)" : "rgba(15,23,42,0.2)";
          ctx.lineWidth = 0.8;
          ctx.stroke();
          ctx.fillStyle = color;
          ctx.fillText(label, mx, my - markerHalfLen - (chipH / 2) - 4 + 0.3);
        }
      }

      const dotR = Math.max(3.2, minDim * 0.0105);
      const selR = Math.max(5, minDim * 0.017);
      const glowR = selR * 3.5;
      const fontSize = Math.max(7, minDim * 0.022);

      // Other drivers as dim dots
      const worldTrackHalfWidth = 12 / Math.max(scale, 1e-6);
      const smallLabelSize = Math.max(6, minDim * 0.017);
      for (const d of drivers) {
        if (d.driver === selected || retiredSet.has(d.driver)) continue;
        const st = standingMap.get(d.driver);
        const isLapped = isStandingLapped(st, leaderLap);
        const [lx, ly] = lockPointToTrack(d.x, d.y, tx, ty, worldTrackHalfWidth);
        const [px, py] = toS(lx, ly);
        const outerGlow = ctx.createRadialGradient(px, py, 0, px, py, dotR * 3.1);
        outerGlow.addColorStop(0, d.color + "66");
        outerGlow.addColorStop(1, d.color + "00");
        ctx.beginPath();
        ctx.arc(px, py, dotR * 3.1, 0, Math.PI * 2);
        ctx.fillStyle = outerGlow;
        ctx.fill();

        ctx.beginPath();
        ctx.arc(px, py, dotR, 0, Math.PI * 2);
        ctx.fillStyle = d.color + (dark ? "d0" : "b8");
        ctx.fill();
        ctx.strokeStyle = dark ? "rgba(248,250,252,0.95)" : "rgba(15,23,42,0.88)";
        ctx.lineWidth = Math.max(1.25, dotR * 0.5);
        ctx.stroke();
        if (isLapped) {
          ctx.beginPath();
          ctx.arc(px, py, dotR + 3.6, 0, Math.PI * 2);
          ctx.strokeStyle = "rgba(59,130,246,0.95)";
          ctx.lineWidth = 1.8;
          ctx.stroke();
        }

        // Show all driver labels (compact) for quick map readability.
        ctx.font = `600 ${smallLabelSize}px monospace`;
        const tw = ctx.measureText(d.driver).width;
        const labelX = px - tw / 2 - 3;
        const labelY = py - dotR - smallLabelSize - 4;
        ctx.fillStyle = dark ? "rgba(0,0,0,0.62)" : "rgba(255,255,255,0.9)";
        ctx.beginPath();
        ctx.roundRect(labelX, labelY, tw + 6, smallLabelSize + 3, 3);
        ctx.fill();
        ctx.strokeStyle = dark ? "rgba(255,255,255,0.2)" : "rgba(15,23,42,0.2)";
        ctx.lineWidth = 0.7;
        ctx.stroke();
        ctx.fillStyle = dark ? "#e5e7eb" : "#111827";
        ctx.textAlign = "center";
        ctx.fillText(d.driver, px, labelY + smallLabelSize);
      }

      // Selected driver — bright pulsing dot
      const sel = retiredSet.has(selected) ? undefined : drivers.find((d) => d.driver === selected);
      if (sel) {
        const selStanding = standingMap.get(selected);
        const selectedLapped = isStandingLapped(selStanding, leaderLap);
        const [lx, ly] = lockPointToTrack(sel.x, sel.y, tx, ty, worldTrackHalfWidth);
        const [px, py] = toS(lx, ly);
        const glow = ctx.createRadialGradient(px, py, 0, px, py, glowR);
        glow.addColorStop(0, sel.color + "90");
        glow.addColorStop(1, sel.color + "00");
        ctx.beginPath();
        ctx.arc(px, py, glowR, 0, Math.PI * 2);
        ctx.fillStyle = glow;
        ctx.fill();

        ctx.beginPath();
        ctx.arc(px, py, selR, 0, Math.PI * 2);
        ctx.fillStyle = sel.color;
        ctx.fill();
        ctx.strokeStyle = "#fff";
        ctx.lineWidth = Math.max(1, selR * 0.3);
        ctx.stroke();
        if (selectedLapped) {
          ctx.beginPath();
          ctx.arc(px, py, selR + 4.2, 0, Math.PI * 2);
          ctx.strokeStyle = "rgba(59,130,246,0.95)";
          ctx.lineWidth = 2.1;
          ctx.stroke();
        }

        // Label
        ctx.font = `bold ${fontSize}px monospace`;
        const tw = ctx.measureText(sel.driver).width;
        ctx.fillStyle = dark ? "rgba(0,0,0,0.8)" : "rgba(255,255,255,0.9)";
        ctx.beginPath();
        ctx.roundRect(px - tw / 2 - 4, py - selR - fontSize - 4, tw + 8, fontSize + 4, 3);
        ctx.fill();
        ctx.fillStyle = dark ? sel.color : "#1a1a2e";
        ctx.textAlign = "center";
        ctx.fillText(sel.driver, px, py - selR - 5);
      }

      ctx.restore();
      applyTrackStatusCanvasEffect(ctx, w, h, trackStatus, "frame", "mini-map");
    },
    [],
  );

  /* ── Canvas resize ── */
  const resizeCanvas = useCallback(() => {
    const c = canvasRef.current;
    if (!c) return;
    const p = canvasContainerRef.current;
    if (!p) return;
    const r = p.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    const cssW = Math.max(1, Math.round(r.width));
    const cssH = Math.max(1, Math.round(r.height));
    const base = window.devicePixelRatio || 1;
    // Slightly oversample vs CSS pixels so the track outline stays crisp on HiDPI and fractional layouts.
    const scale = Math.min(3, Math.max(1, base * 1.35));
    c.width = Math.max(1, Math.round(cssW * scale));
    c.height = Math.max(1, Math.round(cssH * scale));
    c.style.width = `${cssW}px`;
    c.style.height = `${cssH}px`;
    setCanvasSize(cssW + cssH);
  }, []);

  useEffect(() => {
    resizeCanvas();
    const container = canvasContainerRef.current;
    if (!container) return;
    const observer = new ResizeObserver(() => resizeCanvas());
    observer.observe(container);
    window.addEventListener("resize", resizeCanvas);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", resizeCanvas);
    };
  }, [resizeCanvas, data]);

  useLayoutEffect(() => {
    if (!isActive) return;
    const id = requestAnimationFrame(() => {
      resizeCanvas();
      requestAnimationFrame(() => resizeCanvas());
    });
    return () => cancelAnimationFrame(id);
  }, [isActive, resizeCanvas]);

  /* ── Render current frame ── */
  useEffect(() => {
    if (!data || !currentFrame || !canvasRef.current) return;
    const c = canvasRef.current;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    const cw = Math.max(1, c.clientWidth);
    const ch = Math.max(1, c.clientHeight);
    const sx = c.width / cw;
    const sy = c.height / ch;
    ctx.save();
    ctx.setTransform(sx, 0, 0, sy, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    drawMiniCircuit(
      ctx,
      data,
      currentFrame.drivers,
      standingsForUi,
      selectedDriver,
      isDark,
      currentFrame.status ?? "Green",
    );
    ctx.restore();
  }, [playhead, data, currentFrame, drawMiniCircuit, selectedDriver, canvasSize, standingsForUi, isDark]);

  /* ── Animation loop ── */
  useEffect(() => {
    if (!playing || !data) return;
    const tick = (ts: number) => {
      if (lastTsRef.current == null) lastTsRef.current = ts;
      const dtMs = ts - lastTsRef.current;
      lastTsRef.current = ts;
      const frameAdvance = (dtMs / (data.sample_interval * 1000)) * SPEEDS[speedIdx].rate;
      setPlayhead((prev) => {
        const next = prev + frameAdvance;
        if (next >= data.total_frames - 1) {
          setPlaying(false);
          return data.total_frames - 1;
        }
        return next;
      });
      animRef.current = requestAnimationFrame(tick);
    };
    animRef.current = requestAnimationFrame(tick);
    return () => {
      lastTsRef.current = null;
      if (animRef.current) cancelAnimationFrame(animRef.current);
    };
  }, [playing, data, speedIdx]);

  const handleTogglePlay = useCallback(() => {
    if (!data) return;
    if (playing) {
      setPlaying(false);
      return;
    }
    const maxFrame = Math.max(0, data.total_frames - 1);
    setPlayhead((prev) => (prev >= maxFrame - 1e-3 ? 0 : prev));
    lastTsRef.current = null;
    setPlaying(true);
  }, [data, playing]);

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
            <p className="text-sm font-semibold text-foreground">Loading telemetry feed…</p>
            <p className="mx-auto max-w-xs text-xs leading-relaxed text-muted-foreground">
              Preparing timing data for the race engineer view — this usually takes a few seconds.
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
        message="Telemetry feed offline"
        onRetry={() => setRetryCount((c) => c + 1)}
      />
    );
  }

  const progress = data.total_frames > 1 ? (playhead / (data.total_frames - 1)) * 100 : 0;
  const driverCodes = Object.keys(data.drivers);

  const speedColor = driverData ? `hsl(${Math.min(350, driverData.speed) / 350 * 120}, 85%, 50%)` : "#666";
  const rpmPct = driverData ? Math.min(100, (driverData.rpm / 13000) * 100) : 0;
  const rpmColor = rpmPct > 85 ? "#ef4444" : rpmPct > 60 ? "#eab308" : "#22c55e";
  const throttlePct = Math.round(Math.max(0, Math.min(100, driverData?.throttle ?? 0)));
  const brakePct = Math.round(Math.max(0, Math.min(100, (driverData?.brake ?? 0) * 100)));

  const liveBattleTrend = (() => {
    if (!data || !standing || !currentFrame) return { aheadTrend10s: 0, behindTrend10s: 0 };
    const windowFrames = Math.max(6, Math.round(10 / Math.max(0.1, data.sample_interval)));
    const startIdx = Math.max(0, frameIndex - windowFrames);
    const startFrame = data.frames[String(startIdx)];
    const dtSec = Math.max(1, currentFrame.elapsed - (startFrame?.elapsed ?? (currentFrame.elapsed - 10)));

    const aheadNow = parseGapSeconds(standing.interval);
    const aheadThen = parseGapSeconds(startFrame?.standings.find((s) => s.d === selectedDriver)?.interval ?? null);

    const behindNow = parseGapSeconds(carBehind?.interval ?? null);
    const behindThen = carBehind
      ? parseGapSeconds(startFrame?.standings.find((s) => s.d === carBehind.d)?.interval ?? null)
      : null;

    const aheadTrend10s = aheadNow != null && aheadThen != null ? ((aheadThen - aheadNow) / dtSec) * 10 : 0;
    const behindTrend10s = behindNow != null && behindThen != null ? ((behindThen - behindNow) / dtSec) * 10 : 0;
    return { aheadTrend10s, behindTrend10s };
  })();

  const battleIntel = (() => {
    const aheadGapSec = parseGapSeconds(standing?.interval ?? null);
    const behindGapSec = parseGapSeconds(carBehind?.interval ?? null);
    const trend = liveBattleTrend.aheadTrend10s;
    const drsBoost = driverData && driverData.drs >= 10 ? 0.12 : 0;
    const speedDeltaAhead = rival && driverData ? driverData.speed - rival.speed : 0;
    const speedDeltaBehind = carBehind && driverData ? carBehind.speed - driverData.speed : 0;
    const trendBoost = trend * 0.22;
    const behindTrendBoost = liveBattleTrend.behindTrend10s * 0.16;

    const attackProb = rival && aheadGapSec != null
      ? clamp01((1 - aheadGapSec / 1.2) + speedDeltaAhead / 45 + drsBoost + trendBoost)
      : null;
    const defendRisk = carBehind && behindGapSec != null
      ? clamp01((1 - behindGapSec / 1.25) + speedDeltaBehind / 45 + behindTrendBoost + (carBehind.speed > (driverData?.speed ?? 0) ? 0.06 : 0))
      : null;

    return {
      aheadGapSec,
      behindGapSec,
      trendLabel: trend > 0.12 ? "closing" : trend < -0.12 ? "dropping" : "flat",
      trendPer10s: trend,
      speedDeltaAhead,
      speedDeltaBehind,
      attackProb,
      defendRisk,
    };
  })();

  const strategyIntel = (() => {
    if (!standing || !currentFrame) return null;
    const activeCount = currentFrame.standings.filter((s) => !s.retired).length;
    const pitLossSec = currentFrame.status === "Safety Car" ? 14 : currentFrame.status === "VSC" ? 16 : 22;
    const tyreAge = standing.tyreLife ?? 0;
    const projectedTyreLife = Math.max(4, Math.round((sectorData?.freshTyre ? 22 : 18) - tyreAge * 0.55));
    const lapRatio = data.total_laps > 0 ? standing.l / data.total_laps : 0;
    const pitWindowOpen = lapRatio >= 0.35 && lapRatio <= 0.82 && tyreAge >= 10;

    const peerIntervals = currentFrame.standings
      .filter((s) => !s.retired && Math.abs(s.p - standing.p) <= 4)
      .map((s) => parseGapSeconds(s.interval))
      .filter((v): v is number => v != null && v > 0.2);
    const avgInterval = peerIntervals.length
      ? peerIntervals.reduce((a, b) => a + b, 0) / peerIntervals.length
      : 1.4;
    const rejoinShift = Math.max(1, Math.round(pitLossSec / Math.max(0.7, avgInterval)));
    const rejoinPos = Math.min(activeCount, standing.p + rejoinShift);

    const baseUndercut = (tyreAge - 11) * 0.12 + (currentFrame.status === "Green" ? 0.25 : 0.1);
    const undercutDelta = Number(Math.max(-0.4, Math.min(2.8, baseUndercut)).toFixed(1));
    const overcutDelta = Number((-undercutDelta * 0.65).toFixed(1));

    return { pitLossSec, projectedTyreLife, pitWindowOpen, rejoinPos, undercutDelta, overcutDelta };
  })();

  const miniPaceRadar = (() => {
    // Use short-window gap-trend-derived pace deltas to avoid polluted lap samples (pit laps/traffic).
    const rawVsAheadDelta = rival ? -(liveBattleTrend.aheadTrend10s * avgLapSec) / 10 : null;
    const rawVsBehindDelta = carBehind ? (liveBattleTrend.behindTrend10s * avgLapSec) / 10 : null;
    const sanitize = (v: number | null) => {
      if (v == null || !Number.isFinite(v)) return null;
      if (Math.abs(v) > 4.5) return null;
      return Number(Math.max(-3.5, Math.min(3.5, v)).toFixed(2));
    };
    const vsAheadDelta = sanitize(rawVsAheadDelta);
    const vsBehindDelta = sanitize(rawVsBehindDelta);
    const paceBias = vsAheadDelta != null && vsBehindDelta != null
      ? (vsBehindDelta - vsAheadDelta) / 2
      : vsAheadDelta != null
        ? -vsAheadDelta
        : vsBehindDelta != null
          ? vsBehindDelta
          : 0;
    const trendPer10s = liveBattleTrend.aheadTrend10s;
    const label = paceBias < -0.18
      ? "Strong"
      : paceBias < -0.05
        ? "Good"
        : paceBias > 0.18
          ? "Weak"
          : "Flat";
    return { vsAheadDelta, vsBehindDelta, paceBias, label, trendPer10s };
  })();

  const drsExposureIntel = (() => {
    const aheadGap = battleIntel.aheadGapSec;
    const behindGap = battleIntel.behindGapSec;
    const myDrsOn = Boolean(driverData && driverData.drs >= 10);
    const canUseDrs = aheadGap != null && aheadGap <= 1.0;
    const behindCanUseDrs = behindGap != null && behindGap <= 1.0;
    const pressure = clamp01(
      (behindCanUseDrs ? 0.46 : 0)
      + (battleIntel.defendRisk ?? 0) * 0.42
      + (myDrsOn ? 0 : 0.12),
    );
    const opportunity = clamp01(
      (canUseDrs ? 0.52 : 0)
      + (battleIntel.attackProb ?? 0) * 0.38
      + (myDrsOn ? 0.1 : 0),
    );
    const net = opportunity - pressure;
    const exposure = pressure >= 0.7 ? "HIGH" : pressure >= 0.45 ? "MED" : "LOW";
    const netCall = net >= 0.12 ? "ATTACK BIAS" : net <= -0.12 ? "DEFEND BIAS" : "BALANCED";
    return { canUseDrs, behindCanUseDrs, myDrsOn, pressure, opportunity, exposure, netCall };
  })();

  const tyrePhaseIntel = (() => {
    if (!standing) return null;
    const tyreAge = standing.tyreLife ?? 0;
    const lapTimes = lapHistory
      .map((e) => e.s.lapTime)
      .filter((v): v is number => typeof v === "number");
    const early = lapTimes.slice(0, Math.max(1, Math.floor(lapTimes.length / 2)));
    const late = lapTimes.slice(Math.max(0, Math.floor(lapTimes.length / 2)));
    const earlyMean = early.length ? early.reduce((a, b) => a + b, 0) / early.length : null;
    const lateMean = late.length ? late.reduce((a, b) => a + b, 0) / late.length : null;
    const paceDrop = earlyMean != null && lateMean != null ? lateMean - earlyMean : 0;

    let phase = "PRIME";
    if (tyreAge <= 3) phase = "WARMUP";
    else if (paceDrop > 0.9 || tyreAge >= 22) phase = "CLIFF";
    else if (paceDrop > 0.4 || tyreAge >= 15) phase = "DROP-OFF";

    const cliffEtaLaps = phase === "CLIFF" ? 0 : Math.max(1, Math.round(2.8 - paceDrop * 2 + Math.max(0, 18 - tyreAge) * 0.08));
    return { phase, paceDrop, cliffEtaLaps };
  })();

  const trafficIntel = (() => {
    if (!standing || !driverData) return null;
    const gapAhead = parseGapSeconds(standing.interval);
    const rivalSpeed = rival?.speed ?? null;
    const speedDelta = rivalSpeed != null ? rivalSpeed - driverData.speed : 0;
    const drsClosedPenalty = driverData.drs >= 10 ? 0 : 0.08;
    const proximity = gapAhead == null ? 0.22 : clamp01((1.7 - gapAhead) / 1.7);
    const speedPenalty = rivalSpeed == null ? 0.16 : clamp01((speedDelta + 10) / 40);
    const score = clamp01(proximity * 0.58 + speedPenalty * 0.34 + drsClosedPenalty);
    const lossSecPerLap = Number((score * 0.95).toFixed(2));
    return { score, lossSecPerLap, gapAhead };
  })();

  const pitCommit = (() => {
    if (!strategyIntel || !standing) return null;
    const tyreAge = standing.tyreLife ?? 0;
    const defendRisk = battleIntel.defendRisk ?? 0;
    const traffic = trafficIntel?.score ?? 0;
    const wearFactor = clamp01((tyreAge - 8) / 12);
    const windowFactor = strategyIntel.pitWindowOpen ? 1 : 0.25;
    const undercutFactor = clamp01(strategyIntel.undercutDelta / 2.5);
    const score = Math.round(clamp01(wearFactor * 0.3 + windowFactor * 0.26 + defendRisk * 0.2 + traffic * 0.14 + undercutFactor * 0.1) * 100);
    const call = score >= 62 ? "BOX" : score <= 40 ? "HOLD" : "WATCH";
    const confidence = score >= 75 || score <= 28 ? "HIGH" : score >= 58 || score <= 40 ? "MED" : "LOW";
    return { score, call, confidence };
  })();

  const tyreInsights = (() => {
    if (!standing) return null;
    const tyreAge = standing.tyreLife ?? 0;
    const compound = standing.compound ?? "?";
    const stint = sectorData?.stint ?? "—";
    const lapTimes = lapHistory
      .map((e) => e.s.lapTime)
      .filter((v): v is number => typeof v === "number");
    const wearRateSecPerLap = lapTimes.length >= 2
      ? Number(((lapTimes[lapTimes.length - 1] - lapTimes[0]) / Math.max(1, lapTimes.length - 1)).toFixed(2))
      : 0;
    const phase = tyrePhaseIntel?.phase ?? "PRIME";
    const cliffRiskScore = Math.round(clamp01((tyrePhaseIntel?.paceDrop ?? 0) * 0.85 + (phase === "CLIFF" ? 0.45 : 0) + Math.max(0, tyreAge - 14) * 0.02) * 100);
    const cliffRisk = cliffRiskScore >= 70 ? "HIGH" : cliffRiskScore >= 45 ? "MED" : "LOW";
    const lapsToWindow = strategyIntel?.pitWindowOpen
      ? 0
      : Math.max(1, Math.round(Math.max(0, 10 - tyreAge)));
    const action = phase === "CLIFF"
      ? "Box now or lose pace"
      : cliffRisk === "HIGH"
        ? "Protect tyres; prep pit"
        : strategyIntel?.pitWindowOpen
          ? "Window open: push for undercut"
          : `Manage; check again in ~${lapsToWindow} lap(s)`;
    const lapsLeft = Math.max(0, data.total_laps - (standing.l ?? 0));
    const nextCompoundHint = weather?.rainfall
      ? "INTERMEDIATE"
      : lapsLeft <= 12
        ? "SOFT"
        : lapsLeft <= 24
          ? "MEDIUM"
          : "HARD";

    return {
      compound,
      tyreAge,
      stint,
      phase,
      wearRateSecPerLap,
      cliffRisk,
      cliffRiskScore,
      lapsToWindow,
      action,
      nextCompoundHint,
      freshTyre: sectorData?.freshTyre ?? null,
    };
  })();

  const decisionIntel = (() => {
    const lastLapTimes = lapHistory
      .map((e) => e.s.lapTime)
      .filter((v): v is number => typeof v === "number");
    const recent = lastLapTimes.slice(-3);
    const prev = lastLapTimes.slice(0, Math.max(0, lastLapTimes.length - 3));
    const recentAvg = recent.length ? recent.reduce((a, b) => a + b, 0) / recent.length : null;
    const prevAvg = prev.length ? prev.reduce((a, b) => a + b, 0) / prev.length : null;
    const trendSec = recentAvg != null && prevAvg != null ? recentAvg - prevAvg : 0;
    const defendRisk = battleIntel.defendRisk ?? 0;
    const attackProb = battleIntel.attackProb ?? 0;
    const paceMode = trendSec > 0.25 ? "MANAGE" : trendSec < -0.15 ? "PUSH" : "BALANCED";
    const action = defendRisk > 0.62 ? "DEFEND" : attackProb > 0.58 ? "ATTACK" : paceMode === "MANAGE" ? "SAVE TYRES" : "HOLD PACE";
    const targetGap = battleIntel.aheadGapSec != null
      ? `${battleIntel.aheadGapSec.toFixed(1)}s to ${rival?.d ?? "AHD"}`
      : battleIntel.behindGapSec != null
        ? `${battleIntel.behindGapSec.toFixed(1)}s to ${carBehind?.d ?? "BEH"}`
        : "No gap target";
    const riskScore = Math.round(clamp01(Math.max(defendRisk, (tyrePhaseIntel?.phase === "CLIFF" ? 0.85 : 0), weather?.rainfall ? 0.72 : 0, trafficIntel?.score ?? 0)) * 100);
    const riskLevel = riskScore >= 70 ? "HIGH" : riskScore >= 45 ? "MED" : "LOW";
    const confidence = riskScore >= 70 || riskScore <= 25 ? "HIGH" : riskScore >= 50 ? "MED" : "LOW";
    const why = defendRisk > 0.62
      ? `${carBehind?.d ?? "BEH"} closing (${Math.max(0, liveBattleTrend.behindTrend10s).toFixed(2)}s/10s)`
      : attackProb > 0.58
        ? `${rival?.d ?? "AHD"} gap shrinking (${Math.max(0, battleIntel.trendPer10s).toFixed(2)}s/10s)`
        : tyrePhaseIntel?.phase === "CLIFF"
          ? "Tyres near cliff"
          : weather?.rainfall
            ? "Rain impact"
            : "Stable window";
    return { paceMode, action, targetGap, riskScore, riskLevel, confidence, why };
  })();

  const latestRc = rcMessages.length ? rcMessages[rcMessages.length - 1] : null;
  const latestRcSummary = latestRc
    ? `${latestRc.msg.length > 68 ? `${latestRc.msg.slice(0, 68)}...` : latestRc.msg} (${fmt(latestRc.t)})`
    : "No recent messages";

  const currentLapForChat = Math.max(
    1,
    liveSectorSnapshot.lap,
    standing?.l ?? 1,
    currentFrame?.lap ?? 1,
  );
  // Keep chat available as soon as replay context exists.
  const isRaceLoadedForChat = Boolean(data && selectedDriver && currentFrame);
  const chequeredElapsed = (() => {
    const chequered = data.rc_messages
      .filter((m) => {
        const flag = String(m.flag ?? "").toUpperCase();
        const msg = String(m.msg ?? "").toUpperCase();
        return flag.includes("CHEQUERED") || msg.includes("CHEQUERED");
      })
      .map((m) => m.t);
    if (!chequered.length) return null;
    return Math.min(...chequered);
  })();
  const raceFinished = Boolean(
    currentFrame && (
      (chequeredElapsed != null && currentFrame.elapsed >= chequeredElapsed - 0.05)
      || playhead >= data.total_frames - 1 - 1e-3
      || currentFrame.lap >= data.total_laps
    ),
  );
  const driverFinishElapsed = (() => {
    const out = new Map<string, number>();
    for (const [driver, windows] of Object.entries(data.lap_windows ?? {})) {
      let maxEnd: number | null = null;
      for (const w of windows) {
        const start = w[0];
        const end = w[1];
        const lapDuration = w[3];
        let candidate: number | null = null;
        if (typeof end === "number" && Number.isFinite(end)) {
          candidate = end;
        } else if (typeof start === "number" && Number.isFinite(start) && typeof lapDuration === "number" && Number.isFinite(lapDuration)) {
          candidate = start + lapDuration;
        }
        if (candidate != null && (maxEnd == null || candidate > maxEnd)) {
          maxEnd = candidate;
        }
      }
      if (maxEnd != null) out.set(driver, maxEnd - data.race_start);
    }
    return out;
  })();
  const activeStandings = (() => {
    if (!raceFinished || !currentFrame) return liveActiveStandings;
    const speedByDriver = new Map(currentFrame.drivers.map((d) => [d.driver, Math.round(d.speed)]));
    return currentFrame.standings
      .filter((s) => !s.retired)
      .map((s) => ({ ...s, speed: speedByDriver.get(s.d) ?? s.speed }));
  })();
  const finishedDriverSet = (() => {
    const out = new Set<string>();
    if (!raceFinished || !currentFrame) return out;
    const elapsedNow = currentFrame.elapsed;
    for (const s of activeStandings) {
      const finishElapsed = driverFinishElapsed.get(s.d);
      if (finishElapsed != null) {
        if (elapsedNow >= finishElapsed - 0.05) out.add(s.d);
      } else if (s.l >= data.total_laps) {
        out.add(s.d);
      }
    }
    return out;
  })();
  const myGapAhead = standing?.interval ?? "—";
  const myGapBehind = carBehind?.interval ?? "—";
  const tyreDist = activeStandings.reduce<Record<string, number>>((acc, s) => {
    const c = s.compound?.charAt(0) ?? "?";
    acc[c] = (acc[c] ?? 0) + 1;
    return acc;
  }, {});
  const trackRcIntel = (() => {
    const rcPriority = latestRc?.msg?.toUpperCase().includes("INVESTIGATED") || latestRc?.msg?.toUpperCase().includes("PENALTY")
      ? "HIGH"
      : latestRc
        ? "MED"
        : "LOW";
    return {
      status: currentFrame?.status ?? "Green",
      rain: weather?.rainfall ? "RAIN" : "DRY",
      rcPriority,
      rcShort: latestRcSummary,
    };
  })();
  const engineerNotes = [
    `Call ${decisionIntel.action} · ${decisionIntel.paceMode}`,
    strategyIntel
      ? `Pit ${strategyIntel.pitWindowOpen ? "OPEN" : "WAIT"} · rejoin ~P${strategyIntel.rejoinPos}`
      : "Pit context unavailable",
    tyreInsights
      ? `Tyre ${tyreInsights.phase} · wear ${tyreInsights.wearRateSecPerLap >= 0 ? "+" : ""}${tyreInsights.wearRateSecPerLap.toFixed(2)}s/lap`
      : "Tyre trend unavailable",
  ];
  const pitMatrix = (() => {
    if (!strategyIntel || !standing) return null;
    const traffic = trafficIntel?.score ?? 0.2;
    const wear = clamp01(((standing.tyreLife ?? 0) - 10) / 12);
    const nowDelta = Number((strategyIntel.undercutDelta - traffic * 0.35 - (strategyIntel.pitWindowOpen ? 0 : 0.5)).toFixed(1));
    const plusDelta = Number((strategyIntel.undercutDelta - wear * 0.35 + 0.15 - traffic * 0.22).toFixed(1));
    const nowRejoin = strategyIntel.rejoinPos;
    const plusRejoin = Math.min(nowRejoin + 1, currentFrame?.standings.filter((s) => !s.retired).length ?? nowRejoin + 1);
    const riskNow = Math.round(clamp01((traffic * 0.65 + (pitCommit?.score ?? 45) / 100 * 0.35)) * 100);
    const riskPlus = Math.round(clamp01((Math.max(0, traffic - 0.12) * 0.6 + wear * 0.4)) * 100);
    return { nowDelta, plusDelta, nowRejoin, plusRejoin, riskNow, riskPlus };
  })();
  const sectorFocusIntel = (() => {
    const rows = lapHistory.map((e) => e.s);
    const s1 = rows.map((r) => r.s1).filter((v): v is number => typeof v === "number");
    const s2 = rows.map((r) => r.s2).filter((v): v is number => typeof v === "number");
    const s3 = rows.map((r) => r.s3).filter((v): v is number => typeof v === "number");
    if (!s1.length || !s2.length || !s3.length) return null;
    const avg = {
      S1: s1.reduce((a, b) => a + b, 0) / s1.length,
      S2: s2.reduce((a, b) => a + b, 0) / s2.length,
      S3: s3.reduce((a, b) => a + b, 0) / s3.length,
    } as const;
    const entries = Object.entries(avg) as Array<[keyof typeof avg, number]>;
    entries.sort((a, b) => a[1] - b[1]); // lower is better
    const strongest = entries[0];
    const weakest = entries[entries.length - 1];
    const gap = weakest[1] - strongest[1];
    const focusHint = gap > 0.45 ? `Focus ${weakest[0]}` : "Sector balance OK";
    return { strongest, weakest, gap, focusHint };
  })();

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-lg border border-border/55 bg-muted/[0.09] font-mono text-foreground shadow-sm dark:bg-muted/12">
      <div className="flex items-center justify-center gap-3 border-b border-border/35 bg-muted/10 px-4 py-2.5 dark:bg-muted/15">
        <div className="flex items-center gap-2.5 rounded-lg bg-background/90 px-2.5 py-1.5 shadow-sm ring-1 ring-inset ring-black/[0.06] dark:bg-card/70 dark:ring-white/10">
          <div
            className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted/80 ring-1 ring-border/40"
            style={
              driverInfo?.color
                ? { boxShadow: `0 0 0 2px ${driverInfo.color}` }
                : undefined
            }
          >
            {hasValidImage(driverInfo?.headshot) ? (
              <img
                src={driverInfo?.headshot}
                alt={selectedDriver}
                className="h-full w-full object-cover"
              />
            ) : (
              <span className="px-1 text-center text-[10px] font-bold leading-none tracking-tight text-muted-foreground">
                {selectedDriver || "?"}
              </span>
            )}
          </div>
          <select
            value={selectedDriver}
            onChange={(e) => setSelectedDriver(e.target.value)}
            className="rounded px-2 py-1 text-xs font-mono font-bold bg-background border border-border text-foreground min-w-[220px]"
          >
            {driverCodes.map((code) => (
              <option key={code} value={code}>
                {code} - {data.drivers[code].team}
              </option>
            ))}
          </select>
        </div>

        {standing && (
          <div
            className="px-2 py-1 rounded border text-sm font-black leading-none bg-background"
            style={{ borderColor: `${driverInfo?.color ?? "#22d3ee"}66`, color: driverInfo?.color ?? "#22d3ee" }}
          >
            P{standing.p}
          </div>
        )}
        {raceFinished && (
          <div className="px-2 py-1 rounded border text-[10px] font-black leading-none text-emerald-700 border-emerald-500/45 bg-emerald-500/10">
            🏁 RACE FINISHED
          </div>
        )}

      </div>

      <div className="grid grid-cols-12 gap-0 flex-1 min-h-0">
        <div
          className={`col-span-4 flex min-h-0 flex-col border-r border-border/40 ${isDark ? "bg-[#151c28]/95" : "bg-muted/10"}`}
        >
          <div className="flex h-[40%] min-h-[170px] flex-col overflow-hidden border-b border-border/35">
            {/* Track only — ref on this wrapper so canvas DPR sizing matches drawable area (excludes scrubber). */}
            <div ref={canvasContainerRef} className="relative min-h-0 flex-1 overflow-hidden">
              <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />
              {currentFrame && trackStatusIsDisrupted(currentFrame.status) && (
                <div className="pointer-events-none absolute left-1.5 top-1.5 z-20 max-w-[min(100%,9rem)]">
                  <div
                    className={cn(
                      "truncate rounded border px-1.5 py-0.5 text-left text-[8px] font-black uppercase leading-tight tracking-wider shadow-sm",
                      trackStatusRibbonClass(currentFrame.status ?? "Green"),
                    )}
                    title={trackStatusBannerLabel(currentFrame.status)}
                  >
                    {trackStatusBannerLabel(currentFrame.status)}
                  </div>
                </div>
              )}
              {standing?.inPit && (
                <div
                  className={cn(
                    "absolute left-1.5 z-20 max-w-[calc(100%-12px)]",
                    currentFrame && trackStatusIsDisrupted(currentFrame.status) ? "top-8" : "top-1.5",
                  )}
                >
                  <div className="animate-pulse rounded border border-yellow-500/40 bg-yellow-500/20 px-1 py-px shadow-none ring-0">
                    <span className="text-[9px] font-mono font-bold leading-none text-yellow-700 dark:text-yellow-400">
                      PIT
                    </span>
                  </div>
                </div>
              )}
              {currentFrame ? (
                <div
                  className={cn(
                    "pointer-events-none absolute right-1.5 top-1.5 z-20 max-w-[min(100%,7.5rem)] select-none",
                    "rounded border border-primary/45 bg-background/95 px-1.5 py-0.5 text-left shadow-sm ring-1 ring-black/[0.06] backdrop-blur-sm dark:border-primary/50 dark:bg-card/95",
                  )}
                  title={raceFinished ? "Race finished" : `Lap ${currentFrame.lap}`}
                >
                  <span className="text-[8px] font-black uppercase leading-tight tracking-wider tabular-nums text-foreground">
                    {raceFinished ? "Finish" : `Lap ${currentFrame.lap}`}
                  </span>
                </div>
              ) : null}
            </div>
            <div className="shrink-0 rounded-none border-t border-border/35 bg-muted/10 px-1 py-0.5 backdrop-blur-sm">
              <div className="flex flex-wrap items-center justify-center gap-1 pb-0.5">
                <span className="text-[8px] font-semibold uppercase tracking-wider text-muted-foreground">Replay</span>
                <button
                  onClick={handleTogglePlay}
                  className="flex h-5 w-5 items-center justify-center rounded bg-primary text-[9px] font-bold text-primary-foreground transition hover:bg-primary/90"
                  title={playing ? "Pause replay" : "Play replay"}
                >
                  {playing ? "▮▮" : "▶"}
                </button>
                <button
                  onClick={() => {
                    setPlayhead(0);
                    setPlaying(false);
                  }}
                  className="flex h-5 w-5 items-center justify-center rounded border border-border bg-background transition hover:bg-muted"
                  title="Reset replay"
                >
                  <RotateCcw className="h-2.5 w-2.5" />
                </button>
                <div className="flex overflow-hidden rounded border border-border">
                  {SPEEDS.map((s, i) => (
                    <button
                      key={s.label}
                      onClick={() => setSpeedIdx(i)}
                      className={`min-w-[1.35rem] px-1 py-0.5 font-mono text-[9px] leading-tight transition-colors ${
                        speedIdx === i
                          ? "bg-primary font-bold text-primary-foreground"
                          : "bg-background text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="border-t border-border/40 pt-0.5">
                <input
                  type="range"
                  min={0}
                  max={Math.max(1, data.total_frames - 1)}
                  step={1}
                  value={Math.round(playhead)}
                  onChange={(e) => setPlayhead(Number(e.target.value))}
                  className="h-0.5 w-full cursor-pointer accent-primary"
                  aria-label="Replay progress"
                  aria-valuetext={
                    currentFrame
                      ? raceFinished
                        ? "Race finished"
                        : `Lap ${currentFrame.lap}, ${fmt(currentFrame.elapsed)} elapsed`
                      : ""
                  }
                />
                <div className="mt-px flex items-center justify-between text-[7px] leading-none text-muted-foreground">
                  <span>START</span>
                  <span>FINISH</span>
                </div>
              </div>
            </div>
          </div>
          <div className="min-h-[300px] flex-1 border-t border-border/35 bg-muted/5 p-2">
            <div className="flex h-full min-h-0 flex-col gap-2 rounded-lg bg-muted/10 p-2 ring-1 ring-inset ring-black/[0.04] dark:ring-white/[0.06]">
              <div className="rounded border border-border bg-card p-1.5 text-[8px]">
                <div className="mb-1 flex min-w-0 flex-nowrap items-center justify-center gap-1.5 overflow-hidden text-center">
                  <p className="shrink-0 text-[8px] uppercase tracking-widest text-muted-foreground">Telemetry</p>
                  {selectedDriver ? (
                    <p
                      className="min-w-0 max-w-full truncate text-[9px] font-semibold leading-tight text-foreground"
                      title={`${driverInfo?.name ?? selectedDriver} (${selectedDriver})`}
                    >
                      <span className="block truncate font-sans normal-case tracking-tight">
                        {driverInfo?.name?.trim() || selectedDriver}
                      </span>
                    </p>
                  ) : null}
                </div>
                <div className="grid grid-cols-3 gap-1 mb-1">
                  <div className="rounded border border-border/70 bg-muted/35 px-1 py-0.5">
                    <p className="text-[7px] text-muted-foreground uppercase">SPD</p>
                    <p className="text-[10px] font-black leading-none" style={{ color: speedColor }}>
                      {driverData ? Math.round(driverData.speed) : 0}
                    </p>
                  </div>
                  <div className="rounded border border-border/70 bg-muted/35 px-1 py-0.5">
                    <p className="text-[7px] text-muted-foreground uppercase">G</p>
                    <p className="text-[10px] font-black leading-none text-foreground">{driverData?.gear ?? 0}</p>
                  </div>
                  <div className="rounded border border-border/70 bg-muted/35 px-1 py-0.5">
                    <p className="text-[7px] text-muted-foreground uppercase">DRS</p>
                    <p className={`text-[10px] font-black leading-none ${driverData && driverData.drs >= 10 ? "text-emerald-600" : "text-muted-foreground"}`}>
                      {driverData && driverData.drs >= 10 ? "ON" : "OFF"}
                    </p>
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-1">
                  <div className="rounded border border-border/70 bg-muted/35 px-1 py-1">
                    <div className="flex items-center justify-between text-[7px] uppercase tracking-wide text-muted-foreground">
                      <span>RPM</span>
                      <span className="font-bold" style={{ color: rpmColor }}>
                        {driverData ? Math.round(driverData.rpm / 1000) : 0}k
                      </span>
                    </div>
                    <div className="h-1 rounded-full bg-muted overflow-hidden mt-0.5">
                      <div className="h-full rounded-full transition-all" style={{ width: `${rpmPct}%`, backgroundColor: rpmColor }} />
                    </div>
                  </div>
                  <div className="rounded border border-border/70 bg-muted/35 px-1 py-1">
                    <div className="flex items-center justify-between text-[7px] uppercase tracking-wide text-muted-foreground">
                      <span>THR</span>
                      <span className="font-bold text-emerald-600">{throttlePct}%</span>
                    </div>
                    <div className="h-1 rounded-full bg-muted overflow-hidden mt-0.5">
                      <div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${throttlePct}%` }} />
                    </div>
                  </div>
                  <div className="rounded border border-border/70 bg-muted/35 px-1 py-1">
                    <div className="flex items-center justify-between text-[7px] uppercase tracking-wide text-muted-foreground">
                      <span>BRK</span>
                      <span className="font-bold text-red-600">{brakePct}%</span>
                    </div>
                    <div className="h-1 rounded-full bg-muted overflow-hidden mt-0.5">
                      <div className="h-full rounded-full bg-red-500 transition-all" style={{ width: `${brakePct}%` }} />
                    </div>
                  </div>
                </div>
              </div>
              <div className="rounded border border-border bg-card overflow-hidden flex-1 min-h-0">
                <div className="flex items-center justify-center border-b border-border bg-muted/30 px-2 py-1">
                  <p className="text-center text-[8px] font-mono uppercase tracking-widest text-muted-foreground">
                    Live Classification
                  </p>
                </div>
                <div className="h-full overflow-y-auto">
                  {activeStandings.map((s) => {
                    const isMe = s.d === selectedDriver;
                    const c = data.drivers[s.d]?.color ?? "#888";
                    const hardCompound = (s.compound ?? "").toUpperCase().startsWith("H");
                    return (
                      <div
                        key={`left-class-${s.d}`}
                        className={`flex items-center gap-1 px-2 py-[3px] border-b border-border/50 text-[10px] font-mono cursor-pointer transition-colors ${
                          isMe ? "bg-primary/10 border-l-2" : "hover:bg-muted/40"
                        }`}
                        style={isMe ? { borderLeftColor: c } : undefined}
                        onClick={() => setSelectedDriver(s.d)}
                      >
                        <span className="w-4 text-right text-muted-foreground font-bold">{s.p}</span>
                        <span className="font-bold w-8" style={{ color: c }}>{s.d}</span>
                        {s.inPit && <span className="text-[7px] text-yellow-600 font-bold animate-pulse">PIT</span>}
                        <span
                          className={`text-[8px] font-bold ml-auto px-1 py-px rounded ${
                            hardCompound ? "bg-muted/70 text-foreground border border-border" : ""
                          }`}
                          style={{
                            color: hardCompound ? undefined : tyreColor(s.compound),
                          }}
                        >
                          {s.compound?.charAt(0) ?? "?"}
                        </span>
                        <span
                          className={`w-10 text-right ${finishedDriverSet.has(s.d) ? "text-emerald-600 font-bold" : "text-muted-foreground"}`}
                        >
                          {finishedDriverSet.has(s.d) ? "FIN" : (s.p === 1 ? `L${s.l}` : s.interval || `L${s.l}`)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="col-span-3 flex flex-col overflow-hidden border-r border-border/60">
          <div className="flex-1 space-y-3 overflow-y-auto bg-muted/12 p-2.5 dark:bg-muted/[0.08]">
            <div className="rounded-lg border border-border/75 bg-card p-2 text-[9px] shadow-sm space-y-1 dark:border-border/60 dark:bg-card/90">
              <div className="flex items-center justify-center">
                <p className="text-center text-[8px] uppercase tracking-widest text-muted-foreground">
                  Strategy Context
                </p>
              </div>
              <div className="grid grid-cols-2 gap-1">
                <div className="rounded-md bg-muted/15 border border-border/65 px-1.5 py-1 dark:border-border/55 dark:bg-muted/25">
                  <p className="text-[7px] text-muted-foreground">Gap Leader</p>
                  <p className="text-[11px] font-bold text-primary">{standing?.p === 1 ? "Leader" : standing?.gap || "—"}</p>
                </div>
                <div className="rounded-md bg-muted/15 border border-border/65 px-1.5 py-1 dark:border-border/55 dark:bg-muted/25">
                  <p className="text-[7px] text-muted-foreground">Pit Window</p>
                  <p className={`text-[11px] font-bold ${strategyIntel?.pitWindowOpen ? "text-green-600" : "text-muted-foreground"}`}>{strategyIntel?.pitWindowOpen ? "OPEN" : "WAIT"}</p>
                </div>
                <div className="rounded-md bg-muted/15 border border-border/65 px-1.5 py-1 dark:border-border/55 dark:bg-muted/25">
                  <p className="text-[7px] text-muted-foreground">Tyre Risk</p>
                  <p className={`text-[11px] font-bold ${tyreInsights?.cliffRisk === "HIGH" ? "text-red-600" : tyreInsights?.cliffRisk === "MED" ? "text-amber-600" : "text-emerald-600"}`}>
                    {tyreInsights?.cliffRisk ?? "LOW"} {tyreInsights ? `(${tyreInsights.cliffRiskScore})` : ""}
                  </p>
                </div>
                <div className="rounded-md bg-muted/15 border border-border/65 px-1.5 py-1 dark:border-border/55 dark:bg-muted/25">
                  <p className="text-[7px] text-muted-foreground">Tyre Age</p>
                  <p className="text-[11px] font-bold text-foreground">L{standing?.tyreLife ?? 0}</p>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-1 pt-0.5">
                <div className="rounded-md bg-muted/15 border border-border/65 px-1.5 py-1 dark:border-border/55 dark:bg-muted/25">
                  <p className="text-[7px] text-muted-foreground">Ahead</p>
                  <p className="text-[11px] font-bold text-foreground">
                    {rival?.d ?? "—"}{" "}
                    <span className="text-amber-600">({battleIntel.aheadGapSec != null ? `${battleIntel.aheadGapSec.toFixed(1)}s` : "n/a"})</span>
                  </p>
                </div>
                <div className="rounded-md bg-muted/15 border border-border/65 px-1.5 py-1 dark:border-border/55 dark:bg-muted/25">
                  <p className="text-[7px] text-muted-foreground">Behind</p>
                  <p className="text-[10px] font-bold text-foreground whitespace-nowrap">
                    {carBehind?.d ?? "—"}{" "}
                    <span className="text-orange-600">({battleIntel.behindGapSec != null ? `${battleIntel.behindGapSec.toFixed(1)}s` : "n/a"})</span>
                  </p>
                </div>
                <div className="col-span-2 rounded-md bg-muted/15 border border-border/65 px-1.5 py-1 dark:border-border/55 dark:bg-muted/25">
                  <p className="text-[7px] text-muted-foreground">Rear DRS Threat</p>
                  <p className={`text-[10px] font-bold ${
                    drsExposureIntel.exposure === "HIGH"
                      ? "text-red-600"
                      : drsExposureIntel.exposure === "MED"
                        ? "text-amber-600"
                        : "text-emerald-600"
                  }`}>
                    {drsExposureIntel.exposure} · {drsExposureIntel.behindCanUseDrs ? "Within 1s" : "Outside 1s"}
                  </p>
                </div>
                <div className="rounded-md bg-muted/15 border border-border/65 px-1.5 py-1 dark:border-border/55 dark:bg-muted/25">
                  <p className="text-[7px] text-muted-foreground">Pace vs Ahead</p>
                  <p className={`text-[10px] font-bold ${
                    (miniPaceRadar.vsAheadDelta ?? 0) <= 0 ? "text-emerald-600" : "text-amber-600"
                  }`}>
                    {miniPaceRadar.vsAheadDelta != null
                      ? `${miniPaceRadar.vsAheadDelta > 0 ? "+" : ""}${miniPaceRadar.vsAheadDelta.toFixed(2)}s/lap`
                      : "n/a"}
                  </p>
                </div>
                <div className="rounded-md bg-muted/15 border border-border/65 px-1.5 py-1 dark:border-border/55 dark:bg-muted/25">
                  <p className="text-[7px] text-muted-foreground">Pace vs Behind</p>
                  <p className={`text-[10px] font-bold ${
                    (miniPaceRadar.vsBehindDelta ?? 0) <= 0 ? "text-emerald-600" : "text-red-600"
                  }`}>
                    {miniPaceRadar.vsBehindDelta != null
                      ? `${miniPaceRadar.vsBehindDelta > 0 ? "+" : ""}${miniPaceRadar.vsBehindDelta.toFixed(2)}s/lap`
                      : "n/a"}
                  </p>
                </div>
                <div className="rounded-md bg-muted/15 border border-border/65 px-1.5 py-1 dark:border-border/55 dark:bg-muted/25">
                  <p className="text-[7px] text-muted-foreground">Pace Shape</p>
                  <p className={`text-[10px] font-bold ${
                    miniPaceRadar.label === "Strong"
                      ? "text-emerald-600"
                      : miniPaceRadar.label === "Weak"
                        ? "text-red-600"
                        : "text-foreground"
                  }`}>
                    {miniPaceRadar.label}
                  </p>
                </div>
                <div className="rounded-md bg-muted/15 border border-border/65 px-1.5 py-1 dark:border-border/55 dark:bg-muted/25">
                  <p className="text-[7px] text-muted-foreground">Our DRS</p>
                  <p className={`text-[10px] font-bold ${drsExposureIntel.myDrsOn ? "text-emerald-600" : "text-muted-foreground"}`}>
                    {drsExposureIntel.myDrsOn ? "ON" : "OFF"} · {drsExposureIntel.canUseDrs ? "Window" : "No window"}
                  </p>
                </div>
              </div>
            </div>
            <div className="rounded-lg border border-border/75 bg-card p-2 text-[9px] shadow-sm space-y-1 dark:border-border/60 dark:bg-card/90">
              <p className="text-center text-[8px] uppercase tracking-widest text-muted-foreground">Lap Time</p>
              <div className="grid grid-cols-3 gap-1">
                <div className="rounded-md border border-border/65 bg-muted/15 px-1.5 py-1 text-center dark:border-border/55 dark:bg-muted/25">
                  <p className="text-[7px] text-muted-foreground">S1</p>
                  <p className={`font-bold ${
                    sectorData?.s1_best && liveSectorSnapshot.s1 != null
                      ? "text-purple-600"
                      : sectorData?.pb && liveSectorSnapshot.s1 != null
                        ? "text-emerald-600"
                        : "text-foreground"
                  }`}>
                    {fmtSector(liveSectorSnapshot.s1)}
                  </p>
                </div>
                <div className="rounded-md border border-border/65 bg-muted/15 px-1.5 py-1 text-center dark:border-border/55 dark:bg-muted/25">
                  <p className="text-[7px] text-muted-foreground">S2</p>
                  <p className={`font-bold ${
                    sectorData?.s2_best && liveSectorSnapshot.s2 != null
                      ? "text-purple-600"
                      : sectorData?.pb && liveSectorSnapshot.s2 != null
                        ? "text-emerald-600"
                        : "text-foreground"
                  }`}>
                    {fmtSector(liveSectorSnapshot.s2)}
                  </p>
                </div>
                <div className="rounded-md border border-border/65 bg-muted/15 px-1.5 py-1 text-center dark:border-border/55 dark:bg-muted/25">
                  <p className="text-[7px] text-muted-foreground">S3</p>
                  <p className={`font-bold ${
                    sectorData?.s3_best && liveSectorSnapshot.s3 != null
                      ? "text-purple-600"
                      : sectorData?.pb && liveSectorSnapshot.s3 != null
                        ? "text-emerald-600"
                        : "text-foreground"
                  }`}>
                    {fmtSector(liveSectorSnapshot.s3)}
                  </p>
                </div>
              </div>
              <p className="text-muted-foreground">
                Lap Time:{" "}
                <span
                  className={`font-bold ${
                    liveSectorSnapshot.isLapComplete && sectorData?.pb
                      ? "text-emerald-600"
                      : liveSectorSnapshot.isLapComplete
                        ? "text-foreground"
                        : "text-primary animate-pulse"
                  }`}
                >
                  {fmtSector(liveSectorSnapshot.isLapComplete ? (sectorData?.lapTime ?? null) : liveSectorSnapshot.lapElapsed)}
                </span>
                {!liveSectorSnapshot.isLapComplete && (
                  <span className="ml-1 inline-flex h-1.5 w-1.5 rounded-full bg-primary animate-ping align-middle" />
                )}
              </p>
            </div>
            {lapHistory.length > 0 && (
              <div className="rounded-lg border border-border/75 bg-card overflow-hidden shadow-sm dark:border-border/60 dark:bg-card/90">
                <div className="flex items-center justify-center border-b border-border/70 bg-muted/10 px-2 py-1">
                  <p className="text-center text-[8px] uppercase tracking-widest text-muted-foreground">
                    Last 5 Laps
                  </p>
                </div>
                <div className="max-h-28 overflow-y-auto">
                  <table className="w-full text-[7px] font-mono">
                    <thead className="text-muted-foreground">
                      <tr className="border-b border-border/70">
                        <th className="px-1 py-px text-left">L</th>
                        <th className="px-1 py-px text-right">S1</th>
                        <th className="px-1 py-px text-right">S2</th>
                        <th className="px-1 py-px text-right">S3</th>
                        <th className="px-1 py-px text-right">Lap</th>
                        <th className="px-1 py-px text-right">Age</th>
                      </tr>
                    </thead>
                    <tbody>
                      {lapHistory.map(({ lap, s }) => {
                        const currentLap = standing?.l ?? lap;
                        const currentTyreAge = standing?.tyreLife ?? 0;
                        const inferredTyreAge = Math.max(0, currentTyreAge - (currentLap - lap));
                        return (
                          <tr key={lap} className="border-b border-border/55 last:border-b-0">
                            <td className="px-1 py-px text-muted-foreground">L{lap}</td>
                            <td className={`px-1 py-px text-right ${
                              s.s1_best ? "text-purple-600" : s.pb && s.s1 != null ? "text-emerald-600" : "text-foreground"
                            }`}>
                              {fmtSector(s.s1)}
                            </td>
                            <td className={`px-1 py-px text-right ${
                              s.s2_best ? "text-purple-600" : s.pb && s.s2 != null ? "text-emerald-600" : "text-foreground"
                            }`}>
                              {fmtSector(s.s2)}
                            </td>
                            <td className={`px-1 py-px text-right ${
                              s.s3_best ? "text-purple-600" : s.pb && s.s3 != null ? "text-emerald-600" : "text-foreground"
                            }`}>
                              {fmtSector(s.s3)}
                            </td>
                            <td className={`px-1 py-px text-right ${s.pb ? "text-emerald-600 font-bold" : "text-foreground"}`}>
                              {fmtSector(s.lapTime)}
                            </td>
                            <td className="px-1 py-px text-right text-muted-foreground">L{inferredTyreAge}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
            <div className="rounded-lg border border-border/75 bg-card p-1.5 text-[8px] shadow-sm space-y-1 dark:border-border/60 dark:bg-card/90">
              <p className="text-center text-[8px] uppercase tracking-widest text-muted-foreground">
                Driver Intelligence
              </p>
              <div className="grid grid-cols-2 gap-1">
                <div className="rounded-md border border-border/65 bg-muted/12 px-1.5 py-1 space-y-0.5 dark:border-border/55 dark:bg-muted/22">
                  <p className="text-[7px] text-muted-foreground">Call</p>
                  <p className="font-black text-primary">{decisionIntel.action} · {decisionIntel.paceMode}</p>
                  <p className="text-muted-foreground">Risk {decisionIntel.riskScore} · {decisionIntel.confidence}</p>
                  <p className="text-muted-foreground truncate">{decisionIntel.targetGap}</p>
                </div>
                <div className="rounded-md border border-border/65 bg-muted/12 px-1.5 py-1 space-y-0.5 dark:border-border/55 dark:bg-muted/22">
                  <p className="text-[7px] text-muted-foreground">Tyres</p>
                  <p className="font-bold text-foreground">{tyreInsights?.phase ?? "PRIME"} · {tyreInsights?.cliffRisk ?? "LOW"}</p>
                  <p className="text-muted-foreground">{tyreInsights ? `${tyreInsights.compound} L${tyreInsights.tyreAge} · Stint ${tyreInsights.stint}` : "No tyre data"}</p>
                  <p className="text-muted-foreground">{tyreInsights ? `Wear ${tyreInsights.wearRateSecPerLap >= 0 ? "+" : ""}${tyreInsights.wearRateSecPerLap.toFixed(2)}s/lap` : "—"}</p>
                </div>
                <div className="rounded-md border border-border/65 bg-muted/12 px-1.5 py-1 space-y-0.5 dark:border-border/55 dark:bg-muted/22">
                  <p className="text-[7px] text-muted-foreground">Pit</p>
                  <p className="font-bold text-foreground">{strategyIntel?.pitWindowOpen ? "OPEN" : "WAIT"} · Loss {strategyIntel?.pitLossSec ?? "—"}s</p>
                  <p className="text-muted-foreground">{pitMatrix ? `Now ${pitMatrix.nowDelta >= 0 ? "+" : ""}${pitMatrix.nowDelta}s · +1 ${pitMatrix.plusDelta >= 0 ? "+" : ""}${pitMatrix.plusDelta}s` : "No pit matrix"}</p>
                </div>
                <div
                  className={cn(
                    "rounded-md border px-1.5 py-1 space-y-0.5",
                    trackRcIntel.status === "Red Flag" &&
                      "border-2 border-red-600 bg-red-500/[0.12] ring-1 ring-red-500/35 dark:border-red-500 dark:bg-red-950/35",
                    trackRcIntel.status === "Safety Car" &&
                      "border-2 border-orange-600 bg-orange-500/[0.12] ring-1 ring-orange-500/35 dark:border-orange-500 dark:bg-orange-950/35",
                    (trackRcIntel.status === "VSC" || trackRcIntel.status === "VSC Ending") &&
                      "border-2 border-purple-600 bg-purple-500/[0.12] ring-1 ring-purple-400/35 dark:border-purple-400 dark:bg-purple-950/35",
                    trackRcIntel.status === "Yellow" &&
                      "border-2 border-yellow-700 bg-yellow-400/18 ring-1 ring-yellow-600/35 dark:border-yellow-500 dark:bg-yellow-950/30",
                    trackRcIntel.status === "Green" &&
                      "border-border/65 bg-muted/12 dark:border-border/55 dark:bg-muted/22",
                    !["Green", "Red Flag", "Safety Car", "VSC", "VSC Ending", "Yellow"].includes(trackRcIntel.status) &&
                      "border-amber-600/70 bg-amber-500/12 ring-1 ring-amber-500/35",
                  )}
                >
                  <p
                    className={cn(
                      "text-[7px]",
                      trackRcIntel.status === "Red Flag" && "text-red-800 dark:text-red-300",
                      trackRcIntel.status === "Safety Car" && "text-orange-800 dark:text-orange-300",
                      (trackRcIntel.status === "VSC" || trackRcIntel.status === "VSC Ending") &&
                        "text-purple-800 dark:text-purple-300",
                      trackRcIntel.status === "Yellow" && "text-yellow-900 dark:text-yellow-400",
                      !["Red Flag", "Safety Car", "VSC", "VSC Ending", "Yellow"].includes(trackRcIntel.status) &&
                        "text-muted-foreground",
                    )}
                  >
                    Track / RC
                  </p>
                  <p
                    className={cn(
                      "font-black leading-tight",
                      trackRcIntel.status === "Red Flag" && "text-red-950 dark:text-red-200",
                      trackRcIntel.status === "Safety Car" && "text-orange-950 dark:text-orange-200",
                      (trackRcIntel.status === "VSC" || trackRcIntel.status === "VSC Ending") &&
                        "text-purple-950 dark:text-purple-200",
                      trackRcIntel.status === "Yellow" && "text-yellow-950 dark:text-yellow-200",
                      trackRcIntel.status === "Green" && "text-foreground",
                      !["Green", "Red Flag", "Safety Car", "VSC", "VSC Ending", "Yellow"].includes(trackRcIntel.status) &&
                        "text-foreground",
                    )}
                  >
                    {trackRcIntel.status} · {trackRcIntel.rain} · RC {trackRcIntel.rcPriority}
                  </p>
                  <p
                    className={cn(
                      "truncate",
                      trackRcIntel.status === "Red Flag" && "text-red-900/90 dark:text-red-300/90",
                      trackRcIntel.status === "Safety Car" && "text-orange-900/85 dark:text-orange-300/85",
                      (trackRcIntel.status === "VSC" || trackRcIntel.status === "VSC Ending") &&
                        "text-purple-900/85 dark:text-purple-300/85",
                      trackRcIntel.status === "Yellow" && "text-yellow-950/90 dark:text-yellow-200/90",
                      !["Red Flag", "Safety Car", "VSC", "VSC Ending", "Yellow"].includes(trackRcIntel.status) &&
                        "text-muted-foreground",
                    )}
                  >
                    {trackRcIntel.rcShort}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="col-span-5 flex flex-col overflow-hidden">
          <div className="flex min-h-0 flex-1 flex-col bg-muted/12 px-2 py-2 dark:bg-muted/[0.08]">
            <div className="flex min-h-0 flex-1 flex-col rounded-lg border border-border/65 bg-background/55 p-2 shadow-sm ring-1 ring-inset ring-black/[0.06] dark:border-border/55 dark:bg-card/55 dark:ring-white/[0.10]">
              <div className="mb-2 flex items-center justify-between gap-2 text-[10px]">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5 font-mono">
                    <span className="tracking-wide text-foreground">Race engineer</span>
                    <AIBadge title="Natural-language Q&A with live engineer context" />
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5 font-mono">
                  {selectedDriver ? (
                    <>
                      {hasValidImage(driverInfo?.headshot) && !engineerHeaderHeadshotBroken ? (
                        <img
                          src={driverInfo?.headshot}
                          alt=""
                          className="h-5 w-5 shrink-0 rounded-full object-cover ring-1 ring-border/60"
                          style={
                            driverInfo?.color
                              ? { boxShadow: `0 0 0 2px ${driverInfo.color}` }
                              : undefined
                          }
                          onError={() => setEngineerHeaderHeadshotBroken(true)}
                        />
                      ) : (
                        <div
                          className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-muted/90 text-[7px] font-bold leading-none tracking-tight ring-1 ring-border/55"
                          style={
                            driverInfo?.color
                              ? { color: driverInfo.color, boxShadow: `inset 0 0 0 1px ${driverInfo.color}66` }
                              : undefined
                          }
                          aria-hidden
                        >
                          {selectedDriver}
                        </div>
                      )}
                      <span className="rounded border border-border px-1.5 py-0.5 text-muted-foreground">
                        {selectedDriver}
                      </span>
                    </>
                  ) : (
                    <span className="rounded border border-border px-1.5 py-0.5 text-muted-foreground">N/A</span>
                  )}
                  <span className="rounded border border-primary/40 px-1.5 py-0.5 text-primary">LAP {currentLapForChat}</span>
                </div>
              </div>
              <div className="flex-1 min-h-0">
                {ENGINEER_CHAT_COMING_SOON ? (
                  <div className="flex h-full min-h-0 w-full items-center justify-center rounded-md border border-border/45 bg-muted/10 px-4 py-8 text-center">
                    <div className="max-w-sm space-y-2">
                      <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-primary">Coming soon</p>
                      <p className="text-sm font-semibold text-foreground">AI Race Engineer feature is coming soon</p>
                      <p className="text-xs leading-relaxed text-muted-foreground">
                        Replay, telemetry, and strategy panels stay available while we polish chat.
                      </p>
                    </div>
                  </div>
                ) : (
                  <ChatInterface
                    key={`${raceKey}-${selectedDriver}`}
                    driverCode={selectedDriver}
                    currentLap={currentLapForChat}
                    isRaceLoaded={isRaceLoadedForChat}
                    liveReplaySnapshot={liveReplaySnapshotForChat}
                  />
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
