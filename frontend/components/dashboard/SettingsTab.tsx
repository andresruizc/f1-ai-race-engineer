"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  dashboardApi,
  type LlmUsageCall,
  type LlmUsageProfileRollup,
  type LlmUsageTotals,
  type LlmUsageSummary,
} from "@/lib/dashboard-api";
import { useAiCapabilities } from "@/lib/ai-capabilities-context";
import {
  coerceModelToAllowed,
  inferDefaultProviderFromApiKeys,
  isLlmProviderId,
  LLM_PROVIDER_ENV_VARS,
  loadLlmPreferences,
  MODELS_BY_PROVIDER,
  pickDefaultModelForProvider,
  saveLlmPreferences,
  type LlmProviderId,
} from "@/lib/llm-preferences";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Activity,
  BarChart3,
  Coins,
  Cpu,
  Inbox,
  Send,
  Table2,
} from "lucide-react";

const CHART_TOOLTIP = {
  contentStyle: {
    backgroundColor: "hsl(var(--card))",
    border: "1px solid hsl(var(--border))",
    borderRadius: 8,
    fontSize: 12,
  },
} as const;

const PIE_COLORS = ["hsl(var(--primary))", "hsl(199 75% 52%)"];

/** Background poll for session usage while Settings is open (hidden tabs pause). */
const USAGE_POLL_MS = 15_000;

/** Maps config profile id → short label for chart axes (full id stays in tooltips). */
const PROFILE_AXIS_LABEL: Record<string, string> = {
  main: "Race engineer",
  router: "Router",
  direct: "Direct chat",
  ai_insights: "Driver Insights",
  race_summary: "Race Summary",
  replay_lap_summary: "Replay laps",
};

function axisLabelForProfile(id: string): string {
  return PROFILE_AXIS_LABEL[id] ?? id.replace(/_/g, " ");
}

function tokenPieData(totals: LlmUsageTotals): { name: string; label: string; value: number }[] {
  const rows = [
    { name: "Input", label: "Prompt (input)", value: totals.prompt_tokens },
    { name: "Output", label: "Completion (output)", value: totals.completion_tokens },
  ];
  return rows.filter((r) => r.value > 0);
}

function profileBarData(byProfile: Record<string, LlmUsageProfileRollup>) {
  return Object.entries(byProfile)
    .map(([profile, row]) => ({
      profileFull: profile,
      calls: row.calls,
    }))
    .sort((a, b) => b.calls - a.calls);
}

function profileCostBarData(byProfile: Record<string, LlmUsageProfileRollup>) {
  return Object.entries(byProfile)
    .map(([profile, row]) => ({
      profileFull: profile,
      cost:
        row.cost_known_calls > 0 && typeof row.cost_usd_sum === "number" ? row.cost_usd_sum : 0,
      calls: row.calls,
      knownCalls: row.cost_known_calls,
    }))
    .filter((r) => r.calls > 0)
    .sort((a, b) => b.cost - a.cost);
}

function costActivitySeries(calls: LlmUsageCall[]) {
  const chronological = [...calls].sort(
    (a, b) => new Date(a.at).getTime() - new Date(b.at).getTime(),
  );
  let cumulative = 0;
  return chronological.map((c, i) => {
    if (c.cost_usd != null) cumulative += c.cost_usd;
    return {
      time: c.at.slice(11, 19),
      cumulative,
      callIndex: i + 1,
      callTotal: chronological.length,
    };
  });
}

function fmtUsd(n: number | null | undefined): string {
  if (n == null || Number.isNaN(n)) return "—";
  if (n < 0.01 && n > 0) return `<$0.01`;
  return new Intl.NumberFormat(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 4 }).format(n);
}

function LlmModelPreferencesCard() {
  const { refresh, providerApiKeysConfigured, serverDefaultLlm } = useAiCapabilities();
  const [mode, setMode] = useState<"server" | "custom">("server");
  const [provider, setProvider] = useState<LlmProviderId>("anthropic");
  const [model, setModel] = useState("");
  const [applyMsg, setApplyMsg] = useState<string | null>(null);

  const keysLoading = providerApiKeysConfigured === null;
  const selectedProviderKeyOk = providerApiKeysConfigured?.[provider] === true;

  useEffect(() => {
    const p = loadLlmPreferences();
    setMode(p.mode);
    setProvider(p.provider);
    const allowed = coerceModelToAllowed(p.provider, p.model);
    setModel(allowed || pickDefaultModelForProvider(p.provider));
  }, []);

  /** After capabilities load, align Override provider/model with keys actually present (and persist). */
  useEffect(() => {
    if (providerApiKeysConfigured === null) return;
    const ha = providerApiKeysConfigured.anthropic === true;
    const ho = providerApiKeysConfigured.openai === true;
    const prefs = loadLlmPreferences();
    if (ho && !ha) {
      const nextModel = coerceModelToAllowed("openai", prefs.model);
      if (prefs.provider === "openai" && prefs.model === nextModel) return;
      setProvider("openai");
      setModel(nextModel);
      saveLlmPreferences({ mode: prefs.mode, provider: "openai", model: nextModel });
      return;
    }
    if (ha && !ho) {
      const nextModel = coerceModelToAllowed("anthropic", prefs.model);
      if (prefs.provider === "anthropic" && prefs.model === nextModel) return;
      setProvider("anthropic");
      setModel(nextModel);
      saveLlmPreferences({ mode: prefs.mode, provider: "anthropic", model: nextModel });
      return;
    }
  }, [providerApiKeysConfigured]);

  const onProviderChange = (np: LlmProviderId) => {
    setProvider(np);
    const opts = MODELS_BY_PROVIDER[np];
    const stillValid = opts.some((o) => o.id === model);
    if (!stillValid) setModel(opts[0]?.id ?? "");
  };

  const onApply = () => {
    if (mode === "custom" && !keysLoading && !selectedProviderKeyOk) return;
    if (mode === "server") {
      const sp = serverDefaultLlm?.provider?.trim().toLowerCase() ?? "";
      const sm = serverDefaultLlm?.model?.trim() ?? "";
      const storedProvider: LlmProviderId = isLlmProviderId(sp) ? sp : provider;
      saveLlmPreferences({
        mode: "server",
        provider: storedProvider,
        model: sm || model,
      });
    } else {
      const m = coerceModelToAllowed(provider, model || pickDefaultModelForProvider(provider));
      saveLlmPreferences({
        mode: "custom",
        provider,
        model: m,
      });
      setModel(m);
    }
    setApplyMsg(mode === "server" ? "Using server defaults on the next request." : "Preferences saved for this browser.");
    refresh();
    window.setTimeout(() => setApplyMsg(null), 4000);
  };

  const serverProv = serverDefaultLlm?.provider?.trim() ?? "";
  const serverMod = serverDefaultLlm?.model?.trim() ?? "";

  return (
    <Card className="relative overflow-hidden border-border/60 bg-card/90 shadow-md ring-1 ring-black/[0.03] dark:border-border/50 dark:bg-card/85 dark:ring-white/[0.04]">
      <div
        className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-primary/35 to-transparent"
        aria-hidden
      />
      <CardHeader className="relative space-y-0 p-3 pb-2">
        <div className="flex min-w-0 flex-row items-start gap-2.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-primary/20 to-primary/5 text-primary ring-1 ring-primary/15">
            <Cpu className="h-4 w-4" strokeWidth={2} />
          </div>
          <div className="min-w-0 flex-1">
            <CardTitle className="text-sm font-semibold tracking-tight text-foreground">Model &amp; provider</CardTitle>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-2.5 p-3 pt-0">
        <div className="space-y-2" role="radiogroup" aria-label="Browser LLM routing">
          <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-transparent px-1 py-0.5 hover:bg-muted/30">
            <input
              type="radio"
              name="llm-browser-mode"
              className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-primary"
              checked={mode === "server"}
              onChange={() => setMode("server")}
            />
            <span className="min-w-0">
              <span className="block text-sm font-medium text-foreground">Use API server default</span>
            </span>
          </label>
          <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-transparent px-1 py-0.5 hover:bg-muted/30">
            <input
              type="radio"
              name="llm-browser-mode"
              className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-primary"
              checked={mode === "custom"}
              onChange={() => {
                setMode("custom");
                if (providerApiKeysConfigured === null) return;
                const nextP = inferDefaultProviderFromApiKeys(
                  providerApiKeysConfigured,
                  serverDefaultLlm?.provider,
                );
                setProvider(nextP);
                setModel((prev) => coerceModelToAllowed(nextP, prev));
              }}
            />
            <span className="min-w-0">
              <span className="block text-sm font-medium text-foreground">Override in this browser</span>
            </span>
          </label>
        </div>

        {mode === "custom" ? (
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="space-y-1">
              <label htmlFor="llm-provider" className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">
                Provider
              </label>
              <select
                id="llm-provider"
                className="h-9 w-full rounded-md border border-border/80 bg-background px-2.5 text-sm shadow-sm ring-1 ring-black/[0.03] transition-shadow focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:ring-white/[0.04]"
                value={provider}
                onChange={(e) => onProviderChange(e.target.value as LlmProviderId)}
              >
                <option value="anthropic">Anthropic</option>
                <option value="openai">OpenAI</option>
              </select>
            </div>
            <div className="space-y-1">
              <label htmlFor="llm-model" className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">
                Model
              </label>
              <select
                id="llm-model"
                className="h-9 w-full rounded-md border border-border/80 bg-background px-2.5 text-sm shadow-sm ring-1 ring-black/[0.03] transition-shadow focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:ring-white/[0.04]"
                value={model || pickDefaultModelForProvider(provider)}
                onChange={(e) => setModel(e.target.value)}
              >
                {MODELS_BY_PROVIDER[provider].map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>
            <div
              className={cn(
                "sm:col-span-2 rounded-md border px-2.5 py-2 text-[10px] leading-snug",
                keysLoading || selectedProviderKeyOk
                  ? "border-border/60 bg-muted/15 text-muted-foreground"
                  : "border-destructive/30 bg-destructive/[0.06] text-destructive",
              )}
            >
              {keysLoading ? (
                <span>Checking which API keys the server has configured…</span>
              ) : selectedProviderKeyOk ? (
                <span className="text-foreground">
                  <code className="rounded-md bg-muted/80 px-1.5 py-0.5 font-mono text-[10px]">{LLM_PROVIDER_ENV_VARS[provider]}</code>{" "}
                  is set on the API server. You can apply this override.
                </span>
              ) : (
                <span>
                  The API server does not have{" "}
                  <code className="rounded-md bg-destructive/10 px-1.5 py-0.5 font-mono text-[10px]">{LLM_PROVIDER_ENV_VARS[provider]}</code>{" "}
                  in its environment. Add it to the server&apos;s <code className="font-mono">.env</code>, restart the API,
                  then reload this page.
                </span>
              )}
            </div>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-1.5 border-t border-border/50 pt-2.5">
          <Button
            type="button"
            size="sm"
            onClick={onApply}
            disabled={mode === "custom" && (keysLoading || !selectedProviderKeyOk)}
            className="h-7 px-2.5 text-xs font-semibold shadow-sm"
          >
            Apply
          </Button>
        </div>
        {applyMsg ? (
          <p className="rounded-md bg-primary/5 px-2 py-1.5 text-[11px] font-medium text-primary ring-1 ring-primary/15">
            {applyMsg}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}

type SettingsTabProps = {
  /** When false, usage polling is paused (e.g. another dashboard tab is selected). */
  isActive?: boolean;
};

export default function SettingsTab({ isActive = true }: SettingsTabProps) {
  const [data, setData] = useState<LlmUsageSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  /** `true` on first render when `isActive` so we do not duplicate the initial `load()` with a silent poll. */
  const skipSilentOnFirstActiveRef = useRef(isActive);

  const load = useCallback(async (options?: { silent?: boolean }) => {
    const silent = options?.silent === true;
    if (!silent) {
      setErr(null);
      setLoading(true);
    }
    try {
      const d = await dashboardApi.llmUsage();
      setData(d);
      if (silent) setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed to load usage");
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!isActive) {
      skipSilentOnFirstActiveRef.current = false;
      return;
    }

    if (skipSilentOnFirstActiveRef.current) {
      skipSilentOnFirstActiveRef.current = false;
    } else {
      void load({ silent: true });
    }

    const poll = () => {
      if (document.visibilityState !== "visible") return;
      void load({ silent: true });
    };
    const id = window.setInterval(poll, USAGE_POLL_MS);
    const onVisibility = () => {
      if (document.visibilityState === "visible" && isActive) void load({ silent: true });
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [load, isActive]);

  const pieRows = useMemo(() => (data ? tokenPieData(data.totals) : []), [data]);
  const pieTotal = useMemo(() => pieRows.reduce((sum, r) => sum + r.value, 0), [pieRows]);
  const profileRows = useMemo(() => (data ? profileBarData(data.totals.by_profile) : []), [data]);
  const profileCostRows = useMemo(() => (data ? profileCostBarData(data.totals.by_profile) : []), [data]);
  const costActivityRows = useMemo(() => (data ? costActivitySeries(data.recent_calls) : []), [data]);

  return (
    <div className="mx-auto max-w-5xl space-y-8 pb-16">
      {loading ? (
        <Card className="border-dashed border-border/70 bg-muted/[0.12] dark:bg-muted/10">
          <CardContent
            className="flex min-h-[min(18rem,45vh)] flex-col items-center justify-center gap-4 px-4 py-12"
            role="status"
            aria-live="polite"
            aria-busy="true"
          >
            <div className="relative">
              <div className="h-12 w-12 animate-spin rounded-full border-2 border-primary/30 border-t-primary" />
              <Activity className="absolute left-1/2 top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 text-primary/80" />
            </div>
            <div className="space-y-1 text-center">
              <p className="text-sm font-semibold text-foreground">Loading usage &amp; pricing…</p>
              <p className="mx-auto max-w-sm text-xs leading-relaxed text-muted-foreground">
                Fetching spend, token totals, per-surface rollups, and the reference price table — usually under a second.
              </p>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {!loading && err ? (
        <p className="rounded-md border border-destructive/30 bg-destructive/[0.06] px-3 py-2 text-sm text-destructive">
          {err}
        </p>
      ) : null}

      {!loading ? (
        <>
          {data ? (
            <>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div className="group relative overflow-hidden rounded-2xl border border-border/55 bg-gradient-to-br from-card to-amber-500/[0.06] p-4 shadow-sm ring-1 ring-amber-500/10 transition-shadow hover:shadow-md dark:from-card/90">
                  <div className="absolute -right-6 -top-6 h-24 w-24 rounded-full bg-amber-500/15 blur-2xl transition-opacity group-hover:opacity-100" />
                  <div className="relative flex items-start justify-between gap-2">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Est. spend</p>
                    <Coins className="h-4 w-4 text-amber-600/80 dark:text-amber-400/90" />
                  </div>
                  <p className="relative mt-2 text-3xl font-black tabular-nums tracking-tight text-foreground">
                    {fmtUsd(data.display_total_cost_usd)}
                  </p>
                  <p className="relative mt-1 text-[10px] text-muted-foreground">When the provider returned a price</p>
                </div>
                <div className="group relative overflow-hidden rounded-2xl border border-border/55 bg-gradient-to-br from-card to-muted/20 p-4 shadow-sm ring-1 ring-black/[0.03] transition-shadow hover:shadow-md dark:from-card/90 dark:to-muted/10 dark:ring-white/[0.05]">
                  <div className="absolute -right-6 -top-6 h-24 w-24 rounded-full bg-primary/10 blur-2xl transition-opacity group-hover:opacity-100" />
                  <div className="relative flex items-start justify-between gap-2">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">API calls</p>
                    <Activity className="h-4 w-4 text-primary/70" />
                  </div>
                  <p className="relative mt-2 text-3xl font-black tabular-nums tracking-tight text-foreground">{data.totals.calls}</p>
                  <p className="relative mt-1 text-[10px] text-muted-foreground">Completed LLM round-trips</p>
                </div>
                <div className="group relative overflow-hidden rounded-2xl border border-border/55 bg-gradient-to-br from-card to-sky-500/[0.05] p-4 shadow-sm ring-1 ring-sky-500/10 transition-shadow hover:shadow-md dark:from-card/90">
                  <div className="absolute -right-6 -top-6 h-24 w-24 rounded-full bg-sky-500/10 blur-2xl transition-opacity group-hover:opacity-100" />
                  <div className="relative flex items-start justify-between gap-2">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Input tokens</p>
                    <Inbox className="h-4 w-4 text-sky-600/75 dark:text-sky-400/85" />
                  </div>
                  <p className="relative mt-2 text-3xl font-black tabular-nums tracking-tight text-foreground">
                    {data.totals.prompt_tokens.toLocaleString()}
                  </p>
                  <p className="relative mt-1 text-[10px] text-muted-foreground">Prompt / context volume</p>
                </div>
                <div className="group relative overflow-hidden rounded-2xl border border-border/55 bg-gradient-to-br from-card to-violet-500/[0.06] p-4 shadow-sm ring-1 ring-violet-500/10 transition-shadow hover:shadow-md dark:from-card/90">
                  <div className="absolute -right-6 -top-6 h-24 w-24 rounded-full bg-violet-500/10 blur-2xl transition-opacity group-hover:opacity-100" />
                  <div className="relative flex items-start justify-between gap-2">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Output tokens</p>
                    <Send className="h-4 w-4 text-violet-600/75 dark:text-violet-400/85" />
                  </div>
                  <p className="relative mt-2 text-3xl font-black tabular-nums tracking-tight text-foreground">
                    {data.totals.completion_tokens.toLocaleString()}
                  </p>
                  <p className="relative mt-1 text-[10px] text-muted-foreground">Model completions</p>
                </div>
              </div>

          {data.totals.calls > 0 ? (
            <div className="space-y-5">
              <div className="flex items-center gap-2">
                <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary ring-1 ring-primary/15">
                  <BarChart3 className="h-4 w-4" strokeWidth={2} />
                </span>
                <div>
                  <h4 className="text-sm font-semibold tracking-tight text-foreground">Cost &amp; usage detail</h4>
                  <p className="text-[11px] text-muted-foreground">
                    Spend by profile and over time, plus token mix and call volume by surface.
                  </p>
                </div>
              </div>
              <div className="grid gap-4 lg:grid-cols-2 lg:items-stretch">
                <Card className="flex h-full min-h-0 flex-col overflow-hidden border-border/55 bg-card/90 shadow-sm ring-1 ring-black/[0.02] dark:ring-white/[0.04]">
                  <CardHeader className="shrink-0 space-y-1 p-4 pb-2">
                    <CardTitle className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Token mix</CardTitle>
                    <p className="text-[10px] leading-relaxed text-muted-foreground">
                      Prompt vs completion tokens for this session (typical chats use far more input than output).
                    </p>
                  </CardHeader>
                  <CardContent className="flex min-h-0 flex-1 flex-col p-4 pt-0">
                  <div className="flex min-h-[220px] w-full flex-1 items-center justify-center rounded-xl bg-muted/25 ring-1 ring-inset ring-border/40 dark:bg-muted/15">
                    {pieRows.length > 0 ? (
                      <div className="mx-auto h-full w-full max-w-[280px] min-w-0">
                        <ResponsiveContainer width="100%" height="100%">
                        <PieChart>
                          <Pie
                            data={pieRows}
                            dataKey="value"
                            nameKey="label"
                            cx="50%"
                            cy="50%"
                            innerRadius={52}
                            outerRadius={78}
                            paddingAngle={2}
                          >
                            {pieRows.map((_, i) => (
                              <Cell key={i} fill={PIE_COLORS[i % PIE_COLORS.length]} stroke="hsl(var(--background))" strokeWidth={2} />
                            ))}
                          </Pie>
                          <Tooltip
                            contentStyle={CHART_TOOLTIP.contentStyle}
                            formatter={(value, _name, item) => {
                              const v = typeof value === "number" ? value : Number(value);
                              const pct = pieTotal > 0 && !Number.isNaN(v) ? ((v / pieTotal) * 100).toFixed(1) : "—";
                              const row = item?.payload as { label?: string } | undefined;
                              return [`${Number.isNaN(v) ? "—" : v.toLocaleString()} (${pct}% of session)`, row?.label ?? "Tokens"];
                            }}
                          />
                        </PieChart>
                        </ResponsiveContainer>
                      </div>
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-xs text-muted-foreground">
                        No token breakdown yet
                      </div>
                    )}
                  </div>
                  <div className="mt-3 flex shrink-0 flex-wrap justify-center gap-x-4 gap-y-2 text-[10px]">
                    {pieRows.map((row, i) => {
                      const pct = pieTotal > 0 ? ((row.value / pieTotal) * 100).toFixed(1) : "0";
                      return (
                        <div key={row.name} className="flex flex-col items-center gap-0.5 sm:flex-row sm:items-center sm:gap-1.5">
                          <span className="flex items-center gap-1.5">
                            <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: PIE_COLORS[i % PIE_COLORS.length] }} />
                            <span className="text-muted-foreground">{row.label}</span>
                          </span>
                          <span className="font-semibold tabular-nums text-foreground sm:ml-0">
                            {row.value.toLocaleString()}
                            <span className="ml-1 font-normal text-muted-foreground">({pct}%)</span>
                          </span>
                        </div>
                      );
                    })}
                  </div>
                  {pieTotal > 0 ? (
                    <p className="mt-3 shrink-0 text-center text-[10px] text-muted-foreground">
                      Combined: <span className="font-semibold tabular-nums text-foreground">{pieTotal.toLocaleString()}</span>{" "}
                      tokens in this session
                    </p>
                  ) : null}
                  </CardContent>
                </Card>

                <Card className="flex h-full min-h-0 flex-col overflow-hidden border-border/55 bg-card/90 shadow-sm ring-1 ring-black/[0.02] dark:ring-white/[0.04]">
                  <CardHeader className="shrink-0 space-y-1 p-4 pb-2">
                    <CardTitle className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Calls by profile</CardTitle>
                    <p className="text-[10px] leading-relaxed text-muted-foreground">
                      Which part of the app issued each call (same totals as the summary cards above).
                    </p>
                  </CardHeader>
                  <CardContent className="flex min-h-0 flex-1 flex-col p-4 pt-0">
                  <div className="flex min-h-[220px] w-full flex-1 items-center justify-center rounded-xl bg-muted/25 px-1 ring-1 ring-inset ring-border/40 dark:bg-muted/15">
                    {profileRows.length > 0 ? (
                      <div className="h-full w-full min-w-0">
                        <ResponsiveContainer width="100%" height="100%">
                        <BarChart
                          layout="vertical"
                          data={profileRows}
                          margin={{ left: 0, right: 8, top: 8, bottom: 28 }}
                        >
                          <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" horizontal={false} />
                          <XAxis
                            type="number"
                            stroke="hsl(var(--muted-foreground))"
                            fontSize={10}
                            tickLine={false}
                            allowDecimals={false}
                            label={{
                              value: "Number of calls",
                              position: "insideBottom",
                              offset: -14,
                              fill: "hsl(var(--muted-foreground))",
                              fontSize: 10,
                            }}
                          />
                          <YAxis
                            type="category"
                            dataKey="profileFull"
                            width={118}
                            stroke="hsl(var(--muted-foreground))"
                            fontSize={9}
                            tickLine={false}
                            tickMargin={4}
                            tickFormatter={(id: string) => axisLabelForProfile(id)}
                          />
                          <Tooltip
                            contentStyle={CHART_TOOLTIP.contentStyle}
                            formatter={(value) =>
                              value == null
                                ? "—"
                                : `${typeof value === "number" ? value.toLocaleString() : value} calls in this session`
                            }
                            labelFormatter={(_, payload) => {
                              const p = payload?.[0]?.payload as { profileFull?: string } | undefined;
                              if (!p?.profileFull) return "";
                              return `${axisLabelForProfile(p.profileFull)} · ${p.profileFull}`;
                            }}
                          />
                          <Bar dataKey="calls" name="Calls" fill="hsl(var(--primary))" radius={[0, 4, 4, 0]} maxBarSize={28} />
                        </BarChart>
                        </ResponsiveContainer>
                      </div>
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-xs text-muted-foreground">
                        No profile breakdown yet
                      </div>
                    )}
                  </div>
                  </CardContent>
                </Card>
              </div>

              <div className="grid gap-4 lg:grid-cols-2 lg:items-stretch">
                <Card className="flex h-full min-h-0 flex-col overflow-hidden border-border/55 bg-card/90 shadow-sm ring-1 ring-black/[0.02] dark:ring-white/[0.04]">
                  <CardHeader className="shrink-0 space-y-1 p-4 pb-2">
                    <CardTitle className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Est. cost by profile</CardTitle>
                    <p className="text-[10px] leading-relaxed text-muted-foreground">
                      Added-up spend per app area when a price was available for the call; otherwise the bar stays at $0.
                    </p>
                  </CardHeader>
                  <CardContent className="flex min-h-0 flex-1 flex-col p-4 pt-0">
                  <div className="flex min-h-[220px] w-full flex-1 items-center justify-center rounded-xl bg-muted/25 px-1 ring-1 ring-inset ring-border/40 dark:bg-muted/15">
                    {profileCostRows.length > 0 ? (
                      <div className="h-full w-full min-w-0">
                        <ResponsiveContainer width="100%" height="100%">
                        <BarChart
                          layout="vertical"
                          data={profileCostRows}
                          margin={{ left: 0, right: 8, top: 8, bottom: 28 }}
                        >
                          <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" horizontal={false} />
                          <XAxis
                            type="number"
                            stroke="hsl(var(--muted-foreground))"
                            fontSize={10}
                            tickLine={false}
                            tickFormatter={(v) => (v >= 1 ? `$${v.toFixed(2)}` : `$${v}`)}
                            label={{
                              value: "Estimated spend (USD)",
                              position: "insideBottom",
                              offset: -14,
                              fill: "hsl(var(--muted-foreground))",
                              fontSize: 10,
                            }}
                          />
                          <YAxis
                            type="category"
                            dataKey="profileFull"
                            width={118}
                            stroke="hsl(var(--muted-foreground))"
                            fontSize={9}
                            tickLine={false}
                            tickMargin={4}
                            tickFormatter={(id: string) => axisLabelForProfile(id)}
                          />
                          <Tooltip
                            contentStyle={CHART_TOOLTIP.contentStyle}
                            formatter={(value, _n, item) => {
                              const p = item?.payload as { knownCalls?: number; calls?: number } | undefined;
                              const c = p?.calls ?? 0;
                              const k = p?.knownCalls ?? 0;
                              const extra =
                                c > 0 && k < c
                                  ? ` — priced ${k} of ${c} calls`
                                  : c > 0 && k === c
                                    ? ` — all ${c} calls priced`
                                    : "";
                              return [`${fmtUsd(typeof value === "number" ? value : Number(value))}${extra}`, "Subtotal"];
                            }}
                            labelFormatter={(_, payload) => {
                              const p = payload?.[0]?.payload as { profileFull?: string } | undefined;
                              if (!p?.profileFull) return "";
                              return `${axisLabelForProfile(p.profileFull)} · ${p.profileFull}`;
                            }}
                          />
                          <Bar dataKey="cost" name="Spend" fill="hsl(32 90% 48%)" radius={[0, 4, 4, 0]} maxBarSize={28} />
                        </BarChart>
                        </ResponsiveContainer>
                      </div>
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-xs text-muted-foreground">
                        No profile breakdown yet
                      </div>
                    )}
                  </div>
                  </CardContent>
                </Card>

                <Card className="flex h-full min-h-0 flex-col overflow-hidden border-border/55 bg-card/90 shadow-sm ring-1 ring-black/[0.02] dark:ring-white/[0.04]">
                  <CardHeader className="shrink-0 space-y-1 p-4 pb-2">
                    <CardTitle className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Cumulative cost</CardTitle>
                    <p className="text-[10px] leading-relaxed text-muted-foreground">
                      Spend climbs only on calls that had a price; flat segments mean a call had no cost attached yet.
                    </p>
                  </CardHeader>
                  <CardContent className="flex min-h-0 flex-1 flex-col p-4 pt-0">
                  <div className="flex min-h-[220px] w-full flex-1 items-center justify-center rounded-xl bg-muted/25 px-1 ring-1 ring-inset ring-border/40 dark:bg-muted/15">
                    {costActivityRows.length > 0 ? (
                      <div className="h-full w-full min-w-0">
                        <ResponsiveContainer width="100%" height="100%">
                        <AreaChart data={costActivityRows} margin={{ left: 2, right: 8, top: 8, bottom: 22 }}>
                          <defs>
                            <linearGradient id="settingsCostFill" x1="0" y1="0" x2="0" y2="1">
                              <stop offset="0%" stopColor="hsl(32 90% 48%)" stopOpacity={0.4} />
                              <stop offset="100%" stopColor="hsl(32 90% 48%)" stopOpacity={0.02} />
                            </linearGradient>
                          </defs>
                          <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                          <XAxis
                            dataKey="time"
                            stroke="hsl(var(--muted-foreground))"
                            fontSize={9}
                            tickLine={false}
                            interval="preserveStartEnd"
                            minTickGap={24}
                            label={{
                              value: "Call time (UTC)",
                              position: "insideBottom",
                              offset: -12,
                              fill: "hsl(var(--muted-foreground))",
                              fontSize: 10,
                            }}
                          />
                          <YAxis
                            stroke="hsl(var(--muted-foreground))"
                            fontSize={10}
                            tickLine={false}
                            width={52}
                            tickFormatter={(v) =>
                              v >= 1 ? `$${v.toFixed(2)}` : v >= 0.01 ? `$${v.toFixed(3)}` : `$${v}`
                            }
                            label={{
                              value: "Running total",
                              angle: -90,
                              position: "insideLeft",
                              fill: "hsl(var(--muted-foreground))",
                              fontSize: 10,
                              offset: 6,
                            }}
                          />
                          <Tooltip
                            contentStyle={CHART_TOOLTIP.contentStyle}
                            formatter={(value) => [
                              fmtUsd(typeof value === "number" ? value : Number(value)),
                              "Spend so far (priced calls)",
                            ]}
                            labelFormatter={(label, payload) => {
                              const p = payload?.[0]?.payload as { callIndex?: number; callTotal?: number } | undefined;
                              const idx = p?.callIndex;
                              const tot = p?.callTotal;
                              const head = idx && tot ? `Row #${idx} of ${tot} · ` : "";
                              return `${head}UTC ${label}`;
                            }}
                          />
                          <Area
                            type="monotone"
                            dataKey="cumulative"
                            name="Cumulative cost"
                            stroke="hsl(32 90% 48%)"
                            strokeWidth={2}
                            fill="url(#settingsCostFill)"
                          />
                        </AreaChart>
                        </ResponsiveContainer>
                      </div>
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-xs text-muted-foreground">No activity yet</div>
                    )}
                  </div>
                  </CardContent>
                </Card>
              </div>
            </div>
          ) : null}

          {data.recent_calls.length > 0 ? (
            <Card className="border-border/55 bg-card/90 shadow-sm ring-1 ring-black/[0.02] dark:ring-white/[0.04]">
              <CardHeader className="flex flex-row items-center gap-3 space-y-0 p-5 pb-3">
                <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-muted/50 text-foreground ring-1 ring-border/50">
                  <Table2 className="h-4 w-4" strokeWidth={2} />
                </span>
                <div>
                  <CardTitle className="text-base font-semibold tracking-tight">Recent calls</CardTitle>
                  <p className="text-[11px] text-muted-foreground">Per-call tokens, spend, and model id for this session.</p>
                </div>
              </CardHeader>
              <CardContent className="p-5 pt-0">
              <div className="overflow-hidden rounded-xl border border-border/50 bg-muted/10 ring-1 ring-inset ring-black/[0.03] dark:bg-muted/5 dark:ring-white/[0.04]">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[32rem] text-left text-[11px]">
                  <thead>
                    <tr className="border-b border-border/60 bg-muted/30 text-muted-foreground dark:bg-muted/20">
                      <th className="px-3 py-2.5 pr-2 font-semibold">Time (UTC)</th>
                      <th className="py-2.5 pr-2 font-semibold">Profile</th>
                      <th className="py-2.5 pr-2 font-semibold">In / out</th>
                      <th className="py-2.5 pr-2 font-semibold">Cost</th>
                      <th className="px-3 py-2.5 font-semibold">Model</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.recent_calls.map((c, i) => (
                      <tr
                        key={`${c.at}-${i}`}
                        className={cn(
                          "border-b border-border/25 align-top transition-colors last:border-0 hover:bg-muted/25",
                          i % 2 === 1 && "bg-muted/[0.08]",
                        )}
                      >
                        <td className="px-3 py-2 pr-2 font-mono text-muted-foreground">{c.at.slice(11, 19)}</td>
                        <td className="py-2 pr-2 align-top" title={c.profile}>
                          <span className="block font-medium text-foreground">{axisLabelForProfile(c.profile)}</span>
                          <span className="mt-0.5 block font-mono text-[10px] text-muted-foreground">{c.profile}</span>
                        </td>
                        <td className="py-2 pr-2 tabular-nums">
                          {c.prompt_tokens.toLocaleString()} / {c.completion_tokens.toLocaleString()}
                        </td>
                        <td className="py-2 pr-2 tabular-nums">{fmtUsd(c.cost_usd)}</td>
                        <td className="max-w-[12rem] truncate px-3 py-2 font-mono text-[10px] text-muted-foreground" title={c.model}>
                          {c.model}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              </div>
              </CardContent>
            </Card>
          ) : (
            <Card className="border-dashed border-border/60 bg-muted/[0.08] dark:bg-muted/5">
              <CardContent className="py-10 text-center">
                <p className="text-sm text-muted-foreground">No LLM calls recorded yet in this session.</p>
              </CardContent>
            </Card>
          )}
            </>
          ) : null}
        </>
      ) : null}

      <LlmModelPreferencesCard />

      {!loading && data ? (
        <Card className="border-border/55 bg-card/90 shadow-sm ring-1 ring-black/[0.02] dark:ring-white/[0.04]">
          <CardHeader className="flex flex-row items-center gap-3 space-y-0 p-5 pb-3">
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-amber-500/15 text-amber-700 ring-1 ring-amber-500/20 dark:text-amber-400">
              <Coins className="h-4 w-4" strokeWidth={2} />
            </span>
            <div>
              <CardTitle className="text-base font-semibold tracking-tight">Reference pricing</CardTitle>
              <p className="text-[11px] text-muted-foreground">
                USD per 1M tokens for the models exposed in Settings above (Anthropic, OpenAI). Estimates only —
                your invoice is authoritative.
              </p>
            </div>
          </CardHeader>
          <CardContent className="p-5 pt-0">
            {data.pricing_reference.length === 0 ? (
              <p className="rounded-lg border border-border/50 bg-muted/15 px-3 py-3 text-xs leading-relaxed text-muted-foreground">
                No reference rows returned from the server.
              </p>
            ) : (
              <div className="overflow-hidden rounded-xl border border-border/50 bg-muted/10 ring-1 ring-inset ring-black/[0.03] dark:bg-muted/5 dark:ring-white/[0.04]">
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[36rem] text-left text-[11px]">
                    <thead>
                      <tr className="border-b border-border/60 bg-muted/30 text-muted-foreground dark:bg-muted/20">
                        <th className="px-3 py-2.5 pr-2 font-semibold">Provider</th>
                        <th className="py-2.5 pr-2 font-semibold">Model / match</th>
                        <th className="py-2.5 pr-2 font-semibold">Input</th>
                        <th className="py-2.5 pr-2 font-semibold">Output</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.pricing_reference.map((row, ri) => (
                        <tr
                          key={row.match}
                          className={cn(
                            "border-b border-border/25 transition-colors last:border-0 hover:bg-muted/25",
                            ri % 2 === 1 && "bg-muted/[0.08]",
                          )}
                        >
                          <td className="px-3 py-2 pr-2 font-medium text-foreground">{row.provider ?? "—"}</td>
                          <td className="py-2 pr-2">
                            <span className="font-medium text-foreground">{row.display}</span>
                            <span className="ml-1 font-mono text-[10px] text-muted-foreground">({row.match})</span>
                          </td>
                          <td className="py-2 pr-2 tabular-nums">${row.input_usd_per_1m_tokens}</td>
                          <td className="py-2 pr-2 tabular-nums">${row.output_usd_per_1m_tokens}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
