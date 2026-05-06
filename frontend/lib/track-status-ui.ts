/** Hex colors for session track status (aligned with replay frame `status`). */
export const TRACK_STATUS_COLORS: Record<string, string> = {
  Green: "#22c55e",
  Yellow: "#eab308",
  "Safety Car": "#f97316",
  "Red Flag": "#ef4444",
  VSC: "#a855f7",
  "VSC Ending": "#a855f7",
};

const BANNER_LABEL: Record<string, string> = {
  Green: "GREEN",
  Yellow: "YELLOW",
  "Safety Car": "SAFETY CAR",
  "Red Flag": "RED FLAG",
  VSC: "VIRTUAL SAFETY CAR",
  "VSC Ending": "VSC ENDING",
};

export function trackStatusHex(status: string | undefined | null): string {
  const s = status ?? "Green";
  return TRACK_STATUS_COLORS[s] ?? "#6b7280";
}

export function trackStatusIsDisrupted(status: string | undefined | null): boolean {
  return !!status && status !== "Green";
}

export function trackStatusBannerLabel(status: string | undefined | null): string {
  const s = status ?? "Green";
  return BANNER_LABEL[s] ?? s.replace(/\s+/g, " ").toUpperCase();
}

function hexRgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ];
}

/** Tailwind classes for the floating session-status banner. */
export function trackStatusBannerClass(status: string): string {
  switch (status) {
    case "Red Flag":
      return "border-2 border-red-600 bg-red-500/15 text-red-950 shadow-md motion-safe:animate-pulse dark:border-red-500 dark:bg-red-950/40 dark:text-red-200";
    case "Safety Car":
      return "border-2 border-orange-600 bg-orange-500/12 text-orange-950 shadow-md dark:border-orange-500 dark:bg-orange-950/40 dark:text-orange-200";
    case "VSC":
    case "VSC Ending":
      return "border-2 border-purple-600 bg-purple-500/12 text-purple-950 shadow-md dark:border-purple-400 dark:bg-purple-950/45 dark:text-purple-200";
    case "Yellow":
      return "border-2 border-yellow-700 bg-yellow-400/30 text-yellow-950 shadow-md dark:border-yellow-500 dark:bg-yellow-950/35 dark:text-yellow-200";
    default:
      return "border-2 border-amber-600/80 bg-amber-500/20 text-amber-950 dark:bg-amber-950/35 dark:text-amber-200";
  }
}

/** Full-width toolbar strip under the replay header — tint for high-severity only; Yellow/SC use neutral bar + colored chip. */
export function trackStatusRibbonBarClass(status: string | undefined | null): string {
  const s = status ?? "Green";
  switch (s) {
    case "Green":
      return "border-b-green-500/40 bg-green-500/[0.10] dark:border-b-green-500/45 dark:bg-green-950/30";
    case "Yellow":
    case "Safety Car":
      return "border-b-border/30 bg-muted/10 dark:border-border/40 dark:bg-muted/12";
    case "Red Flag":
      return "border-b-red-500/45 bg-red-600/[0.12] dark:border-b-red-500/50 dark:bg-red-950/40 motion-safe:animate-pulse";
    case "VSC":
    case "VSC Ending":
      return "border-b-purple-500/40 bg-purple-600/[0.10] dark:border-b-purple-400/45 dark:bg-purple-950/35";
    default:
      return "border-b-border/30 bg-muted/10";
  }
}

/** Compact chip for toolbars (Replay ribbon, etc.). */
export function trackStatusRibbonClass(status: string): string {
  switch (status) {
    case "Green":
      return "border-green-500/45 bg-green-500/10 text-green-600 dark:border-green-500/50 dark:bg-green-500/15 dark:text-green-400";
    case "Red Flag":
      return "border-2 border-red-600 bg-red-500/12 text-red-950 shadow-sm motion-safe:animate-pulse dark:border-red-500 dark:bg-red-950/40 dark:text-red-200";
    case "Safety Car":
      return "border-2 border-orange-600 bg-orange-500/12 text-orange-950 shadow-sm dark:border-orange-500 dark:bg-orange-950/40 dark:text-orange-200";
    case "VSC":
    case "VSC Ending":
      return "border-2 border-purple-600 bg-purple-500/12 text-purple-950 shadow-sm dark:border-purple-400 dark:bg-purple-950/45 dark:text-purple-200";
    case "Yellow":
      return "border-2 border-yellow-700 bg-yellow-400/25 text-yellow-950 shadow-sm dark:border-yellow-500 dark:bg-yellow-950/35 dark:text-yellow-200";
    default:
      return "text-foreground border-border bg-muted";
  }
}

/**
 * Session-state cue on the track canvas. Use `tint` right after the background/static map so cars
 * stay sharp; use `frame` after drawing cars/labels so the border reads on top.
 */
/** `replay` = main map: no canvas tint/frame for Yellow / SC (ribbon is enough). */
export type TrackStatusCanvasVariant = "full" | "mini-map" | "replay";

export function applyTrackStatusCanvasEffect(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  status: string | undefined | null,
  layer: "tint" | "frame",
  variant: TrackStatusCanvasVariant = "full",
): void {
  if (!status || status === "Green") return;
  if (variant === "replay" && (status === "Yellow" || status === "Safety Car")) {
    return;
  }
  const hex = TRACK_STATUS_COLORS[status];
  if (!hex) return;
  const [r, g, b] = hexRgb(hex);
  const isRed = status === "Red Flag";
  const yellowCorner = variant === "mini-map" && status === "Yellow";
  ctx.save();
  if (layer === "tint") {
    if (yellowCorner) {
      const bw = Math.min(64, Math.max(40, w * 0.2));
      const bh = Math.min(30, Math.max(22, h * 0.12));
      ctx.fillStyle = `rgba(${r},${g},${b},0.22)`;
      ctx.beginPath();
      if (typeof ctx.roundRect === "function") {
        ctx.roundRect(3, 3, bw, bh, 4);
      } else {
        ctx.rect(3, 3, bw, bh);
      }
      ctx.fill();
    } else {
      const alpha = isRed ? 0.13 : status === "Safety Car" ? 0.085 : status === "Yellow" ? 0.07 : 0.08;
      ctx.fillStyle = `rgba(${r},${g},${b},${alpha})`;
      ctx.fillRect(0, 0, w, h);
    }
  } else if (yellowCorner) {
    // Full inset frame so the cue stays inside the mini-map canvas (corner-only stroke read as “outside the box”).
    ctx.strokeStyle = hex;
    ctx.lineWidth = 2.25;
    const inset = 3;
    ctx.strokeRect(inset, inset, w - inset * 2, h - inset * 2);
  } else {
    ctx.strokeStyle = hex;
    ctx.lineWidth = isRed ? 5 : 3.5;
    ctx.strokeRect(2.5, 2.5, w - 5, h - 5);
    if (isRed) {
      ctx.strokeStyle = `rgba(${r},${g},${b},0.5)`;
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(9, 9, w - 18, h - 18);
      ctx.setLineDash([]);
    }
  }
  ctx.restore();
}
