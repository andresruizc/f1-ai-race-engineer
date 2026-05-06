import type {
  ChatMessage,
  Driver,
  RaceMetadata,
  RaceScheduleEntry,
  StandingsEntry,
  TrackStatus,
} from "./types";
import { fetchApi, getPublicApiBase } from "./api-config";

const API_BASE = getPublicApiBase();

async function readFastApiErrorDetail(res: Response, fallback: string): Promise<string> {
  try {
    const body: unknown = await res.json();
    if (body && typeof body === "object" && "detail" in body) {
      const d = (body as { detail: unknown }).detail;
      if (typeof d === "string") return d;
      if (Array.isArray(d)) {
        const parts = d
          .map((x) => (x && typeof x === "object" && "msg" in x ? String((x as { msg: unknown }).msg) : ""))
          .filter(Boolean);
        if (parts.length) return parts.join("; ");
      }
    }
  } catch {
    /* ignore malformed JSON */
  }
  return fallback;
}

export async function getSchedule(year: number): Promise<RaceScheduleEntry[]> {
  const res = await fetchApi(`${API_BASE}/api/race/schedules/${year}`);
  if (!res.ok) {
    const msg = await readFastApiErrorDetail(res, `Failed to get schedule: ${res.statusText}`);
    throw new Error(msg);
  }
  return res.json();
}

export async function loadRace(
  year: number,
  round: number
): Promise<RaceMetadata> {
  const res = await fetchApi(`${API_BASE}/api/race/load`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ year, round_number: round }),
  });
  if (!res.ok) {
    const msg = await readFastApiErrorDetail(res, `Failed to load race: ${res.statusText}`);
    throw new Error(msg);
  }
  return res.json();
}

export async function getCurrentRace(): Promise<RaceMetadata | null> {
  const res = await fetchApi(`${API_BASE}/api/race/current`);
  if (!res.ok) throw new Error(`Failed to get current race: ${res.statusText}`);
  return res.json();
}

export async function getStandings(lap: number): Promise<StandingsEntry[]> {
  const res = await fetchApi(`${API_BASE}/api/race/standings?lap=${lap}`);
  if (!res.ok) throw new Error(`Failed to get standings: ${res.statusText}`);
  return res.json();
}

export async function getPositionHistory(
  lap: number
): Promise<Record<string, (number | null)[]>> {
  const res = await fetchApi(
    `${API_BASE}/api/race/position-history?lap=${lap}`,
  );
  if (!res.ok) throw new Error(`Failed to get position history: ${res.statusText}`);
  return res.json();
}

export async function getTrackStatus(lap: number): Promise<TrackStatus> {
  const res = await fetchApi(`${API_BASE}/api/race/track-status?lap=${lap}`);
  if (!res.ok) throw new Error(`Failed to get track status: ${res.statusText}`);
  return res.json();
}

export async function getDrivers(): Promise<Driver[]> {
  const res = await fetchApi(`${API_BASE}/api/race/drivers`);
  if (!res.ok) throw new Error(`Failed to get drivers: ${res.statusText}`);
  return res.json();
}

export async function sendChatMessage(
  message: string,
  driverCode: string,
  currentLap: number,
  history: ChatMessage[],
  debug = true,
  liveReplaySnapshot?: Record<string, unknown> | null
): Promise<{
  reply: string;
  tools_used: string[];
  route: "TOOLS" | "DIRECT";
  lap_used?: number;
  debug?: Record<string, unknown> | null;
}> {
  const res = await fetchApi(`${API_BASE}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      message,
      driver_code: driverCode,
      current_lap: currentLap,
      debug,
      live_replay_snapshot: liveReplaySnapshot ?? undefined,
      conversation_history: history.map((m) => ({
        role: m.role,
        content: m.content,
      })),
    }),
  });
  if (!res.ok) throw new Error(`Chat failed: ${res.statusText}`);
  return res.json();
}
