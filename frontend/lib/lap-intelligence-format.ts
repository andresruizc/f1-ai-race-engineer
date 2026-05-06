/**
 * Humanize lap event strings from markdown / API (e.g. "[position_change] ANT P5 -> P4").
 * Keeps optional leading "Lap N: " prefix.
 */

const TAG_LABELS: Record<string, string> = {
  position_change: "Position change",
  overtake: "Overtake",
  undercut: "Undercut",
  overcut: "Overcut",
  track_status_change: "Track status",
  race_control: "Race control",
  drs_state: "DRS",
  drs_enabled: "DRS enabled",
  drs_disabled: "DRS disabled",
  pit_stop: "Pit stop",
  pit_in: "Pit in",
  pit_out: "Pit out",
  safety_car: "Safety Car",
  vsc: "VSC",
  red_flag: "Red flag",
  penalty: "Penalty",
  incident: "Incident",
  retirement: "Retirement",
  dnf: "DNF",
  fastest_lap: "Fastest lap",
  personal_best: "Personal best",
  qualifying_mode: "Qualifying",
  start: "Race start",
  lap_complete: "Lap complete",
};

const LAP_PREFIX_RE = /^(Lap\s+\d+:\s*)/i;
const LEADING_TAG_RE = /^\[([a-z0-9_]+)\]\s*/i;

function titleCaseTag(tag: string): string {
  return tag
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function humanizeLapEventText(text: string): string {
  let t = text.trim();
  if (!t) return t;

  let lapPrefix = "";
  const lapMatch = t.match(LAP_PREFIX_RE);
  if (lapMatch) {
    lapPrefix = lapMatch[1];
    t = t.slice(lapMatch[0].length).trim();
  }

  const tags: string[] = [];
  for (;;) {
    const tm = t.match(LEADING_TAG_RE);
    if (!tm) break;
    tags.push(tm[1].toLowerCase());
    t = t.slice(tm[0].length).trim();
  }

  if (tags.length === 0) {
    return lapPrefix ? `${lapPrefix}${t}` : t;
  }

  const primary = tags[0];
  const label = TAG_LABELS[primary] ?? titleCaseTag(primary);
  if (t) {
    return lapPrefix ? `${lapPrefix}${label}: ${t}` : `${label}: ${t}`;
  }
  return lapPrefix ? `${lapPrefix}${label}` : label;
}
