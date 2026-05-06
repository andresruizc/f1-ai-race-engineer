"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { motion } from "framer-motion";
import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
  AreaChart, Area,
} from "recharts";
import {
  dashboardApi,
  type TelemetryCompareData,
  type TelemetryInsightsData,
} from "@/lib/dashboard-api";
import { getDrivers } from "@/lib/api";
import type { Driver } from "@/lib/types";
import { AIBadge } from "@/components/dashboard/AIBadge";
import { AiFeatureDisabledPanel } from "@/components/dashboard/AiFeatureDisabledPanel";
import { LlmFailureCallout } from "@/components/dashboard/LlmFailureCallout";
import { useAiCapabilities } from "@/lib/ai-capabilities-context";
import { Button } from "@/components/ui/button";
import { ChevronDown, ChevronLeft, ChevronRight, Sparkles } from "lucide-react";

const MAX_DRIVERS = 4;

function hasValidImage(src?: string | null): boolean {
  if (!src) return false;
  const value = src.trim().toLowerCase();
  return value !== "none" && value !== "null" && value !== "nan";
}

/** Full names + codes for Telemetry Coach copy (selected order preserved). */
function formatTelemetryCoachDrivers(selectedCodes: string[], allDrivers: Driver[]): string {
  if (selectedCodes.length === 0) return "";
  return selectedCodes
    .map((code) => {
      const d = allDrivers.find((dr) => dr.code === code);
      return d ? `${d.name} (${code})` : code;
    })
    .join(" · ");
}

function TelemetryDriverFace({
  driver,
  size = 28,
}: {
  driver: Pick<Driver, "code" | "color" | "headshot">;
  size?: number;
}) {
  const [broken, setBroken] = useState(false);
  const showImg = hasValidImage(driver.headshot) && !broken;
  if (!showImg) {
    return (
      <span
        className="flex shrink-0 items-center justify-center rounded-full bg-muted text-[9px] font-black leading-none ring-2 ring-background"
        style={{ width: size, height: size, color: driver.color }}
        aria-hidden
      >
        {driver.code}
      </span>
    );
  }
  return (
    <img
      src={driver.headshot}
      alt=""
      width={size}
      height={size}
      className="shrink-0 rounded-full object-cover ring-2 ring-background"
      style={{ width: size, height: size, border: `2px solid ${driver.color}` }}
      onError={() => setBroken(true)}
    />
  );
}

type TooltipPayloadEntry = {
  name?: string;
  value?: number | string;
  color?: string;
  dataKey?: string | number;
};

/** Sort multi-driver tooltip rows by value (desc) so e.g. faster driver is listed first at this distance. */
function sortTelemetryTooltipPayload(
  payload: readonly TooltipPayloadEntry[],
  dataKeyPrefix: string,
): TooltipPayloadEntry[] {
  const relevant = payload.filter((e) => {
    const k = String(e.dataKey ?? e.name ?? "");
    return k.startsWith(dataKeyPrefix);
  });
  return [...relevant].sort((a, b) => {
    const na = Number(a.value);
    const nb = Number(b.value);
    const fa = Number.isFinite(na);
    const fb = Number.isFinite(nb);
    if (fa && fb && na !== nb) return nb - na;
    if (fa !== fb) return fa ? -1 : 1;
    const ca = String(a.name ?? a.dataKey ?? "");
    const cb = String(b.name ?? b.dataKey ?? "");
    return ca.localeCompare(cb);
  });
}

function TelemetryChartTooltip(props: {
  active?: boolean;
  payload?: readonly TooltipPayloadEntry[];
  label?: number | string;
  dataKeyPrefix: string;
  drivers: Driver[];
  chartKey: string;
  unit?: string;
}) {
  const { active, payload, label, dataKeyPrefix, drivers, chartKey, unit = "" } = props;
  if (!active || !payload?.length) return null;
  const ordered = sortTelemetryTooltipPayload(payload, dataKeyPrefix);
  if (ordered.length === 0) return null;
  const distance = typeof label === "number" ? label : Number(label);
  const distLabel = Number.isFinite(distance) ? `~${Math.round(distance)} m` : "—";

  return (
    <div className="pointer-events-none max-w-[9.5rem] rounded-md border border-border/90 bg-card/95 px-1.5 py-1 text-[10px] shadow-sm ring-1 ring-black/[0.04] backdrop-blur-sm dark:ring-white/[0.06]">
      <p className="mb-0.5 border-b border-border/50 pb-0.5 font-medium tabular-nums text-muted-foreground">
        {distLabel}
      </p>
      <ul className="space-y-0">
        {ordered.map((entry, i) => {
          const name = String(entry.name ?? entry.dataKey ?? "");
          const code = name.replace(dataKeyPrefix, "");
          const d = drivers.find((dr) => dr.code === code);
          const v = entry.value;
          const display =
            chartKey === "gear"
              ? String(v ?? "—")
              : `${Math.round(Number(v))}${unit}`;
          const color = entry.color ?? d?.color ?? "#888";
          const title = d ? `${d.name} · ${d.team}` : code;
          return (
            <li key={`${code}-${i}`} className="flex items-center gap-1 py-px leading-none">
              <span
                className="h-2 w-1 shrink-0 rounded-[1px]"
                style={{ backgroundColor: color }}
                aria-hidden
              />
              <span className="min-w-[1.75rem] shrink-0 font-semibold text-foreground" title={title}>
                {code}
              </span>
              <span className="ml-auto shrink-0 tabular-nums text-muted-foreground">{display}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export default function TelemetryTab({
  raceKey,
  totalLaps,
}: {
  raceKey: string;
  totalLaps: number;
}) {
  const { aiEnabled } = useAiCapabilities();
  const [drivers, setDrivers] = useState<Driver[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [lap, setLap] = useState(1);
  const [data, setData] = useState<TelemetryCompareData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [insights, setInsights] = useState<TelemetryInsightsData | null>(null);
  const [insightsLoading, setInsightsLoading] = useState(false);
  const [insightsError, setInsightsError] = useState("");
  /** Click a driver in the chart legend (below) to fade other traces; null = all visible. */
  const [chartFocusDriver, setChartFocusDriver] = useState<string | null>(null);
  /** Abort in-flight Telemetry Coach LLM request (long-running; avoid stale UI / proxy drops). */
  const insightsAbortRef = useRef<AbortController | null>(null);

  const lapMax = Math.max(1, totalLaps);

  useEffect(() => {
    insightsAbortRef.current?.abort();
    setLap(1);
    setData(null);
    setInsights(null);
    setError("");
    setInsightsError("");
    setChartFocusDriver(null);
  }, [raceKey]);

  useEffect(() => {
    setLap((L) => Math.min(Math.max(1, L), lapMax));
  }, [lapMax]);

  useEffect(() => {
    let cancelled = false;
    getDrivers()
      .then((d) => {
        if (cancelled) return;
        setDrivers(d);
        if (d.length >= 2) setSelected([d[0].code, d[1].code]);
        else if (d.length === 1) setSelected([d[0].code]);
        else setSelected([]);
      })
      .catch((e) => {
        if (!cancelled) console.error(e);
      });
    return () => {
      cancelled = true;
    };
  }, [raceKey]);

  const fetchData = useCallback(() => {
    if (selected.length === 0) return;
    setLoading(true);
    setError("");
    dashboardApi.telemetryCompare(selected, lap)
      .then(setData)
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, [selected, lap]);

  useEffect(() => { fetchData(); }, [fetchData]);

  const fetchInsights = useCallback(() => {
    if (selected.length === 0) return;
    insightsAbortRef.current?.abort();
    const ac = new AbortController();
    insightsAbortRef.current = ac;
    setInsightsLoading(true);
    setInsightsError("");
    dashboardApi.telemetryInsights(selected, lap, { signal: ac.signal })
      .then(setInsights)
      .catch((e: unknown) => {
        if (e instanceof Error && e.name === "AbortError") return;
        setInsights(null);
        const msg = e instanceof Error ? e.message : String(e);
        setInsightsError(msg);
      })
      .finally(() => {
        if (insightsAbortRef.current === ac) {
          insightsAbortRef.current = null;
        }
        setInsightsLoading(false);
      });
  }, [selected, lap]);

  useEffect(() => {
    insightsAbortRef.current?.abort();
    setInsights(null);
    setInsightsError("");
  }, [selected, lap]);

  useEffect(() => {
    return () => {
      insightsAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (chartFocusDriver && !selected.includes(chartFocusDriver)) {
      setChartFocusDriver(null);
    }
  }, [selected, chartFocusDriver]);

  const toggleDriver = (code: string) => {
    setSelected((prev) => {
      if (prev.includes(code)) return prev.filter((d) => d !== code);
      if (prev.length >= MAX_DRIVERS) return prev;
      return [...prev, code];
    });
  };

  const traceEntries = data ? Object.entries(data.traces) : [];

  const chartEmphasisCode = (() => {
    if (!data || selected.length < 2) return null;
    const codes = new Set(Object.keys(data.traces));
    if (
      chartFocusDriver &&
      selected.includes(chartFocusDriver) &&
      codes.has(chartFocusDriver)
    ) {
      return chartFocusDriver;
    }
    return null;
  })();

  const traceStrokeOpacity = (code: string) =>
    !chartEmphasisCode || chartEmphasisCode === code ? 1 : 0.14;
  const traceFillOpacity = (code: string) =>
    !chartEmphasisCode || chartEmphasisCode === code ? 1 : 0.12;
  const traceStrokeWidth = (code: string, base: number) =>
    !chartEmphasisCode || chartEmphasisCode === code ? base + 0.6 : base;

  const mergedData = (() => {
    if (!data) return [];
    const firstTrace = traceEntries[0]?.[1]?.points;
    if (!firstTrace) return [];
    return firstTrace.map((pt, i) => {
      const row: Record<string, unknown> = { distance: pt.distance };
      for (const [drv, trace] of traceEntries) {
        const p = trace.points[i];
        if (p) {
          const rawBrake = Number(p.brake ?? 0);
          const brakePct = Number.isFinite(rawBrake)
            ? (rawBrake <= 1 ? rawBrake * 100 : rawBrake)
            : 0;
          row[`speed_${drv}`] = p.speed;
          row[`throttle_${drv}`] = p.throttle;
          row[`brake_${drv}`] = brakePct;
          row[`gear_${drv}`] = p.ngear;
        }
      }
      return row;
    });
  })();

  const charts: { key: string; label: string; prefix: string; domain?: [number, number]; unit?: string }[] = [
    { key: "speed", label: "Speed (km/h)", prefix: "speed_", unit: " km/h" },
    { key: "throttle", label: "Throttle (%)", prefix: "throttle_", domain: [0, 100], unit: "%" },
    { key: "brake", label: "Brake", prefix: "brake_", domain: [0, 100], unit: "%" },
    { key: "gear", label: "Gear", prefix: "gear_", domain: [0, 8] },
  ];

  const normalizeSegmentLabel = (label: string, driverCode: string): string => {
    const escaped = driverCode.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const withoutDriverPrefix = label.replace(new RegExp(`^${escaped}\\s+`, "i"), "");
    return withoutDriverPrefix.trim();
  };

  const parsePatternSegments = (pattern: string, driverCode: string): Array<{ label: string; text: string }> => {
    return pattern
      .split("|")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const idx = part.indexOf(":");
        if (idx <= 0) return { label: "", text: part };
        return {
          label: normalizeSegmentLabel(part.slice(0, idx).trim(), driverCode),
          text: part.slice(idx + 1).trim(),
        };
      });
  };

  return (
    <div className="space-y-6">
      {/* Controls */}
      <div className="space-y-2">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
          <label className="text-sm font-medium shrink-0">
            Select drivers <span className="text-muted-foreground">(max {MAX_DRIVERS})</span>
          </label>
          <div className="flex w-full min-w-0 items-center gap-1.5 sm:max-w-[min(100%,220px)] sm:shrink-0">
            <span className="hidden text-xs font-medium text-muted-foreground sm:inline">Lap</span>
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="h-7 w-7 shrink-0"
              aria-label="Previous lap"
              disabled={lap <= 1}
              onClick={() => setLap((L) => Math.max(1, L - 1))}
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </Button>
            <input
              type="range"
              min={1}
              max={lapMax}
              value={lap}
              aria-label={`Lap ${lap} of ${lapMax}`}
              onChange={(e) => setLap(Number(e.target.value))}
              className="h-1.5 w-full min-w-0 flex-1 cursor-pointer appearance-none rounded-full bg-muted accent-primary"
            />
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="h-7 w-7 shrink-0"
              aria-label="Next lap"
              disabled={lap >= lapMax}
              onClick={() => setLap((L) => Math.min(lapMax, L + 1))}
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </Button>
            <span className="w-11 shrink-0 text-right text-[11px] font-bold tabular-nums text-foreground sm:w-[3.25rem]">
              {lap}/{lapMax}
            </span>
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {drivers.map((d) => {
            const isActive = selected.includes(d.code);
            return (
              <button
                key={d.code}
                type="button"
                onClick={() => toggleDriver(d.code)}
                disabled={!isActive && selected.length >= MAX_DRIVERS}
                title={`${d.name} · ${d.team}`}
                className={`inline-flex items-center gap-1 rounded-full py-0.5 pl-0.5 pr-2 text-[10px] font-bold ring-1 transition-all disabled:opacity-30 ${
                  isActive
                    ? "ring-border/70 shadow-sm"
                    : "ring-border/40 bg-muted/40 text-muted-foreground hover:bg-muted/70"
                }`}
                style={
                  isActive
                    ? { backgroundColor: d.color + "18", color: d.color }
                    : undefined
                }
              >
                <TelemetryDriverFace driver={d} size={20} />
                <span className="tabular-nums">{d.code}</span>
              </button>
            );
          })}
        </div>
      </div>

      {error && <div className="text-red-500 text-sm bg-red-500/10 rounded-lg p-3">{error}</div>}

      {/* AI telemetry coach */}
      <div className="space-y-3 rounded-lg border border-border/55 bg-muted/[0.09] p-4 shadow-sm ring-1 ring-inset ring-black/[0.04] dark:bg-muted/12 dark:ring-white/[0.06]">
        {aiEnabled === true ? (
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <AIBadge title="Comparison ideas from lap telemetry only (speed, throttle, brake, gear)" />
              <p className="text-xs font-semibold uppercase tracking-wide text-foreground">
                Telemetry Coach
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="shrink-0 gap-1.5"
              disabled={
                selected.length === 0 || !data || insightsLoading || loading
              }
              onClick={() => fetchInsights()}
            >
              {insightsLoading ? (
                <>
                  <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
                  Generating…
                </>
              ) : (
                <>
                  <Sparkles className="h-3.5 w-3.5" aria-hidden />
                  Generate telemetry insights with AI
                </>
              )}
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <AIBadge title="Comparison ideas from lap telemetry only (speed, throttle, brake, gear)" />
            <p className="text-xs font-semibold uppercase tracking-wide text-foreground">
              Telemetry Coach
            </p>
          </div>
        )}
        {aiEnabled === false ? (
          <AiFeatureDisabledPanel variant="embedded" featureLabel="Telemetry Coach" />
        ) : aiEnabled === null ? (
          <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
            <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
            Checking AI configuration…
          </div>
        ) : (
        <>
        {selected.length === 0 && (
          <p className="text-[11px] text-muted-foreground">
            Select at least one driver above to enable generation.
          </p>
        )}
        {insightsError && (
          <LlmFailureCallout title="Telemetry insights unavailable">
            <p className="whitespace-pre-wrap">{insightsError}</p>
          </LlmFailureCallout>
        )}
        {insightsLoading && (
          <div className="space-y-3 animate-pulse rounded-lg border border-border/60 bg-card/40 p-3 shadow-sm ring-1 ring-inset ring-black/[0.04] dark:border-border/50 dark:bg-card/30 dark:ring-white/[0.06]">
            <div className="flex flex-wrap items-center gap-2">
              <div className="h-2.5 w-2.5 rounded-full bg-primary/80" />
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-foreground">AI is building telemetry insights</p>
                {selected.length > 0 && (
                  <p className="mt-0.5 text-[10px] leading-snug text-muted-foreground">
                    {formatTelemetryCoachDrivers(selected, drivers)} · Lap {lap}
                  </p>
                )}
              </div>
              <div className="ml-auto flex shrink-0 items-center gap-1">
                <span className="h-1.5 w-1.5 rounded-full bg-primary/60" />
                <span className="h-1.5 w-1.5 rounded-full bg-primary/40" />
                <span className="h-1.5 w-1.5 rounded-full bg-primary/25" />
              </div>
            </div>
            <div className="grid gap-1.5 text-[11px] text-muted-foreground sm:grid-cols-3">
              <div className="rounded-md border border-border/55 bg-background/60 px-2 py-1 ring-1 ring-inset ring-black/[0.03] dark:bg-card/40 dark:ring-white/[0.05]">
                Collecting lap telemetry...
              </div>
              <div className="rounded-md border border-border/55 bg-background/60 px-2 py-1 ring-1 ring-inset ring-black/[0.03] dark:bg-card/40 dark:ring-white/[0.05]">
                Comparing driver patterns...
              </div>
              <div className="rounded-md border border-border/55 bg-background/60 px-2 py-1 ring-1 ring-inset ring-black/[0.03] dark:bg-card/40 dark:ring-white/[0.05]">
                Drafting coaching takeaways...
              </div>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="space-y-2 rounded-lg border border-border/55 bg-muted/20 p-2 ring-1 ring-inset ring-black/[0.03] dark:bg-muted/15 dark:ring-white/[0.05]">
                <div className="h-2.5 w-20 rounded bg-muted" />
                <div className="h-2 w-full rounded bg-muted/80" />
                <div className="h-2 w-5/6 rounded bg-muted/80" />
                <div className="h-2 w-2/3 rounded bg-muted/80" />
              </div>
              <div className="space-y-2 rounded-lg border border-border/55 bg-muted/20 p-2 ring-1 ring-inset ring-black/[0.03] dark:bg-muted/15 dark:ring-white/[0.05]">
                <div className="h-2.5 w-20 rounded bg-muted" />
                <div className="h-2 w-full rounded bg-muted/80" />
                <div className="h-2 w-4/5 rounded bg-muted/80" />
                <div className="h-2 w-3/4 rounded bg-muted/80" />
              </div>
            </div>
          </div>
        )}
        {!insightsLoading && !insights && selected.length > 0 && data && (
          <p className="rounded-md border border-dashed border-border/70 bg-muted/20 px-3 py-2 text-center text-[11px] leading-relaxed text-muted-foreground">
            <span className="font-medium text-foreground">
              {formatTelemetryCoachDrivers(selected, drivers)}
            </span>
            <span> · lap {lap} — no summary yet, tap Generate.</span>
          </p>
        )}
        {!insightsLoading && !insightsError && insights && (
          <div className="space-y-3 rounded-lg border border-border/65 bg-card/50 p-3 shadow-sm ring-1 ring-inset ring-black/[0.04] dark:border-border/55 dark:bg-card/40 dark:ring-white/[0.07]">
            <div className="rounded-lg border border-border/70 border-l-[3px] border-l-primary bg-card/95 px-3 py-2 shadow-sm dark:border-border/55 dark:bg-card/85">
              <p className="text-xs font-semibold leading-snug text-foreground">{insights.headline}</p>
            </div>
            <div>
              <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Comparison Ideas</p>
              <ul className="space-y-1">
                {insights.comparison_ideas.map((idea, idx) => (
                  <li key={`${idea}-${idx}`} className="text-xs text-foreground">- {idea}</li>
                ))}
              </ul>
            </div>
            <div>
              <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Driver Patterns</p>
              <div className="grid items-start gap-2 sm:grid-cols-2">
                {Object.entries(insights.driver_patterns).map(([driverCode, pattern]) => {
                  const segments = parsePatternSegments(pattern, driverCode);
                  const d = drivers.find((dr) => dr.code === driverCode);
                  return (
                  <details
                    key={driverCode}
                    className="group rounded-lg border border-border/45 bg-muted/10 px-3 py-2 dark:border-border/40 dark:bg-muted/[0.08]"
                  >
                    <summary className="flex cursor-pointer list-none items-center justify-between gap-2 [&::-webkit-details-marker]:hidden">
                      <span className="flex min-w-0 items-center gap-2">
                        {d ? (
                          <>
                            <TelemetryDriverFace driver={d} size={24} />
                            <span className="min-w-0 text-left">
                              <span className="block text-[10px] font-black uppercase tracking-wider text-primary">
                                {driverCode}
                              </span>
                              <span className="block truncate text-[10px] text-muted-foreground">
                                {d.name} · {d.team}
                              </span>
                            </span>
                          </>
                        ) : (
                          <p className="text-[10px] font-black uppercase tracking-wider text-primary">
                            {driverCode}
                          </p>
                        )}
                      </span>
                      <ChevronDown
                        className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-180"
                        aria-hidden
                      />
                    </summary>
                    {segments.length > 0 ? (
                    <ul className="mt-2 max-h-48 divide-y divide-border/35 overflow-y-auto border-t border-border/30 pt-2">
                      {segments.map((segment, idx) => (
                        <li
                          key={`${driverCode}-${segment.label}-${idx}`}
                          className="py-2.5 text-xs leading-relaxed first:pt-0 last:pb-0"
                        >
                          {segment.label ? (
                            <>
                              <p className="font-semibold text-foreground">{segment.label}</p>
                              <p className="mt-0.5 text-muted-foreground">{segment.text}</p>
                            </>
                          ) : (
                            <p className="text-foreground">{segment.text}</p>
                          )}
                        </li>
                      ))}
                    </ul>
                    ) : (
                    <p className="mt-2 border-t border-border/30 pt-2 text-xs leading-relaxed text-muted-foreground">
                      {pattern.trim() || "No pattern text for this driver."}
                    </p>
                    )}
                  </details>
                  );
                })}
              </div>
            </div>
          </div>
        )}
        </>
        )}
      </div>

      {loading ? (
        <div className="flex h-44 items-center justify-center text-sm text-muted-foreground">
          <div className="mr-3 h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          Loading telemetry...
        </div>
      ) : mergedData.length > 0 ? (
        <div className="space-y-3">
          {data && selected.filter((c) => data.traces[c]).length > 1 && (
            <div className="rounded-lg border border-border/60 bg-muted/[0.06] px-3 py-2.5 dark:bg-muted/[0.08]">
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                  Chart lines
                </p>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-[11px]"
                  disabled={!chartFocusDriver}
                  onClick={() => setChartFocusDriver(null)}
                >
                  Show all
                </Button>
              </div>
              <p className="mb-2 text-[10px] leading-snug text-muted-foreground">
                Click a driver to fade the others on every chart below. Click the same driver again, or Show all, to reset.
              </p>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Highlight driver on charts">
                {selected
                  .filter((code) => data.traces[code])
                  .map((code) => {
                    const d = drivers.find((dr) => dr.code === code);
                    const trace = data.traces[code];
                    const isFocused = chartFocusDriver === code;
                    return (
                      <button
                        key={code}
                        type="button"
                        onClick={() =>
                          setChartFocusDriver((f) => (f === code ? null : code))
                        }
                        title={d ? `${d.name} · ${d.team}` : code}
                        aria-pressed={isFocused}
                        className={`inline-flex items-center gap-1.5 rounded-full py-0.5 pl-0.5 pr-2.5 text-[10px] font-bold ring-1 transition-all ${
                          isFocused
                            ? "ring-primary ring-offset-1 ring-offset-background shadow-sm"
                            : "ring-border/55 hover:bg-muted/50"
                        }`}
                        style={
                          d
                            ? {
                                backgroundColor: d.color + (isFocused ? "28" : "14"),
                                color: d.color,
                              }
                            : { backgroundColor: trace.color + "14", color: trace.color }
                        }
                      >
                        {d ? (
                          <TelemetryDriverFace driver={d} size={22} />
                        ) : (
                          <span
                            className="flex size-[22px] shrink-0 items-center justify-center rounded-full bg-muted text-[9px] font-black"
                            style={{ color: trace.color }}
                          >
                            {code}
                          </span>
                        )}
                        <span
                          className="h-2 w-3 shrink-0 rounded-sm"
                          style={{ backgroundColor: trace.color }}
                          aria-hidden
                        />
                        <span className="tabular-nums">{code}</span>
                      </button>
                    );
                  })}
              </div>
            </div>
          )}
          {charts.map((chart, ci) => (
            <motion.div
              key={chart.key}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: ci * 0.08 }}
              className="rounded-xl border border-border bg-card p-3"
              style={{ height: chart.key === "speed" ? 200 : 148 }}
            >
              <p className="mb-1 text-[11px] font-medium text-muted-foreground">{chart.label}</p>
              <ResponsiveContainer width="100%" height="92%">
                {chart.key === "speed" ? (
                  <AreaChart data={mergedData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                    <XAxis
                      dataKey="distance"
                      stroke="hsl(var(--muted-foreground))"
                      fontSize={10}
                      tickFormatter={(v: number) => `${Math.round(v)}m`}
                    />
                    <YAxis stroke="hsl(var(--muted-foreground))" fontSize={10} />
                    <Tooltip
                      wrapperStyle={{ padding: 0, margin: 0, outline: "none" }}
                      content={(tipProps) => (
                        <TelemetryChartTooltip
                          {...tipProps}
                          dataKeyPrefix="speed_"
                          drivers={drivers}
                          chartKey="speed"
                          unit=" km/h"
                        />
                      )}
                    />
                    {traceEntries.map(([drv, trace]) => (
                      <Area
                        key={drv}
                        type="monotone"
                        dataKey={`speed_${drv}`}
                        stroke={trace.color}
                        fill={trace.color + "15"}
                        strokeWidth={traceStrokeWidth(drv, 1.8)}
                        strokeOpacity={traceStrokeOpacity(drv)}
                        fillOpacity={traceFillOpacity(drv)}
                        dot={false}
                        name={`speed_${drv}`}
                        isAnimationActive={false}
                      />
                    ))}
                  </AreaChart>
                ) : (
                  <LineChart data={mergedData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                    <XAxis dataKey="distance" hide />
                    <YAxis
                      stroke="hsl(var(--muted-foreground))"
                      fontSize={10}
                      domain={chart.domain}
                      {...(chart.key === "gear" ? { ticks: [1, 2, 3, 4, 5, 6, 7, 8] } : {})}
                    />
                    <Tooltip
                      wrapperStyle={{ padding: 0, margin: 0, outline: "none" }}
                      content={(tipProps) => (
                        <TelemetryChartTooltip
                          {...tipProps}
                          dataKeyPrefix={chart.prefix}
                          drivers={drivers}
                          chartKey={chart.key}
                          unit={chart.unit}
                        />
                      )}
                    />
                    {traceEntries.map(([drv, trace]) => (
                      <Line
                        key={drv}
                        type={chart.key === "gear" ? "stepAfter" : "monotone"}
                        dataKey={`${chart.prefix}${drv}`}
                        stroke={trace.color}
                        strokeWidth={traceStrokeWidth(drv, 1.5)}
                        strokeOpacity={traceStrokeOpacity(drv)}
                        dot={false}
                        name={`${chart.prefix}${drv}`}
                        isAnimationActive={false}
                      />
                    ))}
                  </LineChart>
                )}
              </ResponsiveContainer>
            </motion.div>
          ))}
        </div>
      ) : (
        <div className="text-center text-muted-foreground py-12">
          Select at least one driver and a lap to see telemetry
        </div>
      )}
    </div>
  );
}
