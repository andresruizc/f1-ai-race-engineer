"use client";

import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { dashboardApi, type StrategyData } from "@/lib/dashboard-api";
import { tyreColor } from "@/lib/tyre-colors";
import OverviewTab from "@/components/dashboard/OverviewTab";

function isHardCompound(compound?: string): boolean {
  const c = (compound ?? "").toUpperCase();
  return c === "H" || c.startsWith("HARD");
}

function tyreLabelStyle(compound?: string): React.CSSProperties {
  if (isHardCompound(compound)) {
    return { color: "hsl(var(--foreground))", textShadow: "0 0 0 transparent" };
  }
  return { color: tyreColor(compound ?? "") };
}

function tyreChipStyle(compound?: string): React.CSSProperties {
  if (isHardCompound(compound)) {
    return {
      backgroundColor: "hsl(var(--muted) / 0.6)",
      color: "hsl(var(--foreground))",
      border: "1px solid hsl(var(--border))",
    };
  }
  return {
    backgroundColor: tyreColor(compound ?? "") + "25",
    color: tyreColor(compound ?? ""),
    border: `1px solid ${tyreColor(compound ?? "")}40`,
  };
}

export default function StandingsStrategyTab({ raceKey }: { raceKey: string }) {
  const [stratData, setStratData] = useState<StrategyData | null>(null);
  const [stratError, setStratError] = useState<string | null>(null);
  const [strategyLoading, setStrategyLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setStrategyLoading(true);
    setStratError(null);
    dashboardApi
      .strategy()
      .then((data) => {
        if (!cancelled) {
          setStratData(data);
          setStratError(null);
        }
      })
      .catch((e) => {
        if (!cancelled) {
          setStratData(null);
          setStratError(e instanceof Error ? e.message : "Strategy failed");
          console.error(e);
        }
      })
      .finally(() => {
        if (!cancelled) setStrategyLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [raceKey]);

  const driverOrder = stratData
    ? Object.entries(stratData.stints).sort(
        ([, a], [, b]) => (a[0]?.start_lap ?? 0) - (b[0]?.start_lap ?? 0),
      )
    : [];

  return (
    <div className="space-y-8">
      <section>
        <OverviewTab raceKey={raceKey} />
      </section>

      <section>
        <h3 className="text-lg font-bold mb-4">Tyre Strategy</h3>
        {strategyLoading ? (
          <div className="flex h-32 items-center justify-center rounded-xl border border-border bg-card text-sm text-muted-foreground">
            <div className="animate-spin h-6 w-6 border-2 border-primary border-t-transparent rounded-full mr-3" />
            Loading strategy…
          </div>
        ) : stratError && !stratData ? (
          <div className="rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive">
            Could not load tyre strategy: {stratError}
          </div>
        ) : stratData ? (
          <>
            <div className="space-y-1">
              {driverOrder.map(([driver, stints], idx) => {
                const driverInfo = stratData.drivers[driver];
                return (
                  <motion.div
                    key={driver}
                    initial={{ opacity: 0, x: -20 }}
                    animate={{ opacity: 1, x: 0 }}
                    transition={{ delay: idx * 0.02 }}
                    className="flex items-center gap-2 h-8"
                  >
                    <span
                      className="w-12 text-xs font-bold text-right shrink-0"
                      style={{ color: driverInfo?.color ?? "#888" }}
                    >
                      {driver}
                    </span>
                    <div className="flex-1 flex h-6 rounded overflow-hidden bg-muted/20">
                      {stints.length === 0 ? (
                        <div
                          className="flex w-full items-center justify-center rounded border border-dashed border-border/60 bg-muted/30 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground"
                          title={`${driver}: no stint data available (likely DNF or no valid race laps).`}
                        >
                          DNF / no stint data
                        </div>
                      ) : (
                        stints.map((stint) => {
                          const width = ((stint.end_lap - stint.start_lap + 1) / stratData.total_laps) * 100;
                          const left = ((stint.start_lap - 1) / stratData.total_laps) * 100;
                          const hard = isHardCompound(stint.compound);
                          return (
                            <div
                              key={stint.stint}
                              className="relative h-full flex items-center justify-center text-[10px] font-bold transition-all hover:brightness-125"
                              style={{
                                width: `${width}%`,
                                marginLeft: stint.stint === stints[0]?.stint ? `${left}%` : 0,
                                backgroundColor: hard ? "hsl(var(--muted) / 0.6)" : tyreColor(stint.compound) + "40",
                                borderLeft: hard ? "2px solid hsl(var(--border))" : `2px solid ${tyreColor(stint.compound)}`,
                                borderRight: hard ? "1px solid hsl(var(--border))" : undefined,
                              }}
                              title={`${stint.compound}: Laps ${stint.start_lap}-${stint.end_lap} (${stint.laps} laps)`}
                            >
                              {stint.laps >= 4 && (
                                <span style={tyreLabelStyle(stint.compound)}>{stint.compound.charAt(0)}</span>
                              )}
                            </div>
                          );
                        })
                      )}
                    </div>
                  </motion.div>
                );
              })}
            </div>

            <div className="flex items-center gap-2 mt-2">
              <span className="w-12 shrink-0" />
              <div className="flex-1 flex justify-between text-xs text-muted-foreground px-1">
                <span>1</span>
                <span>{Math.round(stratData.total_laps / 4)}</span>
                <span>{Math.round(stratData.total_laps / 2)}</span>
                <span>{Math.round((stratData.total_laps * 3) / 4)}</span>
                <span>{stratData.total_laps}</span>
              </div>
            </div>

            <div className="flex gap-4 text-xs mt-3">
              {["SOFT", "MEDIUM", "HARD", "INTERMEDIATE", "WET"].map((c) => (
                <div key={c} className="flex items-center gap-1">
                  <div className="w-3 h-3 rounded-sm" style={{ backgroundColor: tyreColor(c) }} />
                  <span className="text-muted-foreground">{c}</span>
                </div>
              ))}
            </div>
          </>
        ) : null}
      </section>

      <section>
        <h3 className="text-lg font-bold mb-3">Stint Details</h3>
        {stratData ? (
          <div className="rounded-xl border border-border overflow-hidden">
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-muted/50 text-muted-foreground">
                  <th className="p-2 text-left">Driver</th>
                  <th className="p-2 text-center">Stops</th>
                  <th className="p-2 text-left">Stints</th>
                </tr>
              </thead>
              <tbody>
                {driverOrder.map(([driver, stints]) => (
                  <tr key={driver} className="border-t border-border/50 hover:bg-muted/30 transition-colors">
                    <td className="p-2 font-bold" style={{ color: stratData.drivers[driver]?.color }}>
                      {driver}
                    </td>
                    <td className="p-2 text-center">{stints.length - 1}</td>
                    <td className="p-2">
                      <div className="flex gap-1 flex-wrap">
                        {stints.map((s) => (
                          <span
                            key={s.stint}
                            className="px-1.5 py-0.5 rounded text-[10px] font-semibold"
                            style={tyreChipStyle(s.compound)}
                          >
                            {s.compound.charAt(0)} L{s.start_lap}-{s.end_lap}
                          </span>
                        ))}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : !strategyLoading ? (
          <p className="text-sm text-muted-foreground">Stint table unavailable until strategy data loads.</p>
        ) : null}
      </section>
    </div>
  );
}
