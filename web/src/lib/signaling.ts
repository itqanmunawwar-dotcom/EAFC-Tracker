import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// Screen-share signaling over Supabase Realtime (Broadcast + Presence).
// Video never goes through Supabase: it flows peer-to-peer over WebRTC. Supabase
// only carries the small JSON messages needed to set up each connection.
//
// Access is open to anyone with the page (by design, v1). Nothing here is
// authenticated: every check below is client-side and protects against
// malformed messages, not against a determined spoofer.

export type PeerRole = "sharer" | "viewer";

/** What each tab tracks in Presence. Every tab on the Live tab is a viewer until it shares. */
export interface PresenceState {
  peerId: string;
  role: PeerRole;
  /** ISO time the share started. Null for viewers. */
  startedAt: string | null;
}

export interface SdpMessage {
  type: "offer" | "answer";
  sdp: string;
}

export interface IceMessage {
  candidate: string;
  sdpMid: string | null;
  sdpMLineIndex: number | null;
}

/** Messages sent on the Broadcast event `signal`. */
export type SignalMessage =
  | { type: "join"; from: string; to: string }
  | { type: "leave"; from: string; to: string }
  | { type: "offer"; from: string; to: string; sdp: SdpMessage }
  | { type: "answer"; from: string; to: string; sdp: SdpMessage }
  | { type: "ice"; from: string; to: string; candidate: IceMessage }
  /** `startedAt` names the share being ended, so late Presence updates can't revive it. */
  | { type: "stop"; from: string; startedAt: string };

export type RealtimeStatus = "connecting" | "connected" | "error" | "closed";

/** Everything the hook needs to reach the room. Built from docs/config.js in App. */
export interface RoomConfig {
  url: string;
  key: string;
  room: string;
  iceServers: RTCIceServer[];
}

export interface RoomHandlers {
  onSignal: (msg: SignalMessage) => void;
  onPresence: (states: PresenceState[]) => void;
  onStatus: (status: RealtimeStatus) => void;
}

/** A joined room. The hook only talks to this interface, so tests can replace it. */
export interface Room {
  track: (state: PresenceState) => Promise<void>;
  send: (msg: SignalMessage) => Promise<void>;
  close: () => Promise<void>;
}

export type RoomFactory = (cfg: RoomConfig, peerId: string, handlers: RoomHandlers) => Room;

const ID_RE = /^[0-9A-Za-z-]{8,64}$/;
const MAX_SDP = 32_000;
const MAX_CANDIDATE = 1_000;

function isId(v: unknown): v is string {
  return typeof v === "string" && ID_RE.test(v);
}

/**
 * Checks an incoming Broadcast payload and returns a typed message, or null if it
 * isn't one we understand. Anything malformed is dropped before it reaches WebRTC.
 */
export function parseSignal(raw: unknown): SignalMessage | null {
  if (!raw || typeof raw !== "object") return null;
  const m = raw as Record<string, unknown>;
  if (!isId(m.from)) return null;
  const from = m.from;
  const type = m.type;

  switch (type) {
    case "stop":
      if (typeof m.startedAt !== "string" || Number.isNaN(Date.parse(m.startedAt))) return null;
      return { type: "stop", from, startedAt: m.startedAt };
    case "join":
    case "leave":
      return isId(m.to) ? { type, from, to: m.to } : null;
    case "offer":
    case "answer": {
      if (!isId(m.to)) return null;
      const s = m.sdp as Record<string, unknown> | null | undefined;
      if (!s || typeof s !== "object") return null;
      if (s.type !== type || typeof s.sdp !== "string") return null;
      if (s.sdp.length === 0 || s.sdp.length > MAX_SDP) return null;
      return { type, from, to: m.to, sdp: { type, sdp: s.sdp } };
    }
    case "ice": {
      if (!isId(m.to)) return null;
      const c = m.candidate as Record<string, unknown> | null | undefined;
      if (!c || typeof c !== "object") return null;
      if (typeof c.candidate !== "string" || c.candidate.length > MAX_CANDIDATE) return null;
      const sdpMid = c.sdpMid ?? null;
      if (sdpMid !== null && typeof sdpMid !== "string") return null;
      const sdpMLineIndex = c.sdpMLineIndex ?? null;
      if (sdpMLineIndex !== null && typeof sdpMLineIndex !== "number") return null;
      return {
        type: "ice",
        from,
        to: m.to,
        candidate: { candidate: c.candidate, sdpMid, sdpMLineIndex },
      };
    }
    default:
      return null;
  }
}

/** Checks one Presence entry. */
export function parsePresence(raw: unknown): PresenceState | null {
  if (!raw || typeof raw !== "object") return null;
  const p = raw as Record<string, unknown>;
  if (!isId(p.peerId)) return null;
  if (p.role !== "sharer" && p.role !== "viewer") return null;
  if (p.role === "sharer") {
    if (typeof p.startedAt !== "string" || Number.isNaN(Date.parse(p.startedAt))) return null;
    return { peerId: p.peerId, role: "sharer", startedAt: p.startedAt };
  }
  return { peerId: p.peerId, role: "viewer", startedAt: null };
}

/**
 * Orders two sharers: the earlier start wins; ties go to the smaller peer id.
 * Every tab runs the same rule on the same data, so they all agree on one winner.
 */
export function compareSharers(a: PresenceState, b: PresenceState): number {
  const ta = Date.parse(a.startedAt ?? "") || 0;
  const tb = Date.parse(b.startedAt ?? "") || 0;
  if (ta !== tb) return ta - tb;
  return a.peerId < b.peerId ? -1 : a.peerId > b.peerId ? 1 : 0;
}

/** True when `me` is sharing but another tab has a stronger claim (two tabs started at once). */
export function shouldYieldShare(me: string, states: PresenceState[]): boolean {
  const sharers = states.filter((s) => s.role === "sharer");
  const mine = sharers.find((s) => s.peerId === me);
  if (!mine) return false;
  return sharers.some((s) => s.peerId !== me && compareSharers(s, mine) < 0);
}

/** The sharer a viewer should watch (other tabs only), if any. */
export function pickSharer(states: PresenceState[], me: string): PresenceState | null {
  const sharers = states.filter((s) => s.role === "sharer" && s.peerId !== me);
  if (sharers.length === 0) return null;
  return sharers.reduce((best, s) => (compareSharers(s, best) < 0 ? s : best));
}

// One Supabase client per url+key, shared by every room. Auth is unused here, so
// the session is never stored.
const clients = new Map<string, SupabaseClient>();

function getClient(url: string, key: string): SupabaseClient {
  const id = `${url}|${key}`;
  let client = clients.get(id);
  if (!client) {
    client = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    clients.set(id, client);
  }
  return client;
}

function readPresence(raw: Record<string, unknown[]>): PresenceState[] {
  const out: PresenceState[] = [];
  for (const metas of Object.values(raw)) {
    for (const meta of metas) {
      const p = parsePresence(meta);
      if (p) out.push(p);
    }
  }
  return out;
}

/** Joins `screen-share:<room>` on Supabase Realtime. */
export const createSupabaseRoom: RoomFactory = (cfg, peerId, handlers) => {
  const client = getClient(cfg.url, cfg.key);
  const channel = client.channel(`screen-share:${cfg.room}`, {
    config: { broadcast: { self: false }, presence: { key: peerId, enabled: true } },
  });

  channel
    .on("broadcast", { event: "signal" }, ({ payload }) => {
      const msg = parseSignal(payload);
      if (msg) handlers.onSignal(msg);
    })
    .on("presence", { event: "sync" }, () => {
      handlers.onPresence(readPresence(channel.presenceState()));
    })
    .subscribe((status) => {
      const s = String(status);
      if (s === "SUBSCRIBED") handlers.onStatus("connected");
      else if (s === "CHANNEL_ERROR" || s === "TIMED_OUT") handlers.onStatus("error");
      else if (s === "CLOSED") handlers.onStatus("closed");
    });

  return {
    async track(state) {
      const res = await channel.track(state);
      if (res !== "ok") throw new Error("presence update failed");
    },
    async send(msg) {
      const res = await channel.send({ type: "broadcast", event: "signal", payload: msg });
      if (res !== "ok") throw new Error("signal send failed");
    },
    async close() {
      await client.removeChannel(channel);
    },
  };
};
