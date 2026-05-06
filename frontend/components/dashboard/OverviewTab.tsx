"use client";

import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { Trophy } from "lucide-react";
import { dashboardApi, type OverviewData } from "@/lib/dashboard-api";
import { cn } from "@/lib/utils";

function hasValidImage(src?: string | null): boolean {
  if (!src) return false;
  const value = src.trim().toLowerCase();
  return value !== "none" && value !== "null" && value !== "nan";
}

/** True for DNFs / DNS / DSQ / not classified — not “lapped” or extra-laps classifications. */
const PODIUM_ORDER: (1 | 2 | 3)[] = [2, 1, 3];

const PLACE_ACCENT: Record<
  1 | 2 | 3,
  { pedestal: string; rim: string; positionBadge: string; ordinal: string }
> = {
  1: {
    pedestal:
      "from-amber-500/[0.18] via-amber-500/[0.06] to-card dark:from-amber-500/25 dark:via-amber-950/20 dark:to-card",
    rim: "border-amber-400/90 shadow-[0_-10px_28px_-10px_rgba(245,158,11,0.35)] dark:shadow-[0_-10px_28px_-10px_rgba(245,158,11,0.22)]",
    positionBadge:
      "bg-amber-500/20 text-amber-950 ring-1 ring-amber-400/60 dark:bg-amber-400/15 dark:text-amber-100 dark:ring-amber-400/40",
    ordinal: "text-amber-700/90 dark:text-amber-300/90",
  },
  2: {
    pedestal:
      "from-slate-400/[0.14] via-slate-400/[0.05] to-card dark:from-slate-400/20 dark:via-slate-950/25 dark:to-card",
    rim: "border-slate-400/80 shadow-[0_-8px_24px_-12px_rgba(148,163,184,0.3)] dark:shadow-[0_-8px_24px_-12px_rgba(148,163,184,0.18)]",
    positionBadge:
      "bg-slate-400/15 text-slate-900 ring-1 ring-slate-400/50 dark:bg-slate-400/10 dark:text-slate-100 dark:ring-slate-400/35",
    ordinal: "text-slate-600 dark:text-slate-400",
  },
  3: {
    pedestal:
      "from-orange-800/[0.16] via-orange-900/[0.06] to-card dark:from-orange-900/30 dark:via-orange-950/25 dark:to-card",
    rim: "border-orange-700/85 shadow-[0_-8px_24px_-12px_rgba(154,52,18,0.26)] dark:shadow-[0_-8px_24px_-12px_rgba(234,88,12,0.16)]",
    positionBadge:
      "bg-orange-800/15 text-orange-950 ring-1 ring-orange-700/45 dark:bg-orange-950/40 dark:text-orange-100 dark:ring-orange-600/35",
    ordinal: "text-orange-800 dark:text-orange-400/90",
  },
};

const PEDESTAL_HEIGHT: Record<1 | 2 | 3, string> = {
  1: "min-h-[6.75rem] md:min-h-[8rem]",
  2: "min-h-[5.25rem] md:min-h-[6.25rem]",
  3: "min-h-[4.125rem] md:min-h-[5.25rem]",
};

/** Matches backend / F1 timing: normal finishes and provisional blank status. */
function isNormalRaceFinishStatus(status: string | undefined | null): boolean {
  const s = (status ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  if (!s) return true;
  if (s === "finished") return true;
  if (s.startsWith("+") && s.includes("lap")) return true;
  return false;
}

function isRetirementClassStatus(status: string): boolean {
  const s = status.toLowerCase();
  return (
    s.includes("retired")
    || s.includes("did not start")
    || s.includes("not classified")
    || s.includes("disqualif")
    || s.includes("withdrawn")
    || /\bdns\b/.test(s)
    || s.includes("engine")
    || s.includes("collision")
    || s.includes("accident")
    || s.includes("hydraul")
    || s.includes("electrical")
    || s.includes("wheel")
    || s.includes("damage")
    || s.includes("oil leak")
    || s.includes("fuel")
    || s.includes("brakes")
    || s.includes("suspension")
    || s.includes("gearbox")
    || s.includes("drivetrain")
    || s.includes("power unit")
    || s.includes("puncture")
    || s.includes("tyre")
    || s.includes("tire")
    || s.includes("spun off")
    || s.includes("clutch")
    || s.includes("overheating")
    || s.includes("water pressure")
    || s.includes("oil pressure")
  );
}

export default function OverviewTab({ raceKey }: { raceKey: string }) {
  const [data, setData] = useState<OverviewData | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    dashboardApi
      .overview()
      .then((d) => {
        if (!cancelled) setData(d);
      })
      .catch((e) => {
        if (!cancelled) console.error(e);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [raceKey]);

  if (loading) return <div className="flex items-center justify-center h-64 text-muted-foreground">Loading overview...</div>;
  if (!data) return <div className="text-red-400">Failed to load overview data</div>;

  const podium = data.results.filter((r) => r.position && r.position <= 3);
  const retirements = data.results.filter((r) => !isNormalRaceFinishStatus(r.status));
  const retirementDnfs = retirements.filter((r) => isRetirementClassStatus(r.status));
  const classificationIssues = retirements.filter((r) => !isRetirementClassStatus(r.status));

  return (
    <div className="space-y-6">
      {/* Podium — P2 | P1 | P3 with raised steps + medal accents */}
      <div
        className="relative overflow-hidden rounded-2xl border border-border/60 bg-gradient-to-b from-muted/35 via-card to-card px-3 pb-3 pt-3 shadow-md ring-1 ring-black/[0.04] dark:border-border/50 dark:from-muted/12 dark:via-card dark:to-card dark:ring-white/[0.05] sm:px-4 sm:pb-4 sm:pt-3.5"
        aria-label="Race podium, positions one to three"
      >
        <div
          className="pointer-events-none absolute inset-x-0 top-0 h-10 bg-gradient-to-b from-primary/[0.07] to-transparent dark:from-primary/10 sm:h-11"
          aria-hidden
        />
        <p className="relative mb-2 text-center text-[9px] font-bold uppercase tracking-[0.18em] text-muted-foreground">
          Podium
        </p>
        <div className="relative grid grid-cols-3 items-end gap-2 sm:gap-3 md:gap-4">
          {PODIUM_ORDER.map((pos) => {
            const d = podium.find((r) => r.position === pos);
            if (!d) return null;
            const accent = PLACE_ACCENT[pos];
            const p = pos as 1 | 2 | 3;
            const ordinal = pos === 1 ? "st" : pos === 2 ? "nd" : "rd";
            const avatarLg = pos === 1;
            return (
              <motion.div
                key={pos}
                initial={{ opacity: 0, y: 18 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{
                  delay: pos === 1 ? 0 : pos === 2 ? 0.1 : 0.18,
                  duration: 0.45,
                  ease: [0.22, 1, 0.36, 1],
                }}
                className={cn(
                  "flex min-w-0 flex-col items-center",
                  pos === 1 ? "z-[1]" : "",
                )}
              >
                <div
                  className={cn(
                    "relative z-[2] mb-1.5 flex w-full flex-col items-center text-center",
                    pos === 1 && "sm:-mt-1",
                  )}
                >
                  {hasValidImage(d.headshot) ? (
                    <div
                      className={cn(
                        "rounded-full p-px sm:p-[2px]",
                        avatarLg
                          ? "bg-gradient-to-b from-amber-400/55 to-amber-700/25 shadow-md shadow-amber-500/15 ring-1 ring-background sm:shadow-lg sm:shadow-amber-500/20 sm:ring-2 dark:from-amber-400/45 dark:to-amber-950/40 dark:shadow-amber-500/10"
                          : "ring-1 ring-background sm:ring-2",
                      )}
                      style={{ backgroundColor: avatarLg ? undefined : d.color }}
                    >
                      <img
                        src={d.headshot}
                        alt={d.name}
                        className={cn(
                          "rounded-full object-cover bg-muted",
                          avatarLg
                            ? "h-[3.35rem] w-[3.35rem] sm:h-[3.9rem] sm:w-[3.9rem]"
                            : "h-[2.85rem] w-[2.85rem] sm:h-12 sm:w-12",
                        )}
                        style={avatarLg ? { boxShadow: `inset 0 0 0 1.5px ${d.color}` } : undefined}
                        onError={(e) => {
                          (e.target as HTMLImageElement).style.display = "none";
                        }}
                      />
                    </div>
                  ) : null}
                  {pos === 1 ? (
                    <span className="mt-1 flex items-center gap-0.5 text-[8px] font-bold uppercase tracking-wider text-amber-600/90 dark:text-amber-400/95 sm:text-[9px]">
                      <Trophy className="h-2.5 w-2.5 shrink-0 sm:h-3 sm:w-3" strokeWidth={2.5} aria-hidden />
                      Winner
                    </span>
                  ) : null}
                  <span
                    className={cn(
                      "mt-0.5 font-black tabular-nums tracking-tight",
                      avatarLg ? "text-base sm:text-lg" : "text-sm sm:text-base",
                    )}
                    style={{ color: d.color }}
                  >
                    {d.driver}
                  </span>
                  <span className="line-clamp-1 max-w-full px-0.5 text-[10px] font-semibold leading-tight text-foreground/90">
                    {d.name}
                  </span>
                  <span className="line-clamp-1 max-w-full px-0.5 text-[9px] leading-tight text-muted-foreground">
                    {d.team}
                  </span>
                </div>

                <div
                  className={cn(
                    "relative mt-auto flex w-full flex-col items-center rounded-t-xl border-t-2 bg-gradient-to-b px-2 pb-2.5 pt-2 sm:rounded-t-2xl sm:px-2.5 sm:pb-3 sm:pt-2.5 sm:border-t-[3px]",
                    accent.pedestal,
                    accent.rim,
                    PEDESTAL_HEIGHT[p],
                  )}
                  aria-label={`${pos}${ordinal} place, ${d.name}`}
                >
                  <div
                    className={cn(
                      "flex items-baseline justify-center gap-px font-black tabular-nums tracking-tight",
                      pos === 1 ? "text-2xl sm:text-3xl" : "text-xl sm:text-2xl",
                      accent.ordinal,
                    )}
                  >
                    <span aria-hidden>{pos}</span>
                    <sup className="text-[0.45em] font-bold opacity-80" aria-hidden>
                      {ordinal}
                    </sup>
                  </div>
                </div>
              </motion.div>
            );
          })}
        </div>
      </div>

      {/* Results table */}
      <div className="rounded-lg border border-border overflow-hidden">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-muted/50 text-muted-foreground">
              <th className="p-2 text-left w-12">Pos</th>
              <th className="p-2 text-left">Driver</th>
              <th className="p-2 text-left">Team</th>
              <th className="p-2 text-center">Starting Position</th>
              <th className="p-2 text-center">+/-</th>
              <th className="p-2 text-right">Pts</th>
              <th className="p-2 text-right">Status</th>
            </tr>
          </thead>
          <tbody>
            {data.results.map((r, i) => {
              const gained = r.grid && r.position ? r.grid - r.position : 0;
              return (
                <motion.tr
                  key={r.driver}
                  initial={{ opacity: 0, x: -10 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ delay: i * 0.03 }}
                  className="border-t border-border/50 hover:bg-muted/30 transition-colors"
                >
                  <td className="p-2 font-bold">{r.position ?? "-"}</td>
                  <td className="p-2">
                    <div className="flex items-center gap-2">
                      {hasValidImage(r.headshot) && (
                        <img
                          src={r.headshot}
                          alt={r.driver}
                          className="w-6 h-6 rounded-full object-cover bg-muted shrink-0"
                          style={{ border: `1.5px solid ${r.color}` }}
                          onError={(e) => { (e.target as HTMLImageElement).style.display = "none"; }}
                        />
                      )}
                      <div>
                        <span className="font-semibold" style={{ color: r.color }}>{r.driver}</span>
                        <span className="text-xs text-muted-foreground ml-1.5">{r.name}</span>
                      </div>
                    </div>
                  </td>
                  <td className="p-2 text-muted-foreground">{r.team}</td>
                  <td className="p-2 text-center">{r.grid ?? "-"}</td>
                  <td className="p-2 text-center">
                    {gained > 0 && <span className="text-green-400">+{gained}</span>}
                    {gained < 0 && <span className="text-red-400">{gained}</span>}
                    {gained === 0 && <span className="text-muted-foreground">-</span>}
                  </td>
                  <td className="p-2 text-right font-medium">{r.points}</td>
                  <td className="p-2 text-right text-muted-foreground text-xs">{r.status}</td>
                </motion.tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Retirements vs classification issues — below full results */}
      {retirements.length > 0 && (
        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, delay: 0.05 }}
          className="space-y-3"
        >
          {retirementDnfs.length > 0 && (
            <div className="rounded-lg border border-red-500/25 bg-red-500/[0.07] p-4 dark:bg-red-500/[0.09]">
              <h3 className="mb-2 text-sm font-semibold text-red-500 dark:text-red-400">
                Retirements / DNFs
                <span className="ml-1.5 font-normal text-muted-foreground">({retirementDnfs.length})</span>
              </h3>
              <div className="flex flex-wrap gap-2">
                {retirementDnfs.map((r) => (
                  <span
                    key={r.driver}
                    className="rounded bg-red-500/15 px-2 py-1 text-xs text-red-700 dark:text-red-300"
                  >
                    {r.driver}: {r.status}
                  </span>
                ))}
              </div>
            </div>
          )}
          {classificationIssues.length > 0 && (
            <div className="rounded-lg border border-amber-500/25 bg-amber-500/[0.06] p-4 dark:bg-amber-500/[0.08]">
              <h3 className="mb-2 text-sm font-semibold text-amber-700 dark:text-amber-400">
                Race notes
                <span className="ml-1.5 font-normal text-muted-foreground">({classificationIssues.length})</span>
              </h3>
              <div className="flex flex-wrap gap-2">
                {classificationIssues.map((r) => (
                  <span
                    key={r.driver}
                    className="rounded bg-amber-500/15 px-2 py-1 text-xs text-amber-900 dark:text-amber-200"
                  >
                    {r.driver}: {r.status}
                  </span>
                ))}
              </div>
            </div>
          )}
        </motion.div>
      )}
    </div>
  );
}
