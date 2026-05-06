"use client";

import { useEffect, useState, type ReactNode } from "react";
import { motion } from "framer-motion";
import {
  Activity,
  LayoutGrid,
  Mail,
  MapPin,
  MessagesSquare,
  PlayCircle,
  ScrollText,
  Settings2,
  Sparkles,
  UserCircle,
} from "lucide-react";
import RaceSelector from "@/components/RaceSelector";
import type { RaceMetadata } from "@/lib/types";
import { getCurrentRace } from "@/lib/api";
import StandingsStrategyTab from "@/components/dashboard/StandingsStrategyTab";
// import QualifyingTab from "@/components/dashboard/QualifyingTab"; // Re-enable when bringing back Qualifying tab
import TelemetryTab from "@/components/dashboard/TelemetryTab";
import ReplayTab from "@/components/dashboard/ReplayTab";
import EngineerTab from "@/components/dashboard/EngineerTab";
import AIInsightsTab from "@/components/dashboard/AIInsightsTab";
import RaceSummaryTab from "@/components/dashboard/RaceSummaryTab";
import SettingsTab from "@/components/dashboard/SettingsTab";
import { AboutMePanel } from "@/components/dashboard/AboutMePanel";
import { ContactPanel } from "@/components/dashboard/ContactPanel";
import { ThemeToggle } from "@/components/ThemeToggle";
import { useTheme } from "@/lib/use-theme";
import { AiCapabilitiesProvider, useAiCapabilities } from "@/lib/ai-capabilities-context";
import {
  clearRaceSummaryClientCache,
  clearReplayClientCache,
  fetchReplayData,
} from "@/lib/dashboard-api";
import { cn } from "@/lib/utils";
const TAB_META = [
  {
    id: "standings" as const,
    label: "Race Overview",
    Icon: LayoutGrid,
  },
  // Qualifying session tab — hidden for now (race-focused UX); restore entry + QualifyingTab panel below.
  // {
  //   id: "qualifying" as const,
  //   label: "Qualifying",
  //   Icon: Timer,
  // },
  {
    id: "replay" as const,
    label: "Race Replay",
    Icon: PlayCircle,
  },
  {
    id: "engineer" as const,
    label: "Race Engineer",
    Icon: MessagesSquare,
  },
  {
    id: "race-summary" as const,
    label: "Race Summary",
    Icon: ScrollText,
  },
  {
    id: "ai-insights" as const,
    label: "Driver Insights",
    Icon: Sparkles,
  },
  {
    id: "telemetry" as const,
    label: "Telemetry",
    Icon: Activity,
  },
  {
    id: "settings" as const,
    label: "Settings",
    Icon: Settings2,
  },
] as const;

type RaceTabId = (typeof TAB_META)[number]["id"];
type InfoTabId = "about-me" | "contact";
type TabId = RaceTabId | InfoTabId;

const INFO_NAV = [
  {
    id: "about-me" as const,
    label: "About this app",
    /** Short label for compact sidebar row */
    navLabel: "About",
    hint: "Purpose, features, and limits",
    Icon: UserCircle,
  },
  {
    id: "contact" as const,
    label: "Contact",
    navLabel: "Contact",
    hint: "Creator, email, and repo",
    Icon: Mail,
  },
] as const;

function isRaceTab(id: TabId): id is RaceTabId {
  return id !== "about-me" && id !== "contact";
}

function isInfoTab(id: TabId): id is InfoTabId {
  return id === "about-me" || id === "contact";
}

function tabLabel(id: TabId): string {
  if (id === "about-me") return "About this app";
  if (id === "contact") return "Contact";
  return TAB_META.find((t) => t.id === id)?.label ?? id;
}

function visibleTabs(aiComingSoon: boolean): (typeof TAB_META)[number][] {
  return aiComingSoon ? TAB_META.filter((t) => t.id !== "settings") : [...TAB_META];
}

function RacePickerPanel({
  title,
  subtitle,
  headerAction,
  children,
}: {
  title: string;
  subtitle: string;
  headerAction?: ReactNode;
  children: ReactNode;
}) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.25 }}
      className="w-full max-w-[min(100%,112rem)] px-3 pb-8 sm:px-5 lg:px-8 xl:px-10"
    >
      <div className="overflow-hidden rounded-2xl border border-border/70 bg-card/95 text-foreground shadow-md ring-1 ring-black/[0.04] backdrop-blur-sm dark:border-border/55 dark:bg-card/90 dark:ring-white/[0.06]">
        <header className="border-b border-border/50 bg-gradient-to-br from-muted/[0.35] via-muted/[0.12] to-transparent px-5 py-4 sm:px-6 dark:from-muted/25 dark:via-muted/10">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
            <div className="min-w-0 text-center sm:text-left">
              <h2 className="text-lg font-black uppercase tracking-wide text-foreground sm:text-xl">{title}</h2>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground sm:text-sm">{subtitle}</p>
            </div>
            {headerAction ? <div className="flex shrink-0 justify-center sm:justify-end">{headerAction}</div> : null}
          </div>
        </header>
        <div className="p-4 sm:p-6">{children}</div>
      </div>
    </motion.div>
  );
}

function SidebarChevronIcon({ expanded }: { expanded: boolean }) {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="none"
      className={`text-muted-foreground transition-transform ${expanded ? "" : "rotate-180"}`}
      aria-hidden
    >
      <path d="M8 2L4 6L8 10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export default function DashboardPage() {
  return (
    <AiCapabilitiesProvider>
      <DashboardPageInner />
    </AiCapabilitiesProvider>
  );
}

function DashboardPageInner() {
  const { aiComingSoon } = useAiCapabilities();
  const { theme } = useTheme();
  const [activeTab, setActiveTab] = useState<TabId>("standings");
  const [metadata, setMetadata] = useState<RaceMetadata | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [mountedTabs, setMountedTabs] = useState<TabId[]>(["standings"]);
  const [isSelectingRace, setIsSelectingRace] = useState(false);
  const [restoringRace, setRestoringRace] = useState(true);
  const isDark = theme === "dark";

  const mountTab = (tab: TabId) => {
    setMountedTabs((prev) => (prev.includes(tab) ? prev : [...prev, tab]));
  };

  const handleRaceLoaded = (meta: RaceMetadata, _driver: string) => {
    clearReplayClientCache();
    clearRaceSummaryClientCache();
    setMetadata(meta);
    setRestoringRace(false);
    setActiveTab("standings");
    setIsSelectingRace(false);
    // Preload both heavy live tabs so switching feels instant.
    setMountedTabs((prev) => {
      const next = new Set<TabId>(prev);
      // next.add("qualifying");
      next.add("replay");
      next.add("engineer");
      next.add("race-summary");
      return Array.from(next);
    });
  };

  const isLoaded = metadata !== null;
  const isReplay = isRaceTab(activeTab) && (activeTab === "replay" || activeTab === "engineer");
  const isInsightsShellTab = activeTab === "ai-insights" || activeTab === "race-summary";
  const raceKey = metadata
    ? `${metadata.year}-${metadata.event_name}-${metadata.circuit}`
    : "no-race";

  useEffect(() => {
    let cancelled = false;
    getCurrentRace()
      .then((meta) => {
        if (cancelled) return;
        if (!meta) return;
        clearReplayClientCache();
        clearRaceSummaryClientCache();
        setMetadata(meta);
        setActiveTab("standings");
        setMountedTabs((prev) => {
          const next = new Set<TabId>(prev);
          // next.add("qualifying");
          next.add("replay");
          next.add("engineer");
          next.add("race-summary");
          return Array.from(next);
        });
      })
      .catch((err) => {
        if (!cancelled) {
          console.debug("No cached race to restore", err);
        }
      })
      .finally(() => {
        if (!cancelled) setRestoringRace(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!isLoaded || raceKey === "no-race") return;
    void fetchReplayData(raceKey, 0.1).catch(() => {
      /* Prefetch only; Replay / Engineer tabs report fetch errors. */
    });
  }, [isLoaded, raceKey]);

  useEffect(() => {
    if (aiComingSoon && activeTab === "settings") {
      setActiveTab("standings");
    }
  }, [aiComingSoon, activeTab]);

  return (
    <div className="dashboard-readable flex h-screen overflow-hidden bg-background text-foreground antialiased">
      {/* Sidebar (toggle + theme live here only — never over main) */}
      <aside
        className={`shrink-0 border-r border-border/55 bg-card/95 text-foreground backdrop-blur flex flex-col transition-all duration-300 dark:border-border/50 ${
          !isLoaded
            ? "w-0 overflow-hidden border-r-0"
            : sidebarOpen
              ? "w-60"
              : "w-[3.25rem]"
        }`}
      >
        {isLoaded && !sidebarOpen ? (
          <div className="flex h-full w-full flex-col items-center gap-1 border-border/55 bg-card/95 py-2 px-1 dark:border-border/50">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              aria-label="Expand sidebar"
              className="h-7 w-7 shrink-0 rounded-md border border-border bg-background flex items-center justify-center hover:bg-muted transition-colors shadow-sm"
            >
              <SidebarChevronIcon expanded={false} />
            </button>
            <div
              className="flex min-h-0 w-full flex-1 flex-col items-center gap-1 overflow-y-auto py-1 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              aria-label="Dashboard views (icons)"
            >
              {visibleTabs(aiComingSoon).map((tab) => {
                const Icon = tab.Icon;
                const active = activeTab === tab.id && !isSelectingRace;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    title={tab.label}
                    aria-label={tab.label}
                    onClick={() => {
                      mountTab(tab.id);
                      setActiveTab(tab.id);
                      setIsSelectingRace(false);
                    }}
                    className={cn(
                      "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border transition-colors",
                      active
                        ? "border-primary bg-primary/[0.12] text-primary shadow-sm ring-1 ring-inset ring-primary/15 dark:bg-primary/[0.15]"
                        : "border-transparent text-muted-foreground hover:bg-muted/70 hover:text-foreground",
                    )}
                  >
                    <Icon className="h-3.5 w-3.5" aria-hidden />
                  </button>
                );
              })}
            </div>
            <div className="flex shrink-0 flex-col items-center gap-0.5 border-t border-border/40 pt-1 dark:border-border/45" aria-label="App info">
              {INFO_NAV.map((tab) => {
                const Icon = tab.Icon;
                const active = activeTab === tab.id && !isSelectingRace;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    title={`${tab.label} — ${tab.hint}`}
                    aria-label={`${tab.label}. ${tab.hint}`}
                    onClick={() => {
                      mountTab(tab.id);
                      setActiveTab(tab.id);
                      setIsSelectingRace(false);
                    }}
                    className={cn(
                      "flex h-6 w-6 shrink-0 items-center justify-center rounded border transition-colors",
                      active
                        ? "border-primary/40 bg-primary/10 text-primary"
                        : "border-transparent text-muted-foreground/70 hover:bg-muted/50 hover:text-foreground",
                    )}
                  >
                    <Icon className="h-3 w-3" aria-hidden />
                  </button>
                );
              })}
            </div>
            <ThemeToggle
              subtle
              className="h-7 w-7 shrink-0 opacity-95 border-border/50 bg-background/60 hover:bg-background [&_svg]:h-3.5 [&_svg]:w-3.5"
            />
          </div>
        ) : (
        <div className="w-60 flex flex-col h-full">
          {/* Brand + collapse + theme (race context lives in main panels) */}
          <div className="border-b border-border/55 bg-muted/[0.09] px-3 py-2.5 dark:bg-muted/12">
            <div className="flex items-center gap-2">
              {isLoaded && (
                <button
                  type="button"
                  onClick={() => setSidebarOpen(false)}
                  aria-label="Collapse sidebar"
                  className="h-7 w-7 shrink-0 rounded-lg border border-border/60 bg-background/90 flex items-center justify-center shadow-sm ring-1 ring-inset ring-black/[0.04] transition-colors hover:bg-muted dark:ring-white/[0.06]"
                >
                  <SidebarChevronIcon expanded />
                </button>
              )}
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 items-center gap-1.5">
                  <h1 className="truncate font-semibold text-[13px] leading-tight text-foreground">
                    AI Race Engineer
                  </h1>
                </div>
              </div>
              {isLoaded && (
                <ThemeToggle
                  subtle
                  className="h-7 w-7 shrink-0 opacity-95 border-border/50 bg-background/60 hover:bg-background [&_svg]:h-3.5 [&_svg]:w-3.5"
                />
              )}
            </div>
          </div>

          {/* Navigation */}
          {isLoaded && (
            <nav className="flex flex-1 min-h-0 flex-col" aria-label="Dashboard">
              <div className="min-h-0 flex-1 space-y-0 overflow-y-auto p-2">
                <div className="mb-2">
                  <button
                    type="button"
                    onClick={() => setIsSelectingRace(true)}
                    aria-label={`Change circuit. Current: ${metadata ? `${metadata.event_name} ${metadata.year}, ${metadata.circuit}` : "unknown"}`}
                    className={cn(
                      "flex w-full items-start gap-1.5 rounded-lg border-l-[3px] py-1.5 pl-2 pr-2 text-left transition-colors",
                      isSelectingRace
                        ? "border-primary bg-primary/[0.09] shadow-sm ring-1 ring-inset ring-primary/10 dark:bg-primary/[0.12] dark:ring-primary/15"
                        : "border-transparent hover:bg-muted/60",
                    )}
                  >
                    <span
                      className={cn(
                        "mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md ring-1 ring-inset transition-colors",
                        isSelectingRace
                          ? "bg-primary/15 text-primary ring-primary/20"
                          : "bg-muted/60 text-muted-foreground ring-black/[0.04] dark:ring-white/[0.06]",
                      )}
                    >
                          <MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden />
                    </span>
                    <span className="min-w-0 flex-1 pt-0.5">
                      <span
                        className={cn(
                          "block min-w-0 truncate text-xs leading-snug",
                          isSelectingRace ? "font-semibold text-primary" : "font-medium text-foreground",
                        )}
                        title={
                          metadata
                            ? `${metadata.event_name} ${metadata.year}${metadata.circuit ? ` · ${metadata.circuit}` : ""}`
                            : undefined
                        }
                      >
                        {metadata ? (
                          <>
                            {metadata.event_name}
                            <span className="tabular-nums"> {metadata.year}</span>
                          </>
                        ) : (
                          "—"
                        )}
                      </span>
                      <span className="mt-0.5 block truncate text-[10px] leading-snug text-muted-foreground">
                        Change circuit
                      </span>
                    </span>
                  </button>
                </div>
                <div className="space-y-0.5" aria-label="Dashboard views">
                  {visibleTabs(aiComingSoon).map((tab) => {
                    const Icon = tab.Icon;
                    const active = activeTab === tab.id && !isSelectingRace;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        aria-label={tab.label}
                        onClick={() => {
                          mountTab(tab.id);
                          setActiveTab(tab.id);
                          setIsSelectingRace(false);
                        }}
                        className={cn(
                      "flex w-full items-center gap-1 rounded-lg border-l-[3px] py-1.5 pl-2 pr-2 transition-colors",
                          active
                            ? "border-primary bg-primary/[0.09] shadow-sm ring-1 ring-inset ring-primary/10 dark:bg-primary/[0.12] dark:ring-primary/15"
                            : "border-transparent hover:bg-muted/60",
                        )}
                      >
                        <span
                          className={cn(
                            "flex h-7 w-7 shrink-0 items-center justify-center rounded-md ring-1 ring-inset transition-colors",
                            active
                              ? "bg-primary/15 text-primary ring-primary/20"
                              : "bg-muted/60 text-muted-foreground ring-black/[0.04] dark:ring-white/[0.06]",
                          )}
                        >
                          <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
                        </span>
                        <span className="min-w-0 flex-1 text-left">
                          <span
                            className={cn(
                              "block min-w-0 truncate text-xs leading-snug",
                              active ? "font-semibold text-primary" : "font-medium text-foreground",
                            )}
                          >
                            {tab.label}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* App links: one row, twin compact chips (same active chrome as tabs) */}
              <div
                className="shrink-0 border-t border-border/40 bg-muted/[0.04] px-1.5 pb-1 pt-1 dark:border-border/45 dark:bg-muted/[0.06]"
                role="group"
                aria-label="App info"
              >
                <div className="flex gap-0.5">
                  {INFO_NAV.map((tab) => {
                    const active = activeTab === tab.id && !isSelectingRace;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        aria-label={`${tab.label}. ${tab.hint}`}
                        onClick={() => {
                          mountTab(tab.id);
                          setActiveTab(tab.id);
                          setIsSelectingRace(false);
                        }}
                        className={cn(
                          "flex min-h-[26px] min-w-0 flex-1 items-center justify-center rounded-md border-l-[3px] px-1 py-0.5 transition-colors",
                          active
                            ? "border-primary bg-primary/[0.09] shadow-sm ring-1 ring-inset ring-primary/10 dark:bg-primary/[0.12] dark:ring-primary/15"
                            : "border-transparent hover:bg-muted/60",
                        )}
                      >
                        <span
                          className={cn(
                            "shrink-0 text-center text-[9px] leading-none",
                            active ? "font-semibold text-primary" : "font-medium text-foreground",
                          )}
                        >
                          {tab.navLabel}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </nav>
          )}

        </div>
        )}
      </aside>

      {/* Main content */}
      <main
        className="relative flex min-h-0 flex-1 flex-col overflow-y-auto"
        style={{
          backgroundImage: isDark
            ? "radial-gradient(circle_at_10%_10%,rgba(225,6,0,0.11)_0%,transparent_42%),radial-gradient(circle_at_90%_90%,rgba(255,255,255,0.08)_0%,transparent_40%),linear-gradient(180deg,#1b2433_0%,#243045_100%)"
            : "radial-gradient(circle_at_10%_10%,rgba(225,6,0,0.10)_0%,transparent_42%),radial-gradient(circle_at_90%_90%,rgba(0,0,0,0.05)_0%,transparent_40%),linear-gradient(180deg,#f8fafc_0%,#eef2f7_100%)",
        }}
      >
        {restoringRace ? (
          <div className="flex h-full flex-col">
            <div className="flex shrink-0 justify-end px-4 pt-3">
              <ThemeToggle subtle />
            </div>
            <div className="flex flex-1 items-center justify-center">
              <div className="text-center space-y-2">
                <div className="animate-spin h-8 w-8 border-2 border-primary border-t-transparent rounded-full mx-auto" />
                <p className="text-sm text-muted-foreground">Restoring cached race...</p>
              </div>
            </div>
          </div>
        ) : !isLoaded ? (
          <div className="flex min-h-full w-full flex-col items-stretch">
            <div className="flex shrink-0 justify-end px-6 pt-4">
              <ThemeToggle subtle />
            </div>
            <div className="flex w-full flex-1 flex-col items-center py-4 pb-6">
              <div className="flex w-full max-w-[min(100%,112rem)] flex-1 flex-col items-stretch px-3 sm:px-5 lg:px-8 xl:px-10">
                <div className="flex flex-1 items-start justify-center">
                  <RacePickerPanel
                    title="Select a race"
                    subtitle="Choose a season and circuit to start the dashboard."
                  >
                    <RaceSelector onRaceLoaded={handleRaceLoaded} />
                  </RacePickerPanel>
                </div>
              </div>
            </div>
          </div>
        ) : (
          <>
            {/* Keep tabs mounted while changing circuit so returning does not remount / refetch. */}
            <div
              className={cn(
                "relative min-h-0",
                (isReplay || isInsightsShellTab) && "flex min-h-0 flex-1 flex-col",
                isReplay && "gap-0 p-4 sm:p-5 max-w-full",
                !isReplay && isInsightsShellTab &&
                  "flex w-full min-w-0 flex-1 flex-col overflow-hidden px-4 py-4 sm:px-6 sm:py-5 lg:px-8",
                !isReplay && activeTab === "settings" && "mx-auto max-w-6xl p-6",
                !isReplay && isInfoTab(activeTab) && "mx-auto w-full max-w-[min(100%,112rem)] p-6 lg:px-10",
                !isReplay
                  && !isInsightsShellTab
                  && activeTab !== "settings"
                  && !isInfoTab(activeTab)
                  && "mx-auto w-full max-w-[min(100%,112rem)] p-6 lg:px-10",
                isSelectingRace && "hidden",
              )}
            >
              {!isReplay && !isInsightsShellTab && (
                <motion.div
                  key={activeTab}
                  initial={{ opacity: 0, y: -10 }}
                  animate={{ opacity: 1, y: 0 }}
                  className="mb-6"
                >
                  {isInfoTab(activeTab) ? (
                    <div className="relative overflow-hidden rounded-xl border border-border/60 bg-card/95 px-4 py-2.5 text-center shadow-sm ring-1 ring-primary/[0.08] dark:bg-card/90 dark:ring-primary/15">
                      <div
                        className="pointer-events-none absolute inset-0 opacity-[0.4] dark:opacity-30"
                        style={{
                          backgroundImage:
                            "radial-gradient(ellipse 120% 80% at 0% 0%, hsl(var(--primary) / 0.1), transparent 55%), radial-gradient(ellipse 90% 70% at 100% 100%, hsl(32 90% 48% / 0.05), transparent 50%)",
                        }}
                      />
                      <div className="relative">
                        <h2 className="text-lg font-black uppercase tracking-wide text-foreground sm:text-xl">
                          {tabLabel(activeTab)}
                        </h2>
                      </div>
                    </div>
                  ) : (
                    <div className="relative overflow-hidden rounded-2xl border border-border/60 bg-card/95 px-4 py-3 shadow-lg shadow-black/[0.04] ring-1 ring-primary/[0.08] dark:bg-card/90 dark:shadow-black/25 dark:ring-primary/15 sm:px-5 sm:py-4">
                      <div
                        className="pointer-events-none absolute inset-0 opacity-[0.5] dark:opacity-35"
                        style={{
                          backgroundImage:
                            "radial-gradient(ellipse 120% 80% at 0% 0%, hsl(var(--primary) / 0.12), transparent 55%), radial-gradient(ellipse 90% 70% at 100% 100%, hsl(32 90% 48% / 0.06), transparent 50%)",
                        }}
                      />
                      <div className="pointer-events-none absolute -right-24 -top-24 h-56 w-56 rounded-full bg-primary/15 blur-3xl" />
                      <div className="relative text-left">
                        <h2 className="text-xl font-black uppercase tracking-wide text-foreground sm:text-2xl">
                          {tabLabel(activeTab)}
                        </h2>
                        <p className="mt-1 text-sm text-muted-foreground">
                          {activeTab === "settings"
                            ? "Model routing, usage, and spend overview."
                            : metadata
                            ? `${metadata.event_name} ${metadata.year}${metadata.circuit ? ` · ${metadata.circuit}` : ""}`
                            : "Selected race"}
                        </p>
                      </div>
                    </div>
                  )}
                </motion.div>
              )}

              <div
                className={cn(
                  "relative min-h-0",
                  isReplay && "flex min-h-0 flex-1 flex-col",
                  isInsightsShellTab && "z-[1] flex min-h-0 flex-1 flex-col",
                )}
              >
                {mountedTabs.includes("standings") && (
                  <div className={activeTab === "standings" ? "block" : "hidden"}>
                    <StandingsStrategyTab raceKey={raceKey} />
                  </div>
                )}
                {/* {mountedTabs.includes("qualifying") && (
                  <div className={activeTab === "qualifying" ? "block" : "hidden"}>
                    <QualifyingTab raceKey={raceKey} />
                  </div>
                )} */}
                {mountedTabs.includes("replay") && (
                  <div
                    className={
                      activeTab === "replay"
                        ? "flex min-h-0 flex-1 flex-col overflow-hidden"
                        : "hidden"
                    }
                  >
                    <ReplayTab raceKey={raceKey} isActive={activeTab === "replay"} />
                  </div>
                )}
                {mountedTabs.includes("engineer") && (
                  <div
                    className={
                      activeTab === "engineer"
                        ? "flex min-h-0 flex-1 flex-col overflow-hidden"
                        : "hidden"
                    }
                  >
                    <EngineerTab raceKey={raceKey} isActive={activeTab === "engineer"} />
                  </div>
                )}
                {mountedTabs.includes("race-summary") && (
                  <div
                    className={
                      activeTab === "race-summary" ? "flex min-h-0 flex-1 flex-col" : "hidden"
                    }
                  >
                    <RaceSummaryTab raceKey={raceKey} metadata={metadata} isActive={activeTab === "race-summary"} />
                  </div>
                )}
                {mountedTabs.includes("ai-insights") && (
                  <div
                    className={
                      activeTab === "ai-insights" ? "flex min-h-0 flex-1 flex-col" : "hidden"
                    }
                  >
                    <AIInsightsTab raceKey={raceKey} metadata={metadata} />
                  </div>
                )}
                {mountedTabs.includes("telemetry") && (
                  <div className={activeTab === "telemetry" ? "block" : "hidden"}>
                    <TelemetryTab raceKey={raceKey} totalLaps={metadata.total_laps} />
                  </div>
                )}
                {mountedTabs.includes("settings") && !aiComingSoon && (
                  <div className={activeTab === "settings" ? "block" : "hidden"}>
                    <SettingsTab isActive={activeTab === "settings"} />
                  </div>
                )}
                {mountedTabs.includes("about-me") && (
                  <div className={activeTab === "about-me" ? "block" : "hidden"}>
                    <AboutMePanel />
                  </div>
                )}
                {mountedTabs.includes("contact") && (
                  <div className={activeTab === "contact" ? "block" : "hidden"}>
                    <ContactPanel />
                  </div>
                )}
              </div>
            </div>

            {isSelectingRace && (
              <div className="flex min-h-full w-full items-start justify-center py-4 pb-8">
                <RacePickerPanel
                  title="Change circuit"
                  subtitle="Pick another season or circuit and load it."
                  headerAction={
                    <button
                      type="button"
                      onClick={() => setIsSelectingRace(false)}
                      className="rounded-lg border border-border/70 bg-background/90 px-3 py-2 text-xs font-semibold text-foreground shadow-sm ring-1 ring-inset ring-black/[0.04] transition-colors hover:bg-muted dark:bg-card/60 dark:ring-white/[0.06]"
                    >
                      Back to dashboard
                    </button>
                  }
                >
                  <RaceSelector onRaceLoaded={handleRaceLoaded} />
                </RacePickerPanel>
              </div>
            )}
          </>
        )}
      </main>
    </div>
  );
}
