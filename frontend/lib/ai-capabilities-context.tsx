"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { readAiComingSoonFlag } from "@/lib/ai-coming-soon";
import { dashboardApi, type DashboardCapabilities } from "@/lib/dashboard-api";
import { LLM_PREFS_CHANGED } from "@/lib/llm-preferences";

export type AiCapabilitiesContextValue = {
  /** `null` while the first capabilities request is in flight. */
  aiServerEnabled: boolean | null;
  /** Build-time public mode: AI UI is visible but non-interactive (no LLM calls). */
  aiComingSoon: boolean;
  /** Server has AI configured and the app is not in coming-soon mode. */
  aiUsable: boolean;
  /**
   * Back-compat for existing tabs: `null` while capabilities load, then whether LLM-backed
   * flows should run (server AI on and not in coming-soon mode).
   */
  aiEnabled: boolean | null;
  /** Per-provider env key presence on the API server; `null` until loaded. */
  providerApiKeysConfigured: DashboardCapabilities["provider_api_keys_configured"] | null;
  /**
   * Base LLM provider/model from the API server (`llm` in settings.yaml). `null` until loaded or
   * if the response omitted the field (older API).
   */
  serverDefaultLlm: DashboardCapabilities["default_llm"] | null;
  refresh: () => void;
};

const AiCapabilitiesContext = createContext<AiCapabilitiesContextValue | null>(null);

const AI_COMING_SOON_BUILD = readAiComingSoonFlag();

export function AiCapabilitiesProvider({ children }: { children: ReactNode }) {
  const [aiServerEnabled, setAiServerEnabled] = useState<boolean | null>(null);
  const [runtimeAiComingSoon, setRuntimeAiComingSoon] = useState(false);
  const [providerApiKeysConfigured, setProviderApiKeysConfigured] = useState<
    DashboardCapabilities["provider_api_keys_configured"] | null
  >(null);
  const [serverDefaultLlm, setServerDefaultLlm] = useState<
    DashboardCapabilities["default_llm"] | null
  >(null);

  const refresh = useCallback(() => {
    dashboardApi
      .capabilities()
      .then((r) => {
        setAiServerEnabled(Boolean(r.ai_enabled));
        setProviderApiKeysConfigured(r.provider_api_keys_configured ?? {});
        setServerDefaultLlm(r.default_llm ?? null);
      })
      .catch(() => {
        setAiServerEnabled(false);
        setProviderApiKeysConfigured({});
        setServerDefaultLlm(null);
      });
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    let cancelled = false;
    fetch("/runtime-config.json", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((cfg: { AI_COMING_SOON?: boolean } | null) => {
        if (cancelled || !cfg || cfg.AI_COMING_SOON !== true) return;
        setRuntimeAiComingSoon(true);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const onPrefs = () => refresh();
    window.addEventListener(LLM_PREFS_CHANGED, onPrefs);
    const onStorage = (e: StorageEvent) => {
      if (
        e.key === "f1_llm_pref_mode"
        || e.key === "f1_llm_provider"
        || e.key === "f1_llm_model"
      ) {
        refresh();
      }
    };
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(LLM_PREFS_CHANGED, onPrefs);
      window.removeEventListener("storage", onStorage);
    };
  }, [refresh]);

  const aiComingSoon = AI_COMING_SOON_BUILD || runtimeAiComingSoon;
  const hasAnthropicOrOpenAiKey =
    providerApiKeysConfigured?.anthropic === true
    || providerApiKeysConfigured?.openai === true;
  const aiEnabled =
    aiServerEnabled === null || providerApiKeysConfigured === null
      ? null
      : aiServerEnabled === true && !aiComingSoon && hasAnthropicOrOpenAiKey;
  const aiUsable = aiEnabled === true;

  const value = useMemo(
    () => ({
      aiServerEnabled,
      aiComingSoon,
      aiUsable,
      aiEnabled,
      providerApiKeysConfigured,
      serverDefaultLlm,
      refresh,
    }),
    [
      aiServerEnabled,
      aiComingSoon,
      aiUsable,
      aiEnabled,
      providerApiKeysConfigured,
      serverDefaultLlm,
      refresh,
    ],
  );

  return (
    <AiCapabilitiesContext.Provider value={value}>{children}</AiCapabilitiesContext.Provider>
  );
}

export function useAiCapabilities(): AiCapabilitiesContextValue {
  const ctx = useContext(AiCapabilitiesContext);
  if (!ctx) {
    throw new Error("useAiCapabilities must be used within AiCapabilitiesProvider");
  }
  return ctx;
}
