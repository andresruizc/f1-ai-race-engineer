"use client";

import { useEffect, useMemo, useState } from "react";
import { motion } from "framer-motion";
import { DashboardPanelError } from "@/components/dashboard/DashboardPanelError";
import { cn } from "@/lib/utils";
import { dashboardApi, type QualifyingData, type QualifyingRow } from "@/lib/dashboard-api";

function hasValidImage(src?: string | null): boolean {
  if (!src) return false;
  const value = src.trim().toLowerCase();
  return value !== "none" && value !== "null" && value !== "nan";
}

function formatGap(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return "—";
  if (seconds === 0) return "—";
  const sign = seconds > 0 ? "+" : "";
  return `${sign}${seconds.toFixed(3)}s`;
}

function formatSectorSeconds(s: number | null | undefined): string {
  if (s == null || !Number.isFinite(s)) return "—";
  return `${s.toFixed(3)}s`;
}

/** How many qualifying segments this driver completed (1 = out after Q1, 3 = reached Q3). */
function segmentsCompleted(row: QualifyingRow): 0 | 1 | 2 | 3 {
  if (row.q1 === "DNS" || row.q2 === "DNS" || row.q3 === "DNS") return 0;
  if (row.q1 === "—" && row.q2 === "—") return 0;
  if (row.q2 === "OUT") return 1;
  if (row.q3 === "OUT") return 2;
  return 3;
}

function stageProgressTitle(n: 0 | 1 | 2 | 3): string {
  if (n === 0) return "Did not set a qualifying time";
  if (n === 1) return "Eliminated after Q1 — did not take part in Q2 or Q3";
  if (n === 2) return "Eliminated after Q2 — did not take part in Q3";
  return "Reached Q3 — competed in all three segments";
}

const STAGE_LABELS = ["Q1", "Q2", "Q3"] as const;

/** Mini Q1 / Q2 / Q3 pills: filled through last segment reached. */
function StageProgressPills({ row }: { row: QualifyingRow }) {
  const n = segmentsCompleted(row);
  if (n === 0) {
    return (
      <div className="flex items-center justify-center" title={stageProgressTitle(0)}>
        <span className="text-muted-foreground tabular-nums text-xs">—</span>
      </div>
    );
  }
  return (
    <div
      className="flex items-center justify-center gap-0.5"
      title={stageProgressTitle(n)}
    >
      {STAGE_LABELS.map((label, i) => {
        const seg = i + 1;
        const reached = seg <= n;
        return (
          <span
            key={label}
            className={cn(
              "min-w-[1.5rem] rounded px-0.5 py-1 text-center text-[9px] font-bold uppercase leading-none tracking-tight transition-colors sm:min-w-[1.65rem] sm:text-[10px]",
              reached
                ? "bg-primary text-primary-foreground shadow-sm ring-1 ring-primary/30"
                : "border border-dashed border-muted-foreground/35 bg-muted/25 text-muted-foreground/80",
            )}
          >
            {label}
          </span>
        );
      })}
    </div>
  );
}

const QUALIFYING_STATUS_BADGE = new Set(["OUT", "DNS", "DNF", "DSQ"]);

/** Lap time or a compact badge for OUT / DNS / etc. */
function QualifyingTimeCell({ value, segment }: { value: string; segment: "Q1" | "Q2" | "Q3" }) {
  if (value === "OUT") {
    return (
      <span
        className="inline-flex items-center justify-center rounded-md border border-amber-500/40 bg-amber-500/[0.12] px-1.5 py-1 text-[10px] font-bold uppercase tracking-wide text-amber-900 dark:text-amber-200"
        title={`Did not run ${segment} — eliminated in the previous segment`}
      >
        OUT
      </span>
    );
  }
  if (QUALIFYING_STATUS_BADGE.has(value) && value !== "OUT") {
    return (
      <span
        className="inline-flex items-center justify-center rounded-md border border-border/70 bg-muted/50 px-1.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground"
        title="Session status"
      >
        {value}
      </span>
    );
  }
  return <span className="font-mono text-xs tabular-nums">{value}</span>;
}

function formatVsCut(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return "—";
  const sign = seconds > 0 ? "+" : "";
  return `${sign}${seconds.toFixed(3)}s`;
}

export default function QualifyingTab({ raceKey }: { raceKey: string }) {
  const [data, setData] = useState<QualifyingData | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);

  const cutByDriver = useMemo(() => {
    if (!data?.knockout) return new Map<string, number | null>();
    const m = new Map<string, number | null>();
    for (const d of data.knockout.q1) {
      m.set(d.driver, d.gap_to_cut_seconds ?? null);
    }
    for (const d of data.knockout.q2) {
      m.set(d.driver, d.gap_to_cut_seconds ?? null);
    }
    return m;
  }, [data]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setErr(null);
    dashboardApi
      .qualifying()
      .then((d) => {
        if (!cancelled) {
          setData(d);
          setErr(null);
        }
      })
      .catch((e) => {
        if (!cancelled) {
          setData(null);
          setErr(e instanceof Error ? e.message : "Failed to load qualifying");
          console.error(e);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [raceKey, retryCount]);

  if (loading) {
    return (
      <div className="flex min-h-[min(22rem,50vh)] w-full items-center justify-center rounded-lg bg-muted/5 text-muted-foreground ring-1 ring-inset ring-border/30">
        <div
          className="flex flex-col items-center justify-center gap-4 px-4 py-12"
          role="status"
          aria-live="polite"
          aria-busy="true"
        >
          <div className="h-10 w-10 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          <div className="space-y-1 text-center">
            <p className="text-sm font-semibold text-foreground">Loading qualifying session...</p>
            <p className="mx-auto max-w-xs text-xs leading-relaxed text-muted-foreground">
              Fetching Q1, Q2, and Q3 timing from FastF1 - this usually takes a few seconds.
            </p>
          </div>
        </div>
      </div>
    );
  }
  if (err) {
    return (
      <DashboardPanelError variant="centered" message={err} onRetry={() => setRetryCount((c) => c + 1)} />
    );
  }
  if (!data) {
    return (
      <div className="flex min-h-[min(14rem,35vh)] w-full items-center justify-center rounded-lg bg-muted/5 text-muted-foreground text-sm ring-1 ring-inset ring-border/30 px-4 py-8">
        No qualifying data.
      </div>
    );
  }
  if (data.error) {
    return <div className="text-amber-600 dark:text-amber-400 text-sm">{data.error}</div>;
  }

  const pole = data.pole;
  const poleRow = pole ? data.rows.find((r) => r.driver === pole.driver) : undefined;
  const poleRowColor = poleRow?.color;

  return (
    <div className="space-y-6">
      {pole && (
        <motion.div
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          className="overflow-hidden rounded-xl border border-primary/20 bg-gradient-to-br from-primary/[0.08] via-background to-background p-5 shadow-sm dark:from-primary/[0.12] dark:via-background"
        >
          <div className="flex flex-col gap-5 lg:flex-row lg:items-stretch lg:justify-between lg:gap-8">
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-primary">Pole position</p>
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">
                {poleRow && hasValidImage(poleRow.headshot) ? (
                  <img
                    src={poleRow.headshot}
                    alt={pole.driver}
                    className="h-10 w-10 shrink-0 rounded-full object-cover bg-muted sm:h-11 sm:w-11"
                    style={{ border: poleRowColor ? `2px solid ${poleRowColor}` : undefined }}
                    onError={(e) => {
                      (e.target as HTMLImageElement).style.display = "none";
                    }}
                  />
                ) : null}
                <span
                  className="text-2xl font-black tracking-tight sm:text-[1.75rem]"
                  style={{ color: poleRowColor }}
                >
                  {pole.driver}
                </span>
                <span className="font-mono text-xl font-bold tabular-nums tracking-tight text-foreground sm:text-2xl">
                  {pole.lap_time_formatted}
                </span>
              </div>
              <p className="mt-2 text-xs text-muted-foreground">Fastest lap of qualifying (pole time).</p>
            </div>

            <div className="flex flex-col justify-center gap-3 border-t border-border/50 pt-4 lg:border-l lg:border-t-0 lg:pl-8 lg:pt-0">
              <p className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Sectors</p>
              <div className="grid grid-cols-3 gap-3 sm:gap-6">
                {(
                  [
                    ["S1", pole.sector1_seconds],
                    ["S2", pole.sector2_seconds],
                    ["S3", pole.sector3_seconds],
                  ] as const
                ).map(([label, sec]) => (
                  <div key={label} className="text-center lg:text-left">
                    <div className="text-[10px] font-medium text-muted-foreground">{label}</div>
                    <div className="font-mono text-sm font-semibold tabular-nums text-foreground">
                      {formatSectorSeconds(sec)}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </motion.div>
      )}

      <div className="rounded-lg border border-border overflow-hidden">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-muted/50 text-muted-foreground">
              <th className="p-2 text-left w-11">Pos</th>
              <th className="p-2 text-left">Driver</th>
              <th className="p-2 text-left">Team</th>
              <th
                className="p-2 text-center w-[6.25rem] text-[10px] font-semibold uppercase tracking-wide sm:w-[6.75rem]"
                title="Qualifying progression: solid pills are segments this driver ran (Q1, Q2, Q3); dashed = did not reach. Matches lap times in the columns to the right."
              >
                Stint
              </th>
              <th className="p-2 text-center font-mono text-xs">Q1</th>
              <th className="p-2 text-center font-mono text-xs">Q2</th>
              <th className="p-2 text-center font-mono text-xs">Q3</th>
              <th className="p-2 text-right font-mono text-xs">Gap</th>
              <th className="p-2 text-right font-mono text-xs" title="Gap to session cut (knocked drivers only)">
                vs cut
              </th>
              <th className="p-2 text-center w-14">Grid</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((r, i) => {
              const gap = formatGap(r.gap_to_pole_seconds);
              const cutGap = cutByDriver.get(r.driver);
              const showCut = cutGap != null && Number.isFinite(cutGap);
              const gridNote =
                r.race_grid_position != null && r.position != null && r.race_grid_position !== r.position
                  ? `Race grid ${r.race_grid_position} (penalties / reorder)`
                  : undefined;
              return (
                <motion.tr
                  key={r.driver}
                  initial={{ opacity: 0, x: -6 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ delay: i * 0.02 }}
                  className="border-t border-border/50 hover:bg-muted/30 transition-colors"
                  title={gridNote}
                >
                  <td className="p-2 font-bold tabular-nums">{r.position ?? "—"}</td>
                  <td className="p-2">
                    <div className="flex items-center gap-2">
                      {hasValidImage(r.headshot) && (
                        <img
                          src={r.headshot}
                          alt={r.driver}
                          className="w-6 h-6 rounded-full object-cover bg-muted shrink-0"
                          style={{ border: `1.5px solid ${r.color}` }}
                          onError={(e) => {
                            (e.target as HTMLImageElement).style.display = "none";
                          }}
                        />
                      )}
                      <div>
                        <span className="font-semibold" style={{ color: r.color }}>
                          {r.driver}
                        </span>
                        <span className="text-xs text-muted-foreground ml-1.5">{r.name}</span>
                      </div>
                    </div>
                  </td>
                  <td className="p-2 text-muted-foreground">{r.team}</td>
                  <td className="p-2">
                    <StageProgressPills row={r} />
                  </td>
                  <td className="p-2 text-center align-middle">
                    <QualifyingTimeCell value={r.q1} segment="Q1" />
                  </td>
                  <td className="p-2 text-center align-middle">
                    <QualifyingTimeCell value={r.q2} segment="Q2" />
                  </td>
                  <td className="p-2 text-center align-middle">
                    <QualifyingTimeCell value={r.q3} segment="Q3" />
                  </td>
                  <td className="p-2 text-right font-mono text-xs tabular-nums text-muted-foreground">{gap}</td>
                  <td
                    className={cn(
                      "p-2 text-right font-mono text-xs tabular-nums text-muted-foreground",
                      showCut && (cutGap as number) > 0 && "text-amber-700 dark:text-amber-400",
                    )}
                    title={showCut ? "Gap to approximate session cut time" : undefined}
                  >
                    {showCut ? formatVsCut(cutGap as number) : "—"}
                  </td>
                  <td className="p-2 text-center tabular-nums text-xs">
                    {r.race_grid_position != null ? (
                      <span
                        className={
                          r.position != null && r.race_grid_position !== r.position
                            ? "text-amber-700 dark:text-amber-400 font-semibold"
                            : ""
                        }
                      >
                        {r.race_grid_position}
                      </span>
                    ) : (
                      "—"
                    )}
                  </td>
                </motion.tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
