"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { LucideIcon } from "lucide-react";
import { BarChart3, BookOpen, ScrollText, Timer } from "lucide-react";
import { motion } from "framer-motion";
import {
  fetchRaceSummaryData,
  type RaceSummaryBigNumber,
  type RaceSummaryMoment,
  type RaceSummaryPayload,
  type RaceSummaryStatGroup,
} from "@/lib/dashboard-api";
import type { RaceMetadata } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useAiCapabilities } from "@/lib/ai-capabilities-context";
import { AIBadge } from "@/components/dashboard/AIBadge";
import { AiFeatureDisabledPanel } from "@/components/dashboard/AiFeatureDisabledPanel";

const COLUMN = "mx-auto w-full max-w-5xl";

/** Matches SettingsTab / dashboard cards */
const CARD_SHELL =
  "rounded-lg border border-border/55 bg-card/90 shadow-sm ring-1 ring-black/[0.02] dark:bg-card/90 dark:ring-white/[0.04]";

/** Subtle top bars: primary / foreground / muted only — readable in light and dark. */
const BIG_NUMBER_ACCENT = [
  "from-primary/70 via-primary/35 to-primary/5",
  "from-foreground/35 via-foreground/15 to-transparent",
  "from-primary/55 via-muted/50 to-transparent",
  "from-muted-foreground/45 via-border to-muted-foreground/20",
  "from-border via-primary/40 to-border",
  "from-primary/50 via-muted/30 to-primary/10",
] as const;

function looksLikeStatFigure(s: string): boolean {
  const t = s.trim();
  if (!t || t.length > 28) return false;
  if (/\d/.test(t)) return true;
  return false;
}

/** LLM sometimes swaps label/value; put the numeric/time figure in the hero line. */
function bigNumberDisplayParts(label: string, value: string): { figure: string; caption: string } {
  const la = label.trim();
  const va = value.trim();
  const lStat = looksLikeStatFigure(la);
  const vStat = looksLikeStatFigure(va);
  if (lStat && !vStat) return { figure: la, caption: va };
  if (vStat && !lStat) return { figure: va, caption: la };
  if (lStat && vStat) return la.length <= va.length ? { figure: la, caption: va } : { figure: va, caption: la };
  return { figure: va || la, caption: va ? la : "" };
}

function RaceStatCards({ stats, accentOffset }: { stats: RaceSummaryBigNumber[]; accentOffset: number }) {
  return (
    <div className="grid auto-rows-fr gap-2 sm:grid-cols-2 sm:gap-2.5 xl:grid-cols-3 xl:gap-3">
      {stats.map((b, i) => {
        const accent = BIG_NUMBER_ACCENT[(accentOffset + i) % BIG_NUMBER_ACCENT.length];
        const hero = i === 0;
        const { figure, caption } = bigNumberDisplayParts(b.label, b.value);
        return (
          <div
            key={`${b.label}-${i}`}
            className={cn(
              "group relative flex min-h-[104px] flex-col overflow-hidden transition-[box-shadow,transform] duration-200",
              "hover:-translate-y-0.5 hover:shadow-md",
              CARD_SHELL,
            )}
          >
            <div className={cn("h-0.5 w-full bg-gradient-to-r opacity-90", accent)} aria-hidden />
            <div className="relative flex flex-1 flex-col p-3 sm:p-3.5">
              {caption ? (
                <p className="text-[11px] font-medium leading-snug text-muted-foreground line-clamp-2 sm:text-xs">
                  {caption}
                </p>
              ) : null}
              <p
                className={cn(
                  "font-bold leading-none tracking-tight text-foreground break-words",
                  caption ? "mt-1" : "",
                  hero ? "text-xl sm:text-2xl" : "text-lg sm:text-xl",
                )}
              >
                {figure}
              </p>
              <p className="mt-auto border-t border-border/35 pt-2 text-[11px] leading-snug text-muted-foreground sm:text-xs">
                {b.context}
              </p>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function SectionHeader({
  icon: Icon,
  title,
  subtitle,
}: {
  icon: LucideIcon;
  title: string;
  subtitle?: string;
}) {
  return (
    <header className="mb-4 flex flex-col gap-2 sm:mb-5 sm:flex-row sm:items-end sm:justify-between">
      <div className="flex items-start gap-2.5 sm:items-center sm:gap-3">
        <div
          className={cn(
            "flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-muted/50 text-primary ring-1 ring-border/60",
            "dark:bg-muted/25 dark:ring-border/50",
          )}
          aria-hidden
        >
          <Icon className="h-4 w-4" strokeWidth={2} />
        </div>
        <div className="min-w-0">
          <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground">{title}</p>
          {subtitle ? (
            <p className="mt-0.5 max-w-2xl text-xs leading-relaxed text-muted-foreground">{subtitle}</p>
          ) : null}
        </div>
      </div>
    </header>
  );
}

function toneBorderClass(tone: string): string {
  switch (tone) {
    case "strategy":
      return "border-l-purple-500";
    case "battle":
      return "border-l-red-500";
    case "incident":
      return "border-l-amber-500";
    case "weather":
      return "border-l-sky-500";
    default:
      return "border-l-muted-foreground/60";
  }
}

function tonePillClass(tone: string): string {
  switch (tone) {
    case "strategy":
      return "bg-purple-500/12 text-purple-800 dark:text-purple-200";
    case "battle":
      return "bg-red-500/12 text-red-800 dark:text-red-200";
    case "incident":
      return "bg-amber-500/12 text-amber-900 dark:text-amber-200";
    case "weather":
      return "bg-sky-500/12 text-sky-900 dark:text-sky-100";
    default:
      return "bg-muted/50 text-muted-foreground";
  }
}

/** Hide raw LiteLLM/provider stacks from the Data notes list (same copy often appears in the hero deck). */
function isTechnicalLlmNoise(text: string): boolean {
  return /\blitellm\b|AuthenticationError|authentication_error|invalid x-api-key|AnthropicException|OpenAIException/i.test(
    text,
  );
}

export default function RaceSummaryTab({
  raceKey,
  metadata,
  isActive,
}: {
  raceKey: string;
  metadata: RaceMetadata | null;
  isActive: boolean;
}) {
  const { aiEnabled } = useAiCapabilities();
  const [data, setData] = useState<RaceSummaryPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statTab, setStatTab] = useState(0);
  const [summaryConfirmed, setSummaryConfirmed] = useState(false);

  const statGroups = useMemo((): RaceSummaryStatGroup[] => {
    if (!data) return [];
    const sg = data.stat_groups;
    if (Array.isArray(sg) && sg.length > 0) return sg;
    if (data.big_numbers?.length)
      return [{ title: "Race stats", stats: data.big_numbers }];
    return [];
  }, [data]);

  const humanDataGaps = useMemo(() => {
    if (!data?.data_gaps?.length) return [];
    return data.data_gaps.filter((g) => !isTechnicalLlmNoise(String(g)));
  }, [data?.data_gaps]);

  useEffect(() => {
    setStatTab(0);
  }, [raceKey, data?.generated_at]);

  const statTabSafe = statGroups.length ? Math.min(statTab, statGroups.length - 1) : 0;
  const activeStatGroup = statGroups[statTabSafe];

  const load = useCallback(
    async (forceRefresh: boolean, clearBody: boolean) => {
      if (aiEnabled !== true) return;
      setLoading(true);
      setError(null);
      if (clearBody) setData(null);
      try {
        const payload = await fetchRaceSummaryData(raceKey, forceRefresh);
        setData(payload);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to load race summary");
        setData(null);
      } finally {
        setLoading(false);
      }
    },
    [aiEnabled, raceKey],
  );

  useEffect(() => {
    if (aiEnabled !== true) {
      setData(null);
      setSummaryConfirmed(false);
      return;
    }
    setData(null);
    setError(null);
    setSummaryConfirmed(false);
  }, [raceKey, aiEnabled]);

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col overflow-hidden">
      <header className="shrink-0 px-4 py-2.5 sm:px-6 sm:py-3">
        <div className={cn(COLUMN)}>
          <div className="relative overflow-hidden rounded-2xl border border-border/60 bg-card/95 px-4 py-2.5 shadow-lg shadow-black/[0.04] ring-1 ring-primary/[0.08] dark:bg-card/90 dark:shadow-black/25 dark:ring-primary/15 sm:px-5 sm:py-3">
            <div
              className="pointer-events-none absolute inset-0 opacity-[0.5] dark:opacity-35"
              style={{
                backgroundImage:
                  "radial-gradient(ellipse 120% 80% at 0% 0%, hsl(var(--primary) / 0.12), transparent 55%), radial-gradient(ellipse 90% 70% at 100% 100%, hsl(32 90% 48% / 0.06), transparent 50%)",
              }}
            />
            <div className="pointer-events-none absolute -right-24 -top-24 h-56 w-56 rounded-full bg-primary/15 blur-3xl" />
            <div className="relative min-w-0 text-left">
              <div className="flex flex-wrap items-center gap-2">
                <AIBadge title="Full-race recap from lap markdown exports — one AI pass, no chat yet" />
                <h2 className="text-xl font-black uppercase tracking-wide text-foreground sm:text-2xl">Race Summary</h2>
              </div>
              <p className="mt-0.5 text-sm text-muted-foreground">
                {metadata
                  ? `${metadata.event_name} ${metadata.year}${metadata.circuit ? ` · ${metadata.circuit}` : ""}`
                  : "Selected race"}
              </p>
            </div>
          </div>
        </div>
      </header>

      {aiEnabled === false ? (
        <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-muted/5 px-4 py-10">
          <AiFeatureDisabledPanel
            variant="full"
            featureLabel="Race Summary (full-race AI recap)"
            className="w-full max-w-lg shadow-md"
          />
        </div>
      ) : aiEnabled === null ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-muted/5 text-muted-foreground">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          <p className="text-sm">Checking AI configuration…</p>
        </div>
      ) : (
        <div className="relative min-h-0 flex-1 overflow-y-auto bg-muted/5 px-4 py-5 sm:px-6 sm:py-6">
          {!summaryConfirmed && (
            <div className="flex min-h-full items-center justify-center py-6">
              <motion.section
                initial={{ opacity: 0, y: 16, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                transition={{ duration: 0.35, ease: "easeOut" }}
                className={cn(
                  "relative overflow-hidden rounded-2xl border border-primary/30 bg-gradient-to-br from-primary/[0.12] via-primary/[0.06] to-muted/[0.14] p-5 shadow-lg ring-1 ring-inset ring-primary/10 dark:from-primary/[0.16] dark:via-primary/[0.08] dark:to-muted/[0.2] sm:p-6",
                  COLUMN,
                )}
              >
                <div className="pointer-events-none absolute -right-10 -top-10 h-28 w-28 rounded-full bg-primary/20 blur-2xl dark:bg-primary/30" aria-hidden />
                <div className="pointer-events-none absolute -bottom-12 -left-10 h-28 w-28 rounded-full bg-rose-500/15 blur-2xl dark:bg-rose-500/20" aria-hidden />
                <div className="relative flex flex-col gap-4 sm:gap-5">
                  <div className="space-y-4">
                    <div className="flex items-start gap-3">
                      <span className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-background/65 text-primary ring-1 ring-primary/25 dark:bg-background/40">
                        <ScrollText className="h-[18px] w-[18px]" aria-hidden />
                      </span>
                      <div className="min-w-0">
                        <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-primary/90">AI Race Summary</p>
                        <h3 className="mt-1 text-lg font-semibold leading-tight text-foreground">Create AI race summary?</h3>
                        <p className="mt-2 text-sm leading-relaxed text-muted-foreground sm:whitespace-nowrap">
                          Confirm to run a single AI pass on the loaded race export and generate a recap with headline, timeline,
                          race stats, and story chapters.
                        </p>
                      </div>
                    </div>
                  </div>

                  <div className="flex justify-center pt-1">
                    <motion.button
                      type="button"
                      whileHover={{ y: -1 }}
                      whileTap={{ scale: 0.98 }}
                      onClick={() => {
                        setSummaryConfirmed(true);
                        void load(false, true);
                      }}
                      className="inline-flex h-11 w-full max-w-[14rem] items-center justify-center rounded-lg border border-primary/55 bg-primary/20 px-5 text-sm font-semibold text-foreground shadow-sm transition-colors hover:bg-primary/28"
                    >
                      Create AI summary
                    </motion.button>
                  </div>
                </div>
              </motion.section>
            </div>
          )}

          {loading && data && (
            <div
              className="absolute inset-0 z-20 flex items-center justify-center bg-background/65 px-4 backdrop-blur-[2px]"
              role="status"
              aria-live="polite"
            >
              <div className="flex flex-col items-center gap-3 rounded-xl border border-border/60 bg-card/95 px-8 py-6 shadow-lg">
                <div className="h-10 w-10 animate-spin rounded-full border-2 border-primary border-t-transparent" />
                <p className="text-sm font-semibold text-foreground">Updating race summary…</p>
                <p className="max-w-xs text-center text-xs text-muted-foreground">Refreshing from the lap export corpus.</p>
              </div>
            </div>
          )}
          <div className={cn("space-y-8 pb-10", COLUMN)}>
            {error && (
              <div className="rounded-lg border border-red-500/40 bg-red-500/5 px-3 py-2 text-sm text-red-700 dark:text-red-300">
                {error}
              </div>
            )}

            {summaryConfirmed && loading && !data && (
              <div className="flex flex-col items-center justify-center gap-3 py-16 text-muted-foreground">
                <div className="h-10 w-10 animate-spin rounded-full border-2 border-primary border-t-transparent" />
                <p className="text-sm font-medium text-foreground">Building your race storyboard…</p>
                <p className="max-w-md text-center text-xs">Reading lap exports and drafting highlights.</p>
              </div>
            )}

            {summaryConfirmed && data && (
              <>
                <section className="relative overflow-hidden rounded-2xl border border-rose-500/25 bg-gradient-to-br from-rose-500/[0.09] via-primary/[0.07] to-muted/[0.2] p-4 shadow-md ring-1 ring-inset ring-black/[0.04] dark:border-rose-500/30 dark:from-rose-500/[0.12] dark:via-primary/[0.1] dark:to-muted/[0.15] dark:ring-white/[0.06] sm:p-5">
                  <div className="pointer-events-none absolute -right-10 -top-10 h-28 w-28 rounded-full bg-rose-500/15 blur-2xl dark:bg-rose-500/20" aria-hidden />
                  <div className="relative flex items-start gap-3 sm:gap-4">
                    <div
                      className={cn(
                        "flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-background/50 text-rose-600 ring-1 ring-rose-500/25",
                        "dark:bg-background/30 dark:text-rose-400 dark:ring-rose-500/35",
                      )}
                    >
                      <ScrollText className="h-4 w-4" aria-hidden />
                    </div>
                    <div className="min-w-0 flex-1">
                      <h3 className="text-balance text-base font-semibold leading-snug tracking-tight text-foreground sm:text-lg">
                        {data.headline}
                      </h3>
                      <p className="mt-2 text-xs leading-relaxed text-muted-foreground sm:text-sm">{data.deck}</p>
                      <div className="mt-3 flex flex-wrap gap-2 text-[11px] text-muted-foreground">
                        {data.corpus_truncated && (
                          <span className="rounded-full border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 text-amber-900 dark:text-amber-100">
                            Corpus truncated for model limits
                          </span>
                        )}
                        {data.pipeline_error && !isTechnicalLlmNoise(data.pipeline_error) && (
                          <span className="rounded-full border border-border/60 bg-muted/40 px-2 py-0.5">
                            {data.pipeline_error}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                </section>

                {data.timeline_moments.length > 0 && (
                  <section className={cn("p-4 sm:p-5", CARD_SHELL)}>
                    <SectionHeader
                      icon={Timer}
                      title="Timeline"
                      subtitle="Lap-by-lap beats — tone shows strategy, battle, incident, weather, or neutral."
                    />
                    <div className="relative space-y-0 pl-0.5 sm:pl-1">
                      <div className="absolute left-5 top-2.5 bottom-2.5 w-px bg-border/80" aria-hidden />
                      <ul className="space-y-3 sm:space-y-4">
                        {data.timeline_moments.map((m: RaceSummaryMoment, i: number) => (
                          <li key={`${m.lap}-${i}`} className="relative flex gap-2.5 pl-0 sm:gap-3 sm:pl-0.5">
                            <div className="relative z-[1] flex w-9 shrink-0 flex-col items-center sm:w-9">
                              <div
                                className={cn(
                                  "flex min-w-[2.25rem] flex-col items-center justify-center rounded-md border border-border/60 bg-muted/25 px-1.5 py-1 shadow-sm",
                                  "dark:bg-muted/20",
                                  m.tone === "strategy" && "ring-1 ring-purple-500/30",
                                  m.tone === "battle" && "ring-1 ring-red-500/25",
                                  m.tone === "incident" && "ring-1 ring-amber-500/30",
                                  m.tone === "weather" && "ring-1 ring-sky-500/25",
                                  (m.tone === "neutral" || !m.tone) && "ring-1 ring-primary/20",
                                )}
                              >
                                <span className="text-[8px] font-semibold uppercase leading-none tracking-wider text-muted-foreground">
                                  Lap
                                </span>
                                <span className="mt-0.5 text-xs font-bold tabular-nums leading-none text-foreground">
                                  {m.lap}
                                </span>
                              </div>
                            </div>
                            <div
                              className={cn(
                                "min-w-0 flex-1 rounded-md border border-border/55 bg-background/60 p-3 shadow-sm sm:p-4",
                                "dark:bg-background/25",
                                "border-l-[3px]",
                                toneBorderClass(String(m.tone)),
                              )}
                            >
                              <div className="flex flex-wrap items-center gap-1.5 gap-y-1">
                                <span
                                  className={cn(
                                    "rounded-md border border-border/50 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide",
                                    tonePillClass(String(m.tone)),
                                  )}
                                >
                                  {m.tone}
                                </span>
                                <span className="text-sm font-medium leading-snug text-foreground">
                                  {m.headline}
                                </span>
                              </div>
                              <p className="mt-2 text-xs leading-relaxed text-muted-foreground sm:text-[13px]">
                                {m.detail}
                              </p>
                            </div>
                          </li>
                        ))}
                      </ul>
                    </div>
                  </section>
                )}

                {statGroups.length > 0 && activeStatGroup && (
                  <section>
                    <SectionHeader icon={BarChart3} title="Race stats" />
                    <div
                      className="-mx-1 mb-3 flex gap-1 overflow-x-auto pb-0.5 sm:mx-0 sm:flex-wrap sm:gap-1.5"
                      role="tablist"
                      aria-label="Stat categories"
                    >
                      {statGroups.map((g, i) => (
                        <button
                          key={`${g.title}-${i}`}
                          type="button"
                          role="tab"
                          aria-selected={i === statTabSafe}
                          onClick={() => setStatTab(i)}
                          className={cn(
                            "shrink-0 rounded-md border px-2.5 py-1.5 text-left text-[11px] font-semibold transition-colors sm:text-xs",
                            i === statTabSafe
                              ? "border-primary/40 bg-primary/10 text-foreground"
                              : "border-border/55 bg-background/60 text-muted-foreground hover:bg-muted/50 hover:text-foreground dark:bg-card/50",
                          )}
                        >
                          {g.title}
                        </button>
                      ))}
                    </div>
                    <RaceStatCards stats={activeStatGroup.stats} accentOffset={statTabSafe * 6} />
                  </section>
                )}

                {data.story_chapters.length > 0 && (
                  <section>
                    <SectionHeader icon={BookOpen} title="Race chapters" />
                    <div className="relative">
                      <div
                        className="absolute left-[1.125rem] top-7 hidden h-[calc(100%-1.75rem)] w-px bg-border/70 sm:block"
                        aria-hidden
                      />
                      <div className="space-y-4 sm:space-y-5">
                        {data.story_chapters.map((ch, i) => (
                          <article
                            key={`${ch.title}-${i}`}
                            className="relative flex flex-row items-start gap-3 sm:gap-4"
                          >
                            <div className="flex w-9 shrink-0 justify-center sm:w-9 sm:pt-0.5">
                              <div
                                className="flex h-8 w-8 items-center justify-center rounded-full bg-primary text-[11px] font-bold tabular-nums text-primary-foreground shadow-sm ring-2 ring-background sm:h-9 sm:w-9 sm:text-xs sm:ring-[3px]"
                                aria-hidden
                              >
                                {i + 1}
                              </div>
                            </div>
                            <div className={cn("min-w-0 flex-1 p-4 sm:p-5", CARD_SHELL)}>
                              <h5 className="text-base font-semibold tracking-tight text-foreground sm:text-lg">{ch.title}</h5>
                              <div className="mt-2 h-px max-w-md bg-border/60" aria-hidden />
                              <p className="mt-3 text-xs leading-relaxed text-muted-foreground sm:text-sm sm:leading-relaxed">
                                {ch.paragraph}
                              </p>
                            </div>
                          </article>
                        ))}
                      </div>
                    </div>
                  </section>
                )}

                {humanDataGaps.length > 0 && (
                  <section className="rounded-lg border border-dashed border-border/70 bg-muted/[0.2] p-4 dark:bg-muted/10">
                    <h4 className="text-xs font-bold uppercase tracking-wide text-muted-foreground">Data notes</h4>
                    <ul className="mt-2 list-inside list-disc space-y-1 text-xs text-muted-foreground sm:text-sm">
                      {humanDataGaps.map((g, i) => (
                        <li key={i}>{g}</li>
                      ))}
                    </ul>
                  </section>
                )}

              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
