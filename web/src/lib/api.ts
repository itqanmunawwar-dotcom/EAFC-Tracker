import type { LiveRow, Match, Player, Tournament } from "../types";

export interface AppConfig {
  api: string;
  key: string;
  title: string;
  screenShareRoom: string;
  iceServers: RTCIceServer[];
}

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [{ urls: "stun:stun.l.google.com:19302" }];

export function getConfig(): AppConfig {
  const cfg = window.FIFA_CONFIG || {};
  const qs = new URLSearchParams(location.search);
  const testing = ["localhost", "127.0.0.1"].includes(location.hostname);
  const api = ((testing && qs.get("api")) || cfg.url || "")
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/rest\/v1$/, "");
  const key = (testing && qs.get("key")) || cfg.key || "";
  const title = cfg.title || "FC Nights";
  const screenShareRoom = (cfg.screenShareRoom || "main").trim() || "main";
  const iceServers =
    Array.isArray(cfg.iceServers) && cfg.iceServers.length > 0 ? cfg.iceServers : DEFAULT_ICE_SERVERS;
  return { api, key, title, screenShareRoom, iceServers };
}

function authHeaders(key: string): Record<string, string> {
  const h: Record<string, string> = { apikey: key };
  if (key.startsWith("eyJ")) h.Authorization = "Bearer " + key;
  return h;
}

export async function fetchMatches(api: string, key: string): Promise<Match[]> {
  const r = await fetch(
    `${api}/rest/v1/matches?select=*&deleted=eq.false&order=played_at.desc&limit=5000`,
    { headers: authHeaders(key) }
  );
  if (!r.ok) {
    throw new Error(`HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
  }
  return r.json();
}

export async function fetchPlayers(api: string, key: string): Promise<Player[] | null> {
  try {
    const r = await fetch(`${api}/rest/v1/players?select=name,added_at,photo_url&order=name`, {
      headers: authHeaders(key),
    });
    if (r.ok) return await r.json();
    const fallback = await fetch(`${api}/rest/v1/players?select=name,added_at&order=name`, {
      headers: authHeaders(key),
    });
    return fallback.ok ? await fallback.json() : null;
  } catch {
    return null;
  }
}

/** Every tournament, newest first; [] if schema.sql hasn't been re-run yet. */
export async function fetchTournaments(api: string, key: string): Promise<Tournament[]> {
  try {
    const r = await fetch(`${api}/rest/v1/tournaments?select=*&order=started_at.desc`, {
      headers: authHeaders(key),
    });
    return r.ok ? await r.json() : [];
  } catch {
    return [];
  }
}

export async function fetchLiveRow(api: string, key: string): Promise<LiveRow | null> {
  const r = await fetch(`${api}/rest/v1/live?select=*&id=eq.now`, {
    headers: authHeaders(key),
  });
  if (!r.ok) {
    throw new Error(
      r.status === 404
        ? "Live isn't set up yet: run supabase/schema.sql again."
        : `HTTP ${r.status}`
    );
  }
  const rows: LiveRow[] = await r.json();
  return rows[0] || null;
}

export async function rpc<T = unknown>(
  api: string,
  key: string,
  fn: string,
  body: Record<string, unknown>
): Promise<T> {
  const r = await fetch(`${api}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { ...authHeaders(key), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await r.json().catch(() => null);
  if (!r.ok) {
    throw new Error(
      r.status === 403 || data?.code === "28P01"
        ? "Wrong PIN."
        : data?.message || `HTTP ${r.status}`
    );
  }
  return data as T;
}

export const PHOTO_BUCKET = "player-photos";

export async function uploadPlayerPhoto(
  api: string,
  key: string,
  playerName: string,
  blob: Blob
): Promise<string> {
  const slug = playerName.trim().toLowerCase().replace(/\s+/g, "-");
  const path = `${encodeURIComponent(slug)}.jpg`;
  const r = await fetch(`${api}/storage/v1/object/${PHOTO_BUCKET}/${path}`, {
    method: "POST",
    headers: {
      ...authHeaders(key),
      "Content-Type": "image/jpeg",
      "x-upsert": "true",
    },
    body: blob,
  });
  if (!r.ok) {
    const detail = await r.text().catch(() => "");
    throw new Error(`Upload failed (HTTP ${r.status}): ${detail.slice(0, 160)}`);
  }
  return `${api}/storage/v1/object/public/${PHOTO_BUCKET}/${path}?v=${Date.now()}`;
}
