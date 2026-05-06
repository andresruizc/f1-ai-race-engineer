"use client";

import { cn } from "@/lib/utils";

type DashboardPanelErrorProps = {
  message: string;
  onRetry: () => void;
  /** `fill` = full-height tab (replay / engineer). `centered` = modest min-height (e.g. qualifying). */
  variant?: "fill" | "centered";
};

export function DashboardPanelError({ message, onRetry, variant = "fill" }: DashboardPanelErrorProps) {
  return (
    <div
      className={cn(
        "flex w-full items-center justify-center p-4 sm:p-5",
        variant === "fill" && "h-full min-h-0 flex-1",
        variant === "centered" && "min-h-[min(14rem,42vh)]",
      )}
    >
      <div className="w-full max-w-sm rounded-lg border border-red-500/30 bg-red-500/[0.06] px-3 py-2.5 text-center text-red-600 shadow-sm ring-1 ring-inset ring-red-500/20 dark:text-red-400">
        <p className="text-xs font-medium leading-snug">{message}</p>
        <button
          type="button"
          onClick={onRetry}
          className="mt-2 rounded-md border border-red-500/45 bg-red-500/10 px-3 py-1 text-[11px] font-semibold text-red-600 transition hover:bg-red-500/15 dark:text-red-400"
        >
          Retry
        </button>
      </div>
    </div>
  );
}
