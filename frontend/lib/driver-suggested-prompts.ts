/** Rotation interval for suggested-question chips (Driver Insights, Engineer chat). */
export const SUGGESTED_PROMPT_ROTATE_MS = 5200;

export function possessiveDriverLabel(driverCode: string): { who: string; whose: string } {
  const raw = driverCode.trim();
  const isNamed = raw.length >= 2;
  const code = isNamed ? raw.toUpperCase() : "";
  const who = isNamed ? code : "the selected driver";
  const whose = isNamed ? `${code}'s` : "the selected driver's";
  return { who, whose };
}

/** Post-race Driver Insights Q&A — one driver, markdown context. */
export function buildPostRaceQaPrompts(driverCode: string): string[] {
  const { who, whose } = possessiveDriverLabel(driverCode);
  return [
    `How did ${whose} race strategy play out — pit timing and track position?`,
    `Summarize ${whose} tyre stints: compounds, lengths, and any pace or degradation trend.`,
    `Which on-track battles or rival interactions mattered most for ${whose} final result?`,
    `Did any safety car or VSC phase help or hurt ${who}?`,
    `How did ${whose} pit stops compare to immediate rivals in timing and undercut/overcut risk?`,
  ];
}

/** Live race engineer chat — focused driver + current lap / replay snapshot. */
export function buildEngineerChatPrompts(driverCode: string): string[] {
  const { who, whose } = possessiveDriverLabel(driverCode);
  return [
    `What's the gap to the car ahead and behind ${who}?`,
    `Should we pit soon — tyre life, track position, and rivals for ${who}?`,
    `How is ${whose} pace trending; are we gaining or losing time?`,
    `Who is the main threat behind ${who}, and what's their tyre situation?`,
    `What are ${whose} current compound, tyre age, and stint length?`,
  ];
}
