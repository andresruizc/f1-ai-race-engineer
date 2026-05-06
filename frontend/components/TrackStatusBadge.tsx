"use client";

interface Props {
  status: string;
}

const STATUS_STYLES: Record<string, { ring: string; label: string }> = {
  Green: {
    ring: "border-2 border-green-600 bg-green-500/12 text-green-900 dark:border-green-500 dark:bg-green-950/40 dark:text-green-200",
    label: "GREEN",
  },
  Yellow: {
    ring: "border-2 border-yellow-700 bg-yellow-400/25 text-yellow-950 dark:border-yellow-500 dark:bg-yellow-950/35 dark:text-yellow-200",
    label: "YELLOW",
  },
  "Safety Car": {
    ring: "border-2 border-orange-600 bg-orange-500/12 text-orange-950 dark:border-orange-500 dark:bg-orange-950/40 dark:text-orange-200",
    label: "SAFETY CAR",
  },
  VSC: {
    ring: "border-2 border-purple-600 bg-purple-500/12 text-purple-950 dark:border-purple-400 dark:bg-purple-950/45 dark:text-purple-200",
    label: "VSC",
  },
  "VSC Ending": {
    ring: "border-2 border-purple-600 bg-purple-500/12 text-purple-950 dark:border-purple-400 dark:bg-purple-950/45 dark:text-purple-200",
    label: "VSC ENDING",
  },
  "Red Flag": {
    ring: "border-2 border-red-600 bg-red-500/12 text-red-950 dark:border-red-500 dark:bg-red-950/40 dark:text-red-200",
    label: "RED FLAG",
  },
};

export default function TrackStatusBadge({ status }: Props) {
  const style = STATUS_STYLES[status] ?? {
    ring: "border-2 border-border bg-muted text-foreground",
    label: status.toUpperCase(),
  };

  return (
    <span
      className={`inline-flex items-center rounded-full px-3 py-1 text-xs font-bold shadow-sm ${style.ring}`}
    >
      {style.label}
    </span>
  );
}
