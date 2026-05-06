import { cn } from "@/lib/utils";

type AIBadgeProps = {
  title?: string;
  className?: string;
};

/** Uniform primary “AI” chip + pulse animation (see `animate-ai-badge-live` in tailwind.config). */
export function AIBadge({ title = "AI-powered", className }: AIBadgeProps) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-md border border-primary bg-primary px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-widest text-primary-foreground animate-ai-badge-live motion-reduce:animate-none",
        className,
      )}
      title={title}
    >
      AI
    </span>
  );
}
