"use client";

import type { ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import { cn } from "@/lib/utils";

type Props = {
  title: string;
  children: ReactNode;
};

/** Shared rose callout for LLM failures (matches Race Summary unavailable styling). */
export function LlmFailureCallout({ title, children }: Props) {
  return (
    <section
      className="relative overflow-hidden rounded-2xl border border-rose-500/25 bg-gradient-to-br from-rose-500/[0.09] via-primary/[0.07] to-muted/[0.2] p-4 shadow-md ring-1 ring-inset ring-black/[0.04] dark:border-rose-500/30 dark:from-rose-500/[0.12] dark:via-primary/[0.1] dark:to-muted/[0.15] dark:ring-white/[0.06] sm:p-5"
      role="alert"
    >
      <div
        className="pointer-events-none absolute -right-10 -top-10 h-28 w-28 rounded-full bg-rose-500/15 blur-2xl dark:bg-rose-500/20"
        aria-hidden
      />
      <div className="relative flex items-start gap-3 sm:gap-4">
        <div
          className={cn(
            "flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-background/50 text-rose-600 ring-1 ring-rose-500/25",
            "dark:bg-background/30 dark:text-rose-400 dark:ring-rose-500/35",
          )}
        >
          <AlertTriangle className="h-4 w-4" aria-hidden />
        </div>
        <div className="min-w-0 flex-1">
          <h3 className="text-balance text-base font-semibold leading-snug tracking-tight text-foreground sm:text-lg">
            {title}
          </h3>
          <div className="mt-2 text-xs leading-relaxed text-muted-foreground sm:text-sm">{children}</div>
        </div>
      </div>
    </section>
  );
}
