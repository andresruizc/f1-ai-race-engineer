"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Bot, ChevronDown, Sparkles } from "lucide-react";
import ReactMarkdown from "react-markdown";
import { dashboardApi } from "@/lib/dashboard-api";
import { loadRace } from "@/lib/api";
import type { Driver, RaceMetadata } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useAiCapabilities } from "@/lib/ai-capabilities-context";
import { AIBadge } from "@/components/dashboard/AIBadge";
import { AiFeatureDisabledPanel } from "@/components/dashboard/AiFeatureDisabledPanel";
import {
  buildPostRaceQaPrompts,
  SUGGESTED_PROMPT_ROTATE_MS,
} from "@/lib/driver-suggested-prompts";

/** Header, transcript, and composer share this width so the chat column reads as one unit. */
const AI_INSIGHTS_COLUMN = "mx-auto w-full max-w-5xl";

const suggestedGridContainerVariants = {
  hidden: { opacity: 0, y: 14 },
  visible: {
    opacity: 1,
    y: 0,
    transition: {
      duration: 0.38,
      ease: [0.22, 1, 0.36, 1] as const,
      staggerChildren: 0.075,
      delayChildren: 0.04,
    },
  },
  leave: {
    opacity: 0,
    y: -12,
    transition: { duration: 0.28, ease: [0.22, 1, 0.36, 1] as const },
  },
};

const suggestedGridItemVariants = {
  hidden: { opacity: 0, y: 10 },
  visible: {
    opacity: 1,
    y: 0,
    transition: { duration: 0.3, ease: [0.22, 1, 0.36, 1] as const },
  },
};

interface QaMessage {
  role: "user" | "assistant" | "error";
  content: string;
}

function historyForApi(msgs: QaMessage[]): Array<{ role: "user" | "assistant"; content: string }> {
  return msgs
    .filter((m): m is { role: "user" | "assistant"; content: string } =>
      m.role === "user" || m.role === "assistant",
    )
    .map((m) => ({ role: m.role, content: m.content }));
}

function hasValidImage(src?: string | null): boolean {
  if (!src) return false;
  const value = src.trim().toLowerCase();
  return value !== "none" && value !== "null" && value !== "nan";
}

type InsightsStandingDriver = {
  code: string;
  name: string;
  team: string;
  headshot: string;
  position: number | null;
};

/** P1 from final standings, else lowest known position, else first row (backend order). */
function defaultDriverFromFinalStandings(drivers: InsightsStandingDriver[]): string {
  if (!drivers.length) return "";
  const winner = drivers.find((d) => d.position === 1);
  if (winner) return winner.code;
  const ranked = [...drivers]
    .filter((d) => d.position != null)
    .sort((a, b) => (a.position ?? 999) - (b.position ?? 999));
  if (ranked.length > 0) return ranked[0]!.code;
  return drivers[0]!.code;
}

function pickPreviewDriver(metadata: RaceMetadata | null): Driver | null {
  const list = metadata?.drivers ?? [];
  for (const d of list) {
    if (hasValidImage(d.headshot)) return d;
  }
  return list[0] ?? null;
}

/** Decorative-only preview of the Q&A layout when AI is disabled (teases the real UI). */
function AiInsightsDisabledChatPreview({ metadata }: { metadata: RaceMetadata | null }) {
  const driver = useMemo(() => pickPreviewDriver(metadata), [metadata]);
  const [headshotBroken, setHeadshotBroken] = useState(false);
  useEffect(() => {
    setHeadshotBroken(false);
  }, [driver?.code]);

  const previewPrompts = useMemo(
    () => buildPostRaceQaPrompts(driver?.code ?? ""),
    [driver?.code],
  );
  const previewUserLine = previewPrompts[4] ?? previewPrompts[2] ?? "";
  const previewCards = [0, 1, 2, 3].map((i) => previewPrompts[i] ?? "");

  const avatarStyle: CSSProperties | undefined = driver?.color
    ? { borderColor: driver.color }
    : undefined;

  return (
    <div
      className="pointer-events-none absolute inset-0 select-none overflow-hidden"
      aria-hidden
    >
      <div className={cn("flex h-full flex-col px-4 pt-5 sm:px-6 sm:pt-6", AI_INSIGHTS_COLUMN)}>
        <p className="text-center text-sm font-medium text-foreground">
          Ask about the selected driver
        </p>
        <div className="mt-3 grid grid-cols-1 gap-2 sm:mt-4 sm:grid-cols-2">
          {previewCards.map((text, i) => (
            <div
              key={i}
              className="rounded-xl border border-border/55 bg-card/50 px-3 py-2.5 text-left text-sm leading-snug text-foreground/85 shadow-sm ring-1 ring-inset ring-black/[0.03] dark:ring-white/[0.05]"
            >
              {text}
            </div>
          ))}
        </div>
        <div className="mt-5 flex min-h-0 flex-1 flex-col justify-end space-y-3 pb-36 sm:pb-40">
          <div className="flex justify-end px-0.5">
            <div className="max-w-[min(100%,30rem)] rounded-2xl bg-primary/50 px-3.5 py-2.5 text-left text-xs font-medium leading-relaxed text-primary-foreground shadow-sm ring-1 ring-primary/20">
              {previewUserLine}
            </div>
          </div>
          <div className="flex justify-start px-0.5">
            <div className="max-w-[min(100%,34rem)] space-y-2 rounded-2xl border border-border/55 bg-card/55 px-3.5 py-3 text-left shadow-sm ring-1 ring-inset ring-black/[0.04] dark:bg-card/45 dark:ring-white/[0.06]">
              <div className="h-2.5 w-[88%] rounded-full bg-muted-foreground/18" />
              <div className="h-2.5 w-full rounded-full bg-muted-foreground/14" />
              <div className="h-2.5 w-[72%] rounded-full bg-muted-foreground/14" />
              <div className="h-2.5 w-[94%] rounded-full bg-muted-foreground/12" />
            </div>
          </div>
        </div>
      </div>
      <div className={cn("absolute bottom-5 left-0 right-0 px-4 sm:bottom-6 sm:px-6", AI_INSIGHTS_COLUMN)}>
        <div className="flex flex-col gap-2 rounded-2xl border border-border/60 bg-card/55 px-3 py-2.5 shadow-sm ring-1 ring-inset ring-black/[0.04] dark:bg-card/45 dark:ring-white/[0.06] sm:flex-row sm:items-center">
          <div className="flex shrink-0 items-center gap-2">
            <div
              className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full border-2 border-border bg-muted/80 text-[10px] font-bold leading-none tracking-tight ring-1 ring-border/40"
              style={avatarStyle}
            >
              {driver && hasValidImage(driver.headshot) && !headshotBroken ? (
                <img
                  src={driver.headshot}
                  alt=""
                  className="h-full w-full object-cover"
                  onError={() => setHeadshotBroken(true)}
                />
              ) : driver ? (
                <span className="px-1 text-center" style={{ color: driver.color }}>
                  {driver.code}
                </span>
              ) : (
                <span className="text-muted-foreground">?</span>
              )}
            </div>
            <div className="hidden h-8 min-w-[5.5rem] items-center justify-center gap-0.5 rounded-lg border border-border/50 bg-background/80 px-1 text-[10px] font-semibold tabular-nums text-foreground sm:flex dark:border-border/45 dark:bg-background/60">
              <span className="min-w-0 truncate">{driver?.code ?? "—"}</span>
              <ChevronDown className="size-3 shrink-0 opacity-55" aria-hidden />
            </div>
          </div>
          <div className="min-h-9 flex-1 rounded-lg border border-border/50 bg-background/55 dark:bg-background/35" />
          <div className="h-9 w-[4.5rem] shrink-0 rounded-lg bg-primary/45 ring-1 ring-primary/25" />
        </div>
      </div>
    </div>
  );
}

export default function AIInsightsTab({
  raceKey,
  metadata,
}: {
  raceKey: string;
  metadata: RaceMetadata | null;
}) {
  const { aiEnabled } = useAiCapabilities();
  const [error, setError] = useState<string | null>(null);
  const [question, setQuestion] = useState("");
  const [qaHistory, setQaHistory] = useState<QaMessage[]>([]);
  const [asking, setAsking] = useState(false);
  const [selectedDriver, setSelectedDriver] = useState("");
  const [driverPickerOpen, setDriverPickerOpen] = useState(false);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [suggestedPromptIndex, setSuggestedPromptIndex] = useState(0);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const questionInputRef = useRef<HTMLInputElement>(null);
  const driverPickerRef = useRef<HTMLDivElement>(null);
  const rotationPausedRef = useRef(false);

  useEffect(() => {
    if (aiEnabled !== true) {
      if (aiEnabled === false) {
        setQaHistory([]);
        setSelectedDriver("");
        setDriverPickerOpen(false);
        setError(null);
      }
      return;
    }
    setQaHistory([]);
    setSelectedDriver("");
    setDriverPickerOpen(false);
    setError(null);
    rotationPausedRef.current = false;
  }, [raceKey, aiEnabled]);

  const applySuggestedPrompt = useCallback((text: string, index: number) => {
    setQuestion(text);
    setSuggestedPromptIndex(index);
    rotationPausedRef.current = true;
    questionInputRef.current?.focus();
    window.setTimeout(() => {
      rotationPausedRef.current = false;
    }, 14_000);
  }, []);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [qaHistory, asking]);

  const availableDrivers = useMemo(
    () =>
      (metadata?.drivers ?? []).map((d) => ({
        code: d.code.toUpperCase(),
        name: d.name,
        team: d.team,
        headshot: d.headshot ?? "",
        position: null as number | null,
      })),
    [metadata],
  );

  const availableDriverCodes = useMemo(() => availableDrivers.map((d) => d.code), [availableDrivers]);
  const selectedDriverMeta = useMemo(
    () => availableDrivers.find((d) => d.code === selectedDriver),
    [availableDrivers, selectedDriver],
  );
  const suggestedPrompts = useMemo(
    () => buildPostRaceQaPrompts(selectedDriver),
    [selectedDriver],
  );
  const suggestedPromptCount = suggestedPrompts.length;
  const [driverHeadshotBroken, setDriverHeadshotBroken] = useState(false);
  useEffect(() => {
    setDriverHeadshotBroken(false);
  }, [selectedDriver, selectedDriverMeta?.headshot]);

  const emptyChatIdle = qaHistory.length === 0 && !error;

  useEffect(() => {
    if (suggestedPromptCount < 1) return;
    setSuggestedPromptIndex(Math.floor(Math.random() * suggestedPromptCount));
  }, [raceKey, suggestedPromptCount]);

  useEffect(() => {
    if (!emptyChatIdle || suggestedPromptCount < 1) return;
    const id = window.setInterval(() => {
      if (rotationPausedRef.current) return;
      setSuggestedPromptIndex((i) => (i + 1) % suggestedPromptCount);
    }, SUGGESTED_PROMPT_ROTATE_MS);
    return () => window.clearInterval(id);
  }, [emptyChatIdle, raceKey, suggestedPromptCount]);

  useEffect(() => {
    if (!driverPickerOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (driverPickerRef.current?.contains(e.target as Node)) return;
      setDriverPickerOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDriverPickerOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [driverPickerOpen]);

  const mentionState = useMemo(() => {
    const match = question.match(/(?:^|\s)@([A-Za-z]{0,4})$/);
    if (!match) return { open: false, query: "", candidates: [] as typeof availableDrivers };
    const query = (match[1] ?? "").toUpperCase();
    const candidates = availableDrivers.filter((d) => d.code.startsWith(query));
    return {
      open: true,
      query,
      candidates,
    };
  }, [question, availableDrivers]);

  useEffect(() => {
    setMentionIndex(0);
  }, [mentionState.query]);

  const applyMention = (code: string) => {
    setQuestion((prev) => prev.replace(/(?:^|\s)@([A-Za-z]{0,4})$/, (full) => {
      const hasLeadingSpace = full.startsWith(" ");
      return `${hasLeadingSpace ? " " : ""}@${code} `;
    }));
    setSelectedDriver(code);
  };

  useEffect(() => {
    if (!availableDriverCodes.length) {
      setSelectedDriver("");
      return;
    }
    setSelectedDriver((prev) =>
      prev && availableDriverCodes.includes(prev)
        ? prev
        : defaultDriverFromFinalStandings(availableDrivers),
    );
  }, [availableDriverCodes, availableDrivers]);

  const askQuestion = async () => {
    if (!question.trim() || asking) return;
    if (!selectedDriver) return;

    const q = question.trim();
    const mentionMatch = q.match(/@([A-Za-z]{2,4})\b/);
    const mentionedDriver = mentionMatch?.[1]?.toUpperCase();
    const mentionDriverCode = mentionedDriver && availableDriverCodes.includes(mentionedDriver)
      ? mentionedDriver
      : null;
    if (mentionDriverCode && selectedDriver !== mentionDriverCode) {
      setSelectedDriver(mentionDriverCode);
    }
    const effectiveDriver = mentionDriverCode ?? selectedDriver;

    const nextHistory = [...qaHistory, { role: "user" as const, content: q }];
    setQaHistory(nextHistory);
    setQuestion("");
    setAsking(true);
    try {
      let response;
      const payloadHistory = historyForApi(nextHistory);
      try {
        response = await dashboardApi.queryPostRace(q, effectiveDriver, payloadHistory);
      } catch (err) {
        const message = (err as Error).message;
        const canRecover = message.includes("No race loaded")
          && metadata?.year
          && typeof metadata.round_number === "number";
        if (!canRecover) throw err;
        await loadRace(metadata.year, metadata.round_number as number);
        response = await dashboardApi.queryPostRace(q, effectiveDriver, payloadHistory);
      }
      setError(null);
      setQaHistory((prev) => [...prev, { role: "assistant", content: response.answer }]);
    } catch (err) {
      const message = (err as Error).message;
      const guidance = message.includes("No race loaded")
        ? " Reload the race from Change circuit if this persists."
        : "";
      setQaHistory((prev) => [...prev, { role: "error", content: `${message}${guidance}` }]);
      setQuestion(q);
    } finally {
      setAsking(false);
    }
  };

  const sendDisabled = asking || !question.trim() || !selectedDriver;
  const canStartFresh = !asking && (qaHistory.length > 0 || question.trim().length > 0);

  const startNewConversation = useCallback(() => {
    if (asking) return;
    setQaHistory([]);
    setQuestion("");
    setMentionIndex(0);
    setSuggestedPromptIndex((i) =>
      suggestedPromptCount > 0 ? Math.floor(Math.random() * suggestedPromptCount) : i,
    );
    rotationPausedRef.current = false;
    questionInputRef.current?.focus();
  }, [asking, suggestedPromptCount]);

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col overflow-hidden">
      <header className="shrink-0 px-4 py-2.5 sm:px-6 sm:py-3">
        <div className={cn(AI_INSIGHTS_COLUMN)}>
          <div className="relative overflow-hidden rounded-2xl border border-border/60 bg-card/95 px-4 py-2.5 shadow-lg shadow-black/[0.04] ring-1 ring-primary/[0.08] dark:bg-card/90 dark:shadow-black/25 dark:ring-primary/15 sm:px-5 sm:py-3">
            <div
              className="pointer-events-none absolute inset-0 opacity-[0.5] dark:opacity-35"
              style={{
                backgroundImage:
                  "radial-gradient(ellipse 120% 80% at 0% 0%, hsl(var(--primary) / 0.12), transparent 55%), radial-gradient(ellipse 90% 70% at 100% 100%, hsl(32 90% 48% / 0.06), transparent 50%)",
              }}
            />
            <div className="pointer-events-none absolute -right-24 -top-24 h-56 w-56 rounded-full bg-primary/15 blur-3xl" />
            <div className="relative flex flex-col gap-2.5 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0 flex-1 text-left">
                <div className="flex flex-wrap items-center gap-2">
                  <AIBadge title="Post-race driver Q&A grounded in race data and final standings" />
                  <h2 className="text-xl font-black uppercase tracking-wide text-foreground sm:text-2xl">
                    Driver Insights
                  </h2>
                </div>
                <p className="mt-0.5 text-sm text-muted-foreground">
                  {metadata
                    ? `${metadata.event_name} ${metadata.year}${metadata.circuit ? ` · ${metadata.circuit}` : ""}`
                    : "Selected race"}
                </p>
              </div>
              <div className="flex shrink-0 justify-start sm:justify-end sm:pt-1">
                <button
                  type="button"
                  onClick={startNewConversation}
                  disabled={!canStartFresh || aiEnabled !== true}
                  title="Clear messages and draft; keeps the selected driver"
                  className="rounded-lg border border-border/70 bg-background px-3 py-1.5 text-xs font-semibold text-foreground shadow-sm transition-colors hover:bg-muted/60 disabled:pointer-events-none disabled:opacity-40 dark:bg-card/80"
                >
                  New conversation
                </button>
              </div>
            </div>
          </div>
        </div>
      </header>

      {aiEnabled === false ? (
        <div className="relative flex min-h-0 flex-1 overflow-hidden bg-muted/5">
          <div
            className="absolute inset-0 opacity-[0.5] saturate-100 dark:opacity-[0.44]"
            aria-hidden
          >
            <AiInsightsDisabledChatPreview metadata={metadata} />
          </div>
          <div
            className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_88%_72%_at_50%_46%,transparent_0%,hsl(var(--background)/0.28)_42%,hsl(var(--background)/0.62)_100%)] dark:bg-[radial-gradient(ellipse_88%_72%_at_50%_46%,transparent_0%,hsl(var(--background)/0.32)_45%,hsl(var(--background)/0.72)_100%)]"
            aria-hidden
          />
          <div className="relative z-10 flex min-h-0 flex-1 items-center justify-center px-4 py-10 sm:px-8">
            <AiFeatureDisabledPanel
              variant="full"
              featureLabel="Driver Insights and post-race Q&A"
              className="w-full max-w-lg shadow-md"
            />
          </div>
        </div>
      ) : aiEnabled === null ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-muted/5 text-muted-foreground">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          <p className="text-sm">Checking AI configuration…</p>
        </div>
      ) : (
      <div className="flex min-h-0 flex-1 flex-col bg-muted/5">
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-2 pb-1 sm:px-6 sm:py-2.5 sm:pb-1">
          <div
            className={cn(
              "flex min-h-full flex-col",
              AI_INSIGHTS_COLUMN,
              qaHistory.length === 0 && !error ? "justify-center" : "justify-end",
            )}
          >
            <div className="flex flex-col gap-4 pb-2">
            {qaHistory.length === 0 && !error && (
              <div className="relative py-6 sm:py-10">
                <div
                  className="pointer-events-none absolute inset-0 -mx-4 overflow-hidden rounded-2xl sm:-mx-6"
                  aria-hidden
                >
                  <div className="absolute inset-0 bg-[radial-gradient(ellipse_72%_60%_at_50%_38%,transparent_0%,hsl(var(--background)/0.15)_55%,hsl(var(--background)/0.55)_100%)] dark:bg-[radial-gradient(ellipse_72%_60%_at_50%_38%,transparent_0%,hsl(var(--background)/0.2)_55%,hsl(var(--background)/0.65)_100%)]" />
                </div>
                <div className="relative z-[1] text-center">
                  <div className="mx-auto inline-flex items-center justify-center gap-2">
                    <Sparkles
                      className="size-4 shrink-0 text-primary animate-ai-badge-live motion-reduce:animate-none"
                      aria-hidden
                    />
                    <p className="text-sm font-semibold text-foreground">
                      Ask about the selected driver
                    </p>
                  </div>
                  <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-muted-foreground sm:text-sm">
                    Answers use post-race data scoped to whoever you pick in the composer.
                  </p>
                  <div className="relative mt-6 min-h-[22rem] w-full overflow-hidden px-1 sm:min-h-[12.5rem]">
                  <AnimatePresence mode="wait" initial={false}>
                    <motion.div
                      key={suggestedPromptIndex}
                      role="group"
                      aria-label="Suggested questions"
                      variants={suggestedGridContainerVariants}
                      initial="hidden"
                      animate="visible"
                      exit="leave"
                      className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 sm:gap-3"
                    >
                      {[0, 1, 2, 3].map((offset) => {
                        const idx =
                          suggestedPromptCount > 0
                            ? (suggestedPromptIndex + offset) % suggestedPromptCount
                            : 0;
                        const prompt = suggestedPrompts[idx] ?? "";
                        return (
                          <motion.button
                            key={`${suggestedPromptIndex}-${offset}-${idx}`}
                            type="button"
                            title="Add this text to the question field"
                            onClick={() => applySuggestedPrompt(prompt, idx)}
                            variants={suggestedGridItemVariants}
                            className="rounded-xl border border-border/55 bg-card/80 px-3 py-2.5 text-left text-sm font-medium leading-snug text-foreground shadow-sm ring-1 ring-inset ring-black/[0.04] transition-colors hover:bg-muted/40 hover:ring-primary/15 sm:min-h-[4.25rem] sm:px-4 sm:py-3 dark:border-border/45 dark:bg-card/60 dark:ring-white/[0.06] dark:hover:bg-muted/30"
                          >
                            {prompt}
                          </motion.button>
                        );
                      })}
                    </motion.div>
                  </AnimatePresence>
                  </div>
                </div>
              </div>
            )}
            {qaHistory.map((m, i) => {
              const bubbleMax = "max-w-[min(100%,90%)] sm:max-w-[min(100%,36rem)]";
              if (m.role === "user") {
                return (
                  <div key={i} className="flex flex-col items-end gap-1">
                    <span className="px-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                      You
                    </span>
                    <div
                      className={cn(
                        "min-w-0 rounded-2xl px-3.5 py-2.5 text-sm shadow-sm ring-1 ring-primary/20",
                        bubbleMax,
                        "bg-primary text-primary-foreground",
                      )}
                    >
                      <p className="whitespace-pre-wrap leading-relaxed">{m.content}</p>
                    </div>
                  </div>
                );
              }
              if (m.role === "assistant") {
                return (
                  <div
                    key={i}
                    className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 gap-y-1"
                  >
                    <div
                      className="row-span-2 flex items-start justify-center self-start pt-0.5"
                      aria-hidden
                    >
                      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-border/50 bg-card shadow-sm ring-1 ring-inset ring-black/[0.04] dark:border-border/55 dark:bg-card/90 dark:ring-white/[0.06]">
                        <Bot className="size-4 text-primary" strokeWidth={2} />
                      </div>
                    </div>
                    <span className="px-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                      Driver insights
                    </span>
                    <div
                      className={cn(
                        "rounded-2xl border border-border/70 bg-card px-3.5 py-2.5 text-sm text-foreground shadow-sm ring-1 ring-inset ring-black/[0.05] dark:border-border/55 dark:bg-card/95 dark:ring-white/[0.09]",
                        bubbleMax,
                      )}
                    >
                      <div className="prose prose-sm max-w-none dark:prose-invert prose-p:my-1 prose-ul:my-1 prose-ol:my-1 prose-headings:my-2 text-foreground/95 [&_strong]:text-foreground">
                        <ReactMarkdown>{m.content}</ReactMarkdown>
                      </div>
                    </div>
                  </div>
                );
              }
              return (
                <div
                  key={i}
                  className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 gap-y-1"
                >
                  <div
                    className="row-span-2 flex items-start justify-center self-start pt-0.5"
                    aria-hidden
                  >
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-red-500/30 bg-red-500/[0.06] dark:bg-red-500/10">
                      <span className="text-[10px] font-bold text-red-600 dark:text-red-400">!</span>
                    </div>
                  </div>
                  <span className="px-0.5 text-[10px] font-semibold uppercase tracking-wide text-red-600/90 dark:text-red-400/90">
                    Error
                  </span>
                  <div
                    className={cn(
                      "rounded-2xl border border-red-500/35 bg-red-500/[0.08] px-3.5 py-2.5 text-sm text-red-800 shadow-sm ring-1 ring-inset ring-red-500/15 dark:bg-red-500/10 dark:text-red-200 dark:ring-red-500/20",
                      bubbleMax,
                    )}
                  >
                    <div className="space-y-1.5">
                      <p className="text-xs font-semibold uppercase tracking-wide text-red-700 dark:text-red-300">
                        Could not get an answer
                      </p>
                      <p className="whitespace-pre-wrap text-xs leading-relaxed text-red-900/90 dark:text-red-100/90">
                        {m.content}
                      </p>
                    </div>
                  </div>
                </div>
              );
            })}
            {asking && (
              <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 gap-y-1">
                <div
                  className="row-span-2 flex items-start justify-center self-start pt-0.5"
                  aria-hidden
                >
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-border/50 bg-card shadow-sm ring-1 ring-inset ring-black/[0.04] dark:border-border/55 dark:bg-card/90 dark:ring-white/[0.06]">
                    <Sparkles className="size-4 shrink-0 text-primary animate-ai-badge-live motion-reduce:animate-none" />
                  </div>
                </div>
                <span className="px-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                  Driver insights
                </span>
                <div className="w-fit max-w-[min(100%,85%)] whitespace-nowrap rounded-2xl border border-border/60 bg-muted/45 px-3.5 py-2.5 text-sm text-foreground/85 ring-1 ring-inset ring-black/[0.04] dark:bg-muted/35 dark:ring-white/[0.06]">
                  Analyzing…
                </div>
              </div>
            )}
            {error && (
              <div className="rounded-lg border border-red-500/40 bg-red-500/5 px-3 py-2 text-xs text-red-600 dark:text-red-400">
                {error}
                {error.includes("No race loaded")
                  ? " Try loading the race again from Change circuit."
                  : ""}
              </div>
            )}
            <div ref={messagesEndRef} />
            </div>
          </div>
        </div>

        {/* Composer: same surface language as assistant bubbles — no blurred “dock” */}
        <div className="shrink-0 px-4 pb-2 pt-1 sm:px-6 sm:pb-3">
          <div className={AI_INSIGHTS_COLUMN}>
            <div
              className={cn(
                "rounded-2xl border border-border/70 bg-card px-3 py-2.5 shadow-sm",
                "ring-1 ring-inset ring-black/[0.05] dark:border-border/55 dark:bg-card/95 dark:ring-white/[0.09]",
              )}
            >
              <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
                <div className="flex min-w-0 shrink-0 items-center gap-2">
                  <div
                    className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted/80 ring-1 ring-border/40"
                    aria-hidden="true"
                  >
                    {selectedDriver
                      && selectedDriverMeta
                      && hasValidImage(selectedDriverMeta.headshot)
                      && !driverHeadshotBroken ? (
                      <img
                        src={selectedDriverMeta.headshot}
                        alt=""
                        className="h-full w-full object-cover"
                        onError={() => setDriverHeadshotBroken(true)}
                      />
                    ) : selectedDriver ? (
                      <span className="px-1 text-center text-[10px] font-bold leading-none tracking-tight text-muted-foreground">
                        {selectedDriver}
                      </span>
                    ) : (
                      <span className="text-xs font-medium text-muted-foreground/60">?</span>
                    )}
                  </div>
                  <div className="relative shrink-0" ref={driverPickerRef}>
                    <button
                      type="button"
                      id="ai-insights-driver"
                      aria-haspopup="listbox"
                      aria-expanded={driverPickerOpen}
                      title={
                        selectedDriverMeta
                          ? `Answers grounded on ${selectedDriverMeta.code} (${selectedDriverMeta.name || "driver"}) markdown`
                          : "Choose a driver for answers"
                      }
                      aria-label="Driver context for answers"
                      onClick={() => setDriverPickerOpen((o) => !o)}
                      className={cn(
                        "flex h-8 min-w-[2.75rem] max-w-[3.75rem] items-center justify-center gap-0.5 rounded-lg border border-border/50 bg-background/80 px-1 text-[10px] font-semibold tabular-nums text-foreground",
                        "dark:border-border/45 dark:bg-background/60",
                        "ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1",
                      )}
                    >
                      <span className="min-w-0 truncate">
                        {selectedDriver || "—"}
                      </span>
                      <ChevronDown
                        className={cn(
                          "size-3 shrink-0 opacity-55 transition-transform",
                          driverPickerOpen && "-rotate-180",
                        )}
                        aria-hidden
                      />
                    </button>
                    {driverPickerOpen && (
                      <ul
                        role="listbox"
                        aria-label="Drivers"
                        className="absolute bottom-full left-0 z-30 mb-1 max-h-48 min-w-[11.5rem] max-w-[min(calc(100vw-2rem),18rem)] overflow-y-auto rounded-lg border border-border/50 bg-popover py-1 shadow-md dark:border-border/45"
                      >
                        {availableDrivers.map((drv) => (
                          <li key={drv.code} role="presentation">
                            <button
                              type="button"
                              role="option"
                              aria-selected={selectedDriver === drv.code}
                              className={cn(
                                "w-full px-3 py-2 text-left hover:bg-muted",
                                selectedDriver === drv.code && "bg-muted/70",
                              )}
                              onClick={() => {
                                setSelectedDriver(drv.code);
                                setDriverPickerOpen(false);
                              }}
                            >
                              <span className="text-xs font-semibold tabular-nums">{drv.code}</span>
                              {drv.name ? (
                                <span className="mt-0.5 block text-[10px] leading-snug text-muted-foreground">
                                  {drv.name}
                                </span>
                              ) : null}
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>

                <div className="relative min-w-0 flex-1">
                  {mentionState.open && (
                    <div className="absolute bottom-full left-0 right-0 z-20 mb-1 max-h-40 overflow-y-auto rounded-lg border border-border/50 bg-popover shadow-md">
                      {mentionState.candidates.length === 0 ? (
                        <p className="px-3 py-2 text-xs text-muted-foreground">
                          No drivers match @{mentionState.query}
                        </p>
                      ) : (
                        mentionState.candidates.map((d, idx) => (
                          <button
                            key={d.code}
                            type="button"
                            className={cn(
                              "w-full px-3 py-2 text-left text-xs hover:bg-muted",
                              idx === mentionIndex && "bg-muted",
                            )}
                            onMouseDown={(ev) => {
                              ev.preventDefault();
                              applyMention(d.code);
                            }}
                          >
                            @{d.code}
                            {d.name ? ` — ${d.name}` : ""}
                          </button>
                        ))
                      )}
                    </div>
                  )}
                  <div className="flex gap-1">
                    <input
                      ref={questionInputRef}
                      value={question}
                      onChange={(e) => setQuestion(e.target.value)}
                      onKeyDown={(e) => {
                        if (mentionState.open && mentionState.candidates.length > 0) {
                          if (e.key === "ArrowDown") {
                            e.preventDefault();
                            setMentionIndex((prev) => (prev + 1) % mentionState.candidates.length);
                            return;
                          }
                          if (e.key === "ArrowUp") {
                            e.preventDefault();
                            setMentionIndex(
                              (prev) => (prev - 1 + mentionState.candidates.length) % mentionState.candidates.length,
                            );
                            return;
                          }
                          if (e.key === "Tab" || e.key === "Enter") {
                            e.preventDefault();
                            const chosen = mentionState.candidates[mentionIndex];
                            if (chosen) applyMention(chosen.code);
                            if (e.key === "Enter" && !chosen) void askQuestion();
                            return;
                          }
                        }
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          void askQuestion();
                        }
                      }}
                      className="min-h-9 flex-1 rounded-lg border border-border/50 bg-background/80 px-3 py-2 text-sm dark:border-border/45 dark:bg-background/60"
                      placeholder={
                        selectedDriver
                          ? `Ask about ${selectedDriver}…`
                          : "Select a driver, then ask…"
                      }
                      aria-label="Question for AI"
                    />
                    <button
                      type="button"
                      onClick={() => void askQuestion()}
                      disabled={sendDisabled}
                      className="h-9 shrink-0 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground shadow-sm disabled:pointer-events-none disabled:opacity-45"
                    >
                      {asking ? "…" : "Send"}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
      )}
    </div>
  );
}
