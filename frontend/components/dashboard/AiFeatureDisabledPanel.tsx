"use client";

import { motion } from "framer-motion";
import { KeyRound, Sparkles } from "lucide-react";
import { useAiCapabilities } from "@/lib/ai-capabilities-context";
import { LLM_PROVIDER_ENV_VARS, type LlmProviderId } from "@/lib/llm-preferences";
import { cn } from "@/lib/utils";

/** Set in `.env.local` to make the README line a direct link (e.g. `https://github.com/org/repo/blob/main/README.md`). */
const README_URL = process.env.NEXT_PUBLIC_GITHUB_README_URL?.trim() || undefined;

export type AiFeatureDisabledVariant = "full" | "compact" | "embedded" | "engineer";

type Props = {
  variant?: AiFeatureDisabledVariant;
  /** Short label for the feature (e.g. "Lap Intelligence"). */
  featureLabel?: string;
  className?: string;
};

function keyHint(keys: Partial<Record<LlmProviderId, boolean>> | null | undefined): string {
  if (keys == null) {
    return `${LLM_PROVIDER_ENV_VARS.openai} or ${LLM_PROVIDER_ENV_VARS.anthropic}`;
  }
  const ha = keys.anthropic === true;
  const ho = keys.openai === true;
  if (ho && !ha) return LLM_PROVIDER_ENV_VARS.openai;
  if (ha && !ho) return LLM_PROVIDER_ENV_VARS.anthropic;
  return `${LLM_PROVIDER_ENV_VARS.openai} or ${LLM_PROVIDER_ENV_VARS.anthropic}`;
}

export function AiFeatureDisabledPanel({
  variant = "full",
  featureLabel,
  className,
}: Props) {
  const { providerApiKeysConfigured } = useAiCapabilities();
  const isEngineer = variant === "engineer";
  const isCompact = variant === "compact" || variant === "embedded" || isEngineer;

  return (
    <motion.div
      initial={{ opacity: 0, y: variant === "full" ? 8 : 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
      className={cn(
        "relative overflow-hidden rounded-2xl border border-border/60 bg-gradient-to-br from-card via-card to-muted/[0.35] text-foreground shadow-sm ring-1 ring-inset ring-black/[0.04] dark:from-card/95 dark:via-card/90 dark:to-muted/15 dark:border-border/55 dark:ring-white/[0.06]",
        variant === "full" && "mx-auto max-w-md px-6 py-10 sm:max-w-lg sm:px-8",
        variant === "embedded" && "rounded-xl px-4 py-6 sm:px-5 sm:py-7",
        variant === "compact" && "rounded-xl px-3 py-6",
        isEngineer && "rounded-lg px-2.5 py-4",
        className,
      )}
      role="status"
      aria-live="polite"
    >
      <div
        className="pointer-events-none absolute -right-8 -top-12 h-40 w-40 rounded-full bg-primary/[0.07] blur-2xl dark:bg-primary/[0.12]"
        aria-hidden
      />
      <div
        className="pointer-events-none absolute -bottom-10 -left-10 h-36 w-36 rounded-full bg-[#E10600]/[0.06] blur-2xl dark:bg-[#E10600]/[0.10]"
        aria-hidden
      />

      <div
        className={cn(
          "relative flex flex-col items-center text-center",
          !isCompact && "gap-5",
          isCompact && !isEngineer && "gap-3",
          isEngineer && "gap-2",
        )}
      >
        <div className="flex items-center gap-2">
          <span
            className={cn(
              "flex items-center justify-center rounded-2xl border border-primary/25 bg-primary/[0.10] text-primary shadow-sm ring-1 ring-inset ring-primary/10 dark:bg-primary/[0.14] dark:ring-primary/15",
              isEngineer && "h-9 w-9 rounded-xl",
              isCompact && !isEngineer && "h-11 w-11",
              !isCompact && "h-14 w-14",
            )}
            aria-hidden
          >
            <KeyRound
              className={cn(
                isEngineer && "h-4 w-4",
                isCompact && !isEngineer && "h-5 w-5",
                !isCompact && "h-7 w-7",
              )}
              strokeWidth={1.75}
            />
          </span>
          <span
            className={cn(
              "inline-flex items-center gap-1 rounded-full border border-border/60 bg-muted/40 font-bold uppercase tracking-widest text-muted-foreground dark:bg-muted/25",
              isEngineer ? "px-1.5 py-0.5 text-[8px]" : "px-2 py-0.5 text-[9px]",
            )}
          >
            <Sparkles className={cn("text-primary", isEngineer ? "h-2.5 w-2.5" : "h-3 w-3")} aria-hidden />
            AI
          </span>
        </div>

        <div className={cn("space-y-2", isEngineer && "space-y-1.5")}>
          <h3
            className={cn(
              "font-bold tracking-tight text-foreground",
              isEngineer && "text-xs sm:text-sm",
              isCompact && !isEngineer && "text-sm sm:text-base",
              !isCompact && "text-lg sm:text-xl",
            )}
          >
            API key required
          </h3>
          <p
            className={cn(
              "leading-relaxed text-muted-foreground",
              isEngineer && "text-[10px] sm:text-[11px] leading-snug",
              isCompact && !isEngineer && "text-[11px] sm:text-xs",
              !isCompact && "text-sm",
            )}
          >
            {featureLabel ? (
              <>
                <span className="font-medium text-foreground/90">{featureLabel}</span> needs an LLM API key.{" "}
              </>
            ) : (
              <>LLM-powered features need an API key configured on the server.</>
            )}{" "}
            Add{" "}
            <code className="rounded bg-muted/80 px-1 py-0.5 font-mono text-[0.7em] text-foreground/90 dark:bg-muted/50">
              {keyHint(providerApiKeysConfigured)}
            </code>{" "}
            to the API process environment (for example{" "}
            <code className="rounded bg-muted/80 px-1 py-0.5 font-mono text-[0.7em] text-foreground/90 dark:bg-muted/50">.env</code>{" "}
            next to <code className="rounded bg-muted/80 px-1 py-0.5 font-mono text-[0.7em] text-foreground/90 dark:bg-muted/50">config/settings.yaml</code>
            ), restart the API, then use <span className="font-medium text-foreground/90">Settings → Override</span> to pick the same provider.
          </p>
          <p
            className={cn(
              "pt-1 leading-relaxed text-muted-foreground",
              isEngineer && "pt-0 text-[9px] sm:text-[10px] leading-snug",
              isCompact && !isEngineer && "text-[10px] sm:text-[11px]",
              !isCompact && "text-xs",
            )}
          >
            Need more detail? See the{" "}
            {README_URL ? (
              <a
                href={README_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="font-semibold text-primary underline-offset-2 hover:underline"
              >
                README
              </a>
            ) : (
              <span className="font-semibold text-foreground/85">README</span>
            )}{" "}
            in this project&apos;s GitHub repository for setup, providers, and environment variables.
          </p>
        </div>
      </div>
    </motion.div>
  );
}
