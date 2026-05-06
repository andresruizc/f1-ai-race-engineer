"use client";

import { useEffect, useState } from "react";
import { AiFeatureDisabledPanel } from "@/components/dashboard/AiFeatureDisabledPanel";
import { dashboardApi, type AIInsightItem } from "@/lib/dashboard-api";
import { useAiCapabilities } from "@/lib/ai-capabilities-context";

export default function SectionInsightsCard({
  section,
  title,
}: {
  section: "overview" | "standings_strategy" | "telemetry";
  title: string;
}) {
  const { aiEnabled } = useAiCapabilities();
  const [insights, setInsights] = useState<AIInsightItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (aiEnabled !== true) {
      if (aiEnabled === false) {
        setInsights([]);
        setLoading(false);
        setError(null);
      }
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    dashboardApi.aiInsightsSection(section)
      .then((res) => {
        if (cancelled) return;
        setInsights(res.insights ?? []);
      })
      .catch((err: Error) => {
        if (cancelled) return;
        setError(err.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [section, aiEnabled]);

  return (
    <div className="rounded-xl border border-border bg-card p-4 space-y-2">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">🧠 {title}</h3>
        <span className="text-[10px] uppercase tracking-wide text-muted-foreground">AI</span>
      </div>
      {aiEnabled === false && (
        <AiFeatureDisabledPanel variant="embedded" featureLabel={`${title} insights`} />
      )}
      {aiEnabled === null && (
        <p className="text-xs text-muted-foreground">Checking AI configuration…</p>
      )}
      {aiEnabled === true && loading && (
        <p className="text-xs text-muted-foreground">Generating section insights...</p>
      )}
      {aiEnabled === true && error && (
        <p className="text-xs text-red-500">
          Failed to load insights: {error}
          {error.includes("No race loaded")
            ? " (Load a race again from 'Change Circuit' if backend restarted.)"
            : ""}
        </p>
      )}
      {aiEnabled === true && !loading && !error && insights.length === 0 && (
        <p className="text-xs text-muted-foreground">No insights available for this section yet.</p>
      )}
      {aiEnabled === true && !loading && !error && insights.slice(0, 3).map((insight, idx) => (
        <div key={`${insight.title}-${idx}`} className="rounded-lg border border-border/70 bg-muted/30 p-2.5">
          <p className="text-xs font-semibold">{insight.title}</p>
          <p className="text-xs text-muted-foreground mt-1">{insight.summary}</p>
        </div>
      ))}
    </div>
  );
}
