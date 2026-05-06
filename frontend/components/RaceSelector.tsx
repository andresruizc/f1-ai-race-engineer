"use client";

import { useEffect, useState, type CSSProperties } from "react";
import { getSchedule, loadRace } from "@/lib/api";
import type { Driver, RaceMetadata, RaceScheduleEntry } from "@/lib/types";

interface Props {
  onRaceLoaded: (metadata: RaceMetadata, selectedDriver: string) => void;
}

const ALLOWED_YEARS = [2026, 2025, 2024, 2023] as const;
const YEARS = [...ALLOWED_YEARS];

const COUNTRY_TO_ISO: Record<string, string> = {
  Bahrain: "BH",
  "Saudi Arabia": "SA",
  Australia: "AU",
  Japan: "JP",
  China: "CN",
  USA: "US",
  "United States": "US",
  Italy: "IT",
  Monaco: "MC",
  Canada: "CA",
  Spain: "ES",
  Austria: "AT",
  UK: "GB",
  "United Kingdom": "GB",
  Hungary: "HU",
  Belgium: "BE",
  Netherlands: "NL",
  Azerbaijan: "AZ",
  Singapore: "SG",
  Mexico: "MX",
  Brazil: "BR",
  Qatar: "QA",
  "United Arab Emirates": "AE",
  "Abu Dhabi": "AE",
  France: "FR",
  Germany: "DE",
  Turkey: "TR",
  Portugal: "PT",
  Russia: "RU",
};

const TRACK_THEMES = [
  ["#190f2b", "#38276b", "#d8315b"],
  ["#0b1d2d", "#154a7d", "#2f9cff"],
  ["#1e130c", "#9a5d1f", "#ffd166"],
  ["#0b2725", "#0f766e", "#14b8a6"],
  ["#2b0a1f", "#7a1f53", "#ef5da8"],
  ["#1b1b1b", "#3f3f46", "#a1a1aa"],
];

const TRACK_PATHS = [
  "M16 50 C24 22, 56 18, 70 34 C84 50, 70 74, 48 76 C28 78, 16 66, 20 54 C22 48, 30 46, 36 52 C42 58, 39 66, 31 66",
  "M18 58 C18 32, 40 20, 62 22 C82 24, 88 42, 76 54 C68 62, 54 62, 46 68 C38 74, 24 72, 22 62",
  "M22 26 C42 16, 66 20, 78 34 C90 48, 84 70, 64 74 C52 76, 44 70, 36 60 C30 52, 26 42, 22 26",
  "M14 44 C22 24, 40 18, 60 22 C78 26, 88 40, 84 56 C80 70, 64 78, 46 74 C28 70, 18 58, 14 44",
  "M18 30 C30 18, 52 18, 68 26 C82 34, 86 50, 74 60 C64 68, 48 66, 38 74 C30 80, 18 72, 20 60",
  "M18 62 C14 42, 24 24, 46 20 C64 16, 82 24, 84 42 C86 58, 72 70, 54 70 C40 70, 34 62, 26 56 C20 52, 18 56, 18 62",
];

const TRACK_PATH_BY_KEY: Record<string, string> = {
  bahrain: "M20 60 C18 40, 28 26, 48 22 C66 18, 80 28, 82 44 C84 56, 74 66, 60 70 C48 74, 36 72, 30 64 C26 58, 26 50, 32 46 C38 42, 44 44, 46 50",
  jeddah: "M18 70 C16 48, 20 30, 34 22 C50 14, 70 18, 80 30 C88 40, 86 54, 76 62 C66 70, 50 70, 42 78 C36 84, 22 82, 18 70",
  melbourne: "M24 30 C40 18, 62 18, 76 30 C88 40, 88 58, 74 68 C62 76, 46 74, 36 66 C28 60, 20 48, 24 30",
  suzuka: "M22 26 C38 16, 58 18, 70 30 C78 38, 78 50, 68 58 C60 64, 46 64, 40 70 C34 76, 24 74, 24 64 C24 56, 34 52, 40 48 C48 42, 42 34, 30 34",
  shanghai: "M18 34 C30 20, 52 18, 68 24 C82 30, 88 44, 82 56 C76 68, 58 74, 44 70 C30 66, 20 56, 20 46 C20 40, 24 36, 30 36",
  miami: "M18 52 C20 32, 36 22, 58 22 C74 22, 84 32, 82 46 C80 58, 66 66, 52 66 C44 66, 38 72, 30 74 C20 76, 14 66, 18 52",
  imola: "M20 60 C18 44, 26 28, 42 22 C60 14, 80 24, 82 42 C84 56, 70 68, 54 70 C44 72, 36 70, 30 64 C24 58, 24 54, 30 50 C36 46, 42 48, 44 54",
  monaco: "M26 30 C40 18, 60 20, 68 34 C74 44, 70 56, 58 62 C48 68, 34 66, 30 56 C28 50, 34 46, 40 44 C46 42, 46 36, 40 34 C34 32, 30 34, 26 30",
  montreal: "M18 62 C18 44, 28 30, 44 24 C60 18, 78 22, 84 36 C88 48, 80 62, 66 68 C56 72, 44 72, 34 68 C24 64, 18 64, 18 62",
  barcelona: "M20 48 C22 30, 36 20, 56 20 C72 20, 84 30, 82 44 C80 56, 66 64, 52 64 C42 64, 34 70, 26 72 C20 74, 16 62, 20 48",
  spielberg: "M24 34 C38 22, 58 22, 72 30 C84 38, 86 52, 76 60 C66 68, 50 68, 40 62 C30 56, 22 48, 24 34",
  silverstone: "M16 54 C18 34, 34 22, 54 22 C72 22, 86 32, 86 48 C86 62, 72 72, 54 72 C42 72, 34 66, 26 60 C20 56, 14 60, 16 54",
  budapest: "M22 60 C20 44, 28 30, 42 24 C56 18, 74 22, 82 34 C88 44, 84 58, 72 66 C62 72, 48 72, 38 66 C30 62, 24 68, 22 60",
  spa: "M18 30 C30 20, 50 18, 66 24 C82 30, 88 44, 84 58 C80 70, 66 78, 50 76 C36 74, 26 64, 24 52 C22 44, 26 38, 34 36",
  zandvoort: "M24 34 C38 20, 60 20, 74 34 C84 44, 82 58, 70 66 C60 72, 46 72, 36 66 C28 60, 22 48, 24 34",
  monza: "M18 58 C16 44, 22 30, 36 24 C52 18, 72 20, 82 32 C90 42, 88 56, 76 64 C64 72, 46 72, 34 66 C24 62, 20 66, 18 58",
  baku: "M16 62 C14 42, 22 26, 40 20 C58 14, 78 20, 84 34 C90 46, 84 62, 70 70 C56 78, 36 76, 26 66 C20 60, 20 54, 28 50 C36 46, 42 48, 44 54",
  marinabay: "M20 64 C18 46, 26 30, 42 22 C58 14, 78 20, 84 34 C88 44, 84 56, 74 64 C64 72, 50 72, 42 78 C34 84, 20 82, 20 64",
  austin: "M18 36 C30 22, 52 20, 68 28 C82 36, 88 50, 82 62 C74 74, 56 78, 40 72 C28 68, 20 58, 20 48 C20 42, 24 38, 30 38",
  mexicocity: "M20 32 C36 18, 60 18, 76 30 C86 38, 88 52, 80 62 C70 74, 50 76, 36 68 C26 62, 20 50, 20 40 C20 36, 22 34, 26 34",
  saopaulo: "M22 60 C18 42, 26 28, 44 22 C62 16, 80 24, 84 40 C88 54, 78 66, 62 70 C48 74, 34 72, 28 64 C24 58, 28 52, 36 50 C44 48, 46 56, 40 62",
  lasvegas: "M16 56 C18 36, 34 24, 56 22 C74 20, 86 30, 84 44 C82 56, 68 66, 52 68 C40 70, 30 68, 24 62 C20 58, 12 62, 16 56",
  lusail: "M22 28 C38 16, 60 18, 74 30 C86 40, 86 56, 74 66 C62 76, 44 76, 32 66 C24 60, 20 50, 22 40 C22 36, 20 32, 22 28",
  abudhabi: "M18 60 C16 42, 24 28, 40 22 C58 14, 78 20, 84 36 C90 48, 84 62, 70 70 C56 78, 38 76, 28 66 C22 60, 22 54, 30 50 C38 46, 44 50, 44 58",
};

function getCountryFlag(country: string): string {
  const code = COUNTRY_TO_ISO[country];
  if (!code) return "🏁";
  return String.fromCodePoint(
    ...code
      .toUpperCase()
      .split("")
      .map((char) => 127397 + char.charCodeAt(0))
  );
}

function getThemeForRace(race: RaceScheduleEntry): [string, string, string] {
  const key = `${race.name}-${race.location}-${race.round}`;
  const hash = [...key].reduce((acc, char) => acc + char.charCodeAt(0), 0);
  return TRACK_THEMES[hash % TRACK_THEMES.length] as [string, string, string];
}

function getTrackPathForRace(race: RaceScheduleEntry): string {
  const locationKey = race.location.toLowerCase().replace(/[^a-z0-9]/g, "");
  const countryKey = race.country.toLowerCase().replace(/[^a-z0-9]/g, "");
  const nameKey = race.name.toLowerCase().replace(/[^a-z0-9]/g, "");
  const direct = TRACK_PATH_BY_KEY[locationKey] ?? TRACK_PATH_BY_KEY[countryKey] ?? TRACK_PATH_BY_KEY[nameKey];
  if (direct) return direct;
  const key = `${race.name}-${race.country}-${race.round}`;
  const hash = [...key].reduce((acc, char) => acc + char.charCodeAt(0), 0);
  return TRACK_PATHS[hash % TRACK_PATHS.length] as string;
}

function getEventShortName(name: string): string {
  return name.replace("Grand Prix", "GP").trim();
}

/** True when the scheduled race session (UTC) is still in the future. */
function isRaceUpcoming(race: RaceScheduleEntry, nowMs = Date.now()): boolean {
  const iso = race.session_start_utc;
  if (!iso) return false;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return false;
  return nowMs < t;
}

function formatRaceSessionStart(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(d);
}

function defaultRoundFromSchedule(schedule: RaceScheduleEntry[]): number | null {
  if (schedule.length === 0) return null;
  const replayable = schedule.find((r) => !isRaceUpcoming(r));
  return (replayable ?? schedule[0]).round;
}

function getTrackArtStyle(race: RaceScheduleEntry): CSSProperties {
  const [c1, c2, c3] = getThemeForRace(race);
  return {
    backgroundImage: `radial-gradient(circle at 80% 15%, ${c3}66 0%, transparent 42%), linear-gradient(135deg, #0f1116 0%, ${c1} 45%, ${c2} 100%)`,
  };
}

export default function RaceSelector({ onRaceLoaded }: Props) {
  const [year, setYear] = useState(2026);
  const [races, setRaces] = useState<RaceScheduleEntry[]>([]);
  const [sharedTrackShapesByCircuit, setSharedTrackShapesByCircuit] = useState<Record<string, string>>({});
  const [trackShapes, setTrackShapes] = useState<Record<string, string>>({});
  const [selectedRound, setSelectedRound] = useState<number | null>(null);
  const [drivers, setDrivers] = useState<Driver[]>([]);
  const [selectedDriver, setSelectedDriver] = useState("");
  const [loading, setLoading] = useState(false);
  const [scheduleLoading, setScheduleLoading] = useState(true);
  const [error, setError] = useState("");

  // Fetch schedule when year changes
  useEffect(() => {
    setRaces([]);
    setSelectedRound(null);
    setDrivers([]);
    setSelectedDriver("");
    setError("");
    setScheduleLoading(true);
    let cancelled = false;
    getSchedule(year)
      .then((schedule) => {
        if (cancelled) return;
        setRaces(schedule);
        if (schedule.length > 0) setSelectedRound(defaultRoundFromSchedule(schedule));
      })
      .catch((e) => {
        if (!cancelled) setError(e.message);
      })
      .finally(() => {
        if (!cancelled) setScheduleLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [year]);

  // Build shared circuit-shape library from one baseline season (2025).
  // Most F1 circuits repeat across years, so we avoid exporting every season.
  useEffect(() => {
    let cancelled = false;
    fetch("/track-shapes/2025.json")
      .then((res) => (res.ok ? res.json() : Promise.resolve({})))
      .then((payload: unknown) => {
        if (cancelled) return;
        const data = payload as {
          rounds?: Record<string, string>;
          meta?: Record<string, { location?: string; event?: string; country?: string }>;
        };
        const rounds = data.rounds;
        const meta = data.meta;
        if (!rounds || !meta) {
          setSharedTrackShapesByCircuit({});
          return;
        }
        const normalizeKey = (v: string) =>
          v
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
            .toLowerCase()
            .replace(/[^a-z0-9]/g, "");
        const byCircuit: Record<string, string> = {};
        for (const [round, path] of Object.entries(rounds)) {
          const m = meta[round];
          if (!m) continue;
          const locationKey = normalizeKey(m.location ?? "");
          const eventKey = normalizeKey(m.event ?? "");
          const countryKey = normalizeKey(m.country ?? "");
          if (locationKey && !byCircuit[locationKey]) byCircuit[locationKey] = path;
          if (eventKey && !byCircuit[eventKey]) byCircuit[eventKey] = path;
          if (countryKey && !byCircuit[countryKey]) byCircuit[countryKey] = path;
        }
        setSharedTrackShapesByCircuit(byCircuit);
      })
      .catch(() => {
        if (!cancelled) setSharedTrackShapesByCircuit({});
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Load local pre-exported track shapes for this specific season (optional override).
  useEffect(() => {
    let cancelled = false;
    setTrackShapes({});
    fetch(`/track-shapes/${year}.json`)
      .then((res) => (res.ok ? res.json() : Promise.resolve({})))
      .then((payload: unknown) => {
        if (cancelled) return;
        const rounds = (payload as { rounds?: unknown })?.rounds;
        if (rounds && typeof rounds === "object") {
          setTrackShapes(rounds as Record<string, string>);
        }
      })
      .catch(() => {
        if (!cancelled) setTrackShapes({});
      });
    return () => {
      cancelled = true;
    };
  }, [year]);

  const handleLoad = async () => {
    if (!selectedRound) return;
    const raceForLoad = races.find((r) => r.round === selectedRound);
    if (raceForLoad && isRaceUpcoming(raceForLoad)) return;
    if (!ALLOWED_YEARS.includes(year as (typeof ALLOWED_YEARS)[number])) {
      setError("Race replay is only available for seasons 2023 through 2026.");
      return;
    }
    setLoading(true);
    setError("");
    try {
      const metadata = await loadRace(year, selectedRound);
      setDrivers(metadata.drivers);
      if (metadata.drivers.length > 0) {
        setSelectedDriver(metadata.drivers[0].code);
        onRaceLoaded(metadata, metadata.drivers[0].code);
      }
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };

  const handleDriverChange = (code: string) => {
    setSelectedDriver(code);
  };

  const selectedRace = races.find((r) => r.round === selectedRound);

  return (
    <div className="space-y-4 text-foreground">
      <div className="space-y-2">
        <label className="block text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
          Season
        </label>
        <div className="flex items-center gap-2">
          <div className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto pb-0.5 [-webkit-overflow-scrolling:touch]">
            {YEARS.map((y) => (
              <button
                key={y}
                onClick={() => setYear(y)}
                className={`shrink-0 rounded-md border px-3 py-1.5 text-sm font-bold transition-colors ${
                  year === y
                    ? "border-[#E10600] bg-[#E10600] text-white shadow-[0_0_0_1px_rgba(225,6,0,0.3)]"
                    : "border-border bg-background text-foreground hover:border-primary/40 hover:bg-muted"
                }`}
              >
                {y}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={handleLoad}
            title={
              selectedRace && isRaceUpcoming(selectedRace)
                ? "Replay is available after the Grand Prix and timing data is published."
                : undefined
            }
            disabled={
              loading
              || !selectedRound
              || (selectedRace != null && isRaceUpcoming(selectedRace))
            }
            className="shrink-0 rounded-md bg-[#E10600] px-3 py-1.5 text-xs font-black uppercase tracking-wide text-white hover:bg-[#c60400] disabled:opacity-50 sm:min-w-[10.5rem] sm:px-4 sm:text-sm"
          >
            {loading
              ? "Loading…"
              : selectedRace && isRaceUpcoming(selectedRace)
                ? "Not yet"
                : selectedRace
                  ? `Load ${selectedRace.location}`
                  : "Load race"}
          </button>
        </div>
        {selectedRace && isRaceUpcoming(selectedRace) && (
          <p className="text-[11px] leading-snug text-muted-foreground">
            This round is still on the calendar. Load unlocks once the Grand Prix has started and
            timing data is published.
          </p>
        )}
      </div>

      <div>
        <div className="mb-2 flex items-center justify-between">
          <label className="block text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
            Tracks
          </label>
          <span className="text-[11px] font-semibold text-muted-foreground">
            {scheduleLoading
              ? "…"
              : (() => {
                  const n = races.filter((r) => isRaceUpcoming(r)).length;
                  return `${races.length} total${n ? ` · ${n} upcoming` : ""}`;
                })()}
          </span>
        </div>
        <div className="max-h-[min(38rem,calc(100vh-17rem))] overflow-y-auto pr-1 [-webkit-overflow-scrolling:touch] sm:max-h-[min(42rem,calc(100vh-16rem))] lg:max-h-[min(52rem,calc(100vh-13rem))] xl:max-h-[min(60rem,calc(100vh-11rem))] 2xl:max-h-[min(70rem,calc(100vh-9.5rem))]">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {races.map((race) => {
            const isSelected = selectedRound === race.round;
            const upcoming = isRaceUpcoming(race);
            const sessionLabel = formatRaceSessionStart(race.session_start_utc ?? undefined);
            const normalizeKey = (v: string) =>
              v
                .normalize("NFD")
                .replace(/[\u0300-\u036f]/g, "")
                .toLowerCase()
                .replace(/[^a-z0-9]/g, "");
            const locationKey = normalizeKey(race.location);
            const eventKey = normalizeKey(race.name);
            const countryKey = normalizeKey(race.country);
            const trackPath =
              trackShapes[String(race.round)] ??
              sharedTrackShapesByCircuit[locationKey] ??
              sharedTrackShapesByCircuit[eventKey] ??
              sharedTrackShapesByCircuit[countryKey] ??
              getTrackPathForRace(race);
            return (
              <button
                key={race.round}
                type="button"
                onClick={() => {
                  setSelectedRound(race.round);
                  setError("");
                }}
                className={`w-full rounded-xl border text-left transition-all ${
                  upcoming
                    ? "shadow-[0_10px_36px_-10px_rgba(0,0,0,0.4)] ring-1 ring-border/60 dark:shadow-[0_12px_40px_-12px_rgba(0,0,0,0.55)] dark:ring-border/50"
                    : ""
                } ${
                  isSelected && !upcoming
                    ? "border-[#E10600] bg-accent/50 shadow-sm ring-2 ring-[#E10600]/35"
                    : isSelected && upcoming
                      ? "border-muted-foreground/45 bg-muted/30 ring-2 ring-muted-foreground/25 dark:bg-muted/20"
                      : "border-border/50 bg-muted/20 hover:border-primary/35 hover:bg-muted/40 dark:border-border/40 dark:bg-muted/10 dark:hover:bg-muted/25"
                }`}
              >
                <div
                  className={`relative h-20 overflow-hidden rounded-t-xl ${upcoming ? "opacity-[0.78]" : ""}`}
                  style={getTrackArtStyle(race)}
                >
                  <div className="absolute inset-0 bg-[linear-gradient(108deg,transparent_0%,rgba(225,6,0,0.16)_48%,transparent_88%)]" />
                  <div className="absolute inset-0 bg-[linear-gradient(120deg,transparent_0%,rgba(255,255,255,0.18)_40%,transparent_75%)]" />
                  {upcoming && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-0.5 bg-background/50 px-2 text-center backdrop-blur-[2px] dark:bg-background/55">
                      <span className="text-[9px] font-black uppercase tracking-[0.12em] text-foreground/95">
                        Race weekend ahead
                      </span>
                      <span className="text-[8px] font-semibold leading-tight text-muted-foreground">
                        Replay after the Grand Prix
                      </span>
                    </div>
                  )}
                  <svg
                    viewBox="0 0 100 100"
                    className="absolute inset-0 h-full w-full opacity-90"
                    aria-hidden="true"
                  >
                    <path
                      d={trackPath}
                      fill="none"
                      stroke="rgba(255,255,255,0.2)"
                      strokeWidth="8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    <path
                      d={trackPath}
                      fill="none"
                      stroke="rgba(255,255,255,0.95)"
                      strokeWidth="3"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                  <div className="absolute left-2 top-2 rounded bg-[#E10600] px-1.5 py-0.5 text-[9px] font-black tracking-wide text-white">
                    R{race.round.toString().padStart(2, "0")}
                  </div>
                  <div className="absolute bottom-2 left-2 right-2 flex items-center justify-end text-sm font-semibold text-white/95">
                    <span>{getCountryFlag(race.country)}</span>
                  </div>
                </div>
                <div className="space-y-1.5 px-3 py-2.5">
                  <p className="line-clamp-1 text-sm font-bold">
                    {getEventShortName(race.name)}
                  </p>
                  {sessionLabel && (
                    <p className="text-[10px] font-medium text-muted-foreground">
                      {upcoming ? "Scheduled" : "Race"} · {sessionLabel}
                    </p>
                  )}
                  <div className="grid grid-cols-2 gap-x-2 gap-y-1 text-xs">
                    <span className="text-muted-foreground">Circuit</span>
                    <span className="truncate text-right">{race.location}</span>
                    <span className="text-muted-foreground">Country</span>
                    <span className="truncate text-right">{race.country}</span>
                  </div>
                </div>
              </button>
            );
          })}
          </div>
          {scheduleLoading && (
            <div className="space-y-3 rounded-xl border border-border/50 bg-muted/25 p-3 text-sm text-foreground dark:bg-muted/15">
              <p className="font-medium">Races are loading...</p>
              <div
                className="relative h-2 w-full overflow-hidden rounded-full bg-muted"
                role="progressbar"
                aria-busy="true"
                aria-label="Loading race schedule"
              >
                <div className="absolute inset-y-0 w-[32%] rounded-full bg-[#E10600] animate-schedule-indeterminate" />
              </div>
            </div>
          )}
          {!scheduleLoading && races.length === 0 && (
            <div className="rounded-xl border border-border/50 bg-muted/25 p-3 text-sm text-foreground dark:bg-muted/15">
              No races found for {year}.
            </div>
          )}
        </div>
      </div>

      {/* Driver selector (shown after load) */}
      {drivers.length > 0 && (
        <div>
          <label className="mb-1 block text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
            Your Driver
          </label>
          <select
            className="w-full rounded-md border border-border bg-background px-3 py-2 text-xs text-foreground"
            value={selectedDriver}
            onChange={(e) => handleDriverChange(e.target.value)}
          >
            {drivers.map((d) => (
              <option key={d.code} value={d.code}>
                {d.code} — {d.name} ({d.team})
              </option>
            ))}
          </select>
        </div>
      )}

      {error && (
        <p className="text-[11px] text-destructive">{error}</p>
      )}
    </div>
  );
}
