import { useEffect, useRef, useState } from "react";
import {
  createSupabaseRoom,
  pickSharer,
  shouldYieldShare,
  type IceMessage,
  type PresenceState,
  type RealtimeStatus,
  type Room,
  type RoomConfig,
  type RoomFactory,
  type SignalMessage,
} from "../lib/signaling";

export type ConnectionState = "idle" | "connecting" | "connected" | "failed";
export type RealtimeState = RealtimeStatus | "off";

export interface ScreenShareOptions {
  /** True while the Live tab is open. Turning it off leaves the room and stops any share. */
  enabled: boolean;
  config: RoomConfig;
  /** Replaceable in tests. */
  createRoom?: RoomFactory;
}

export interface ScreenShare {
  /** I am sharing my screen. */
  sharing: boolean;
  /** My own share (preview). */
  localStream: MediaStream | null;
  /** The share I'm watching. */
  remoteStream: MediaStream | null;
  /** Another tab is sharing right now. */
  otherSharing: boolean;
  /** Viewers connected to my share. */
  viewerCount: number;
  /** My connection to the share I'm watching. */
  connection: ConnectionState;
  /** Connection to the Realtime room (signaling). */
  realtime: RealtimeState;
  canShare: boolean;
  /** Friendly, non-error news ("Screen share cancelled."). */
  notice: string | null;
  error: string | null;
  startShare: () => Promise<void>;
  stopShare: () => void;
}

const JOIN_RETRY_MS = 3_000;
const JOIN_MAX_TRIES = 5;
const MAX_QUEUED_ICE = 200;

/** A random id that matches the signaling validator (hex, 32 chars). */
export function newPeerId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function errName(e: unknown): string {
  return typeof e === "object" && e !== null && "name" in e ? String((e as { name: unknown }).name) : "";
}

function toIce(c: RTCIceCandidate): IceMessage {
  return { candidate: c.candidate, sdpMid: c.sdpMid, sdpMLineIndex: c.sdpMLineIndex };
}

/** Picks the screen with audio when the browser allows it, otherwise video only. */
async function captureScreen(): Promise<MediaStream> {
  const md = navigator.mediaDevices;
  try {
    return await md.getDisplayMedia({ video: { frameRate: 30 }, audio: true });
  } catch (e) {
    const name = errName(e);
    if (name !== "TypeError" && name !== "NotSupportedError") throw e;
    // Some browsers can't capture audio at all: share the picture only.
    return md.getDisplayMedia({ video: { frameRate: 30 }, audio: false });
  }
}

/**
 * Screen sharing state machine. Mesh topology: the sharer keeps one peer connection per
 * viewer; a viewer keeps one connection to the sharer. Signaling goes through Supabase
 * Realtime; video goes peer-to-peer.
 */
export function useScreenShare({
  enabled,
  config,
  createRoom = createSupabaseRoom,
}: ScreenShareOptions): ScreenShare {
  const [peerId] = useState(newPeerId);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [otherSharing, setOtherSharing] = useState(false);
  const [viewerCount, setViewerCount] = useState(0);
  const [connection, setConnection] = useState<ConnectionState>("idle");
  const [realtime, setRealtimeState] = useState<RealtimeState>("off");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // The Realtime and WebRTC callbacks run outside React's render cycle, so the
  // session state lives in refs and the callbacks always read the latest values.
  const configRef = useRef(config);
  configRef.current = config;
  const roomRef = useRef<Room | null>(null);
  const presenceRef = useRef<PresenceState[]>([]);
  const realtimeRef = useRef<RealtimeState>("off");
  const localRef = useRef<MediaStream | null>(null);
  const startingRef = useRef(false);
  const startedAtRef = useRef<string | null>(null);
  // Sharer side: one connection per viewer, keyed by viewer peer id.
  const viewersRef = useRef(new Map<string, RTCPeerConnection>());
  // Viewer side: the sharer I'm watching and my connection to them.
  const sharerIdRef = useRef<string | null>(null);
  const watchPcRef = useRef<RTCPeerConnection | null>(null);
  // ICE candidates that arrived before their connection was ready, keyed by the other peer.
  const pendingIceRef = useRef(new Map<string, RTCIceCandidateInit[]>());
  const joinTimerRef = useRef<number | null>(null);
  const joinTriesRef = useRef(0);
  // Shares that have already ended (peer id -> startedAt). Presence can lag behind the
  // "stop" message, so these are ignored until Presence catches up.
  const endedSharesRef = useRef(new Map<string, string>());

  function setRt(s: RealtimeState) {
    realtimeRef.current = s;
    setRealtimeState(s);
  }

  function sendSignal(msg: SignalMessage) {
    roomRef.current?.send(msg).catch(() => setError("Lost contact with the share room. Retrying…"));
  }

  function clearJoinTimer() {
    if (joinTimerRef.current !== null) {
      window.clearInterval(joinTimerRef.current);
      joinTimerRef.current = null;
    }
  }

  function isViewer(id: string): boolean {
    return presenceRef.current.some((s) => s.peerId === id && s.role === "viewer");
  }

  /** Presence minus shares that already sent "stop". */
  function liveStates(states: PresenceState[]): PresenceState[] {
    return states.filter(
      (s) => !(s.role === "sharer" && endedSharesRef.current.get(s.peerId) === s.startedAt)
    );
  }

  // ----- sharer side -------------------------------------------------------

  function closeViewer(id: string) {
    const pc = viewersRef.current.get(id);
    if (!pc) return;
    viewersRef.current.delete(id);
    pendingIceRef.current.delete(id);
    pc.onicecandidate = null;
    pc.onconnectionstatechange = null;
    pc.close();
    setViewerCount(viewersRef.current.size);
  }

  function closeAllViewers() {
    for (const id of [...viewersRef.current.keys()]) closeViewer(id);
  }

  /** Viewer `viewerId` asked for the stream: send them an offer with my screen. */
  async function offerTo(viewerId: string) {
    const stream = localRef.current;
    if (!stream) return;
    closeViewer(viewerId);
    const pc = new RTCPeerConnection({ iceServers: configRef.current.iceServers });
    viewersRef.current.set(viewerId, pc);
    setViewerCount(viewersRef.current.size);
    stream.getTracks().forEach((t) => pc.addTrack(t, stream));
    pc.onicecandidate = (e) => {
      if (e.candidate) sendSignal({ type: "ice", from: peerId, to: viewerId, candidate: toIce(e.candidate) });
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed" || pc.connectionState === "closed") {
        if (viewersRef.current.get(viewerId) === pc) closeViewer(viewerId);
      }
    };
    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const sdp = pc.localDescription?.sdp;
      if (!sdp) throw new Error("no offer");
      sendSignal({ type: "offer", from: peerId, to: viewerId, sdp: { type: "offer", sdp } });
    } catch {
      if (viewersRef.current.get(viewerId) === pc) closeViewer(viewerId);
    }
  }

  async function applyAnswer(viewerId: string, sdp: string) {
    const pc = viewersRef.current.get(viewerId);
    if (!pc) return;
    try {
      await pc.setRemoteDescription({ type: "answer", sdp });
      drainIce(viewerId, pc);
    } catch {
      if (viewersRef.current.get(viewerId) === pc) closeViewer(viewerId);
    }
  }

  // ----- viewer side -------------------------------------------------------

  function dropWatchConnection() {
    const pc = watchPcRef.current;
    watchPcRef.current = null;
    if (pc) {
      pc.ontrack = null;
      pc.onicecandidate = null;
      pc.onconnectionstatechange = null;
      pc.close();
    }
    setRemoteStream(null);
  }

  function closeWatch() {
    clearJoinTimer();
    dropWatchConnection();
    sharerIdRef.current = null;
    pendingIceRef.current.clear();
    setConnection("idle");
  }

  function sendJoin(sharerId: string) {
    sendSignal({ type: "join", from: peerId, to: sharerId });
  }

  /** Asks the sharer for their stream and keeps asking until the offer arrives. */
  function watchSharer(sharerId: string) {
    closeWatch();
    sharerIdRef.current = sharerId;
    setConnection("connecting");
    setError(null);
    joinTriesRef.current = 0;
    sendJoin(sharerId);
    joinTimerRef.current = window.setInterval(() => {
      const target = sharerIdRef.current;
      if (!target || watchPcRef.current) {
        clearJoinTimer();
        return;
      }
      joinTriesRef.current += 1;
      if (joinTriesRef.current >= JOIN_MAX_TRIES) {
        clearJoinTimer();
        setConnection("failed");
        setError("The sharer didn't answer. Try again in a moment.");
        return;
      }
      sendJoin(target);
    }, JOIN_RETRY_MS);
  }

  async function answerOffer(sharerId: string, sdp: string) {
    clearJoinTimer();
    dropWatchConnection();
    const pc = new RTCPeerConnection({ iceServers: configRef.current.iceServers });
    watchPcRef.current = pc;
    setConnection("connecting");
    pc.ontrack = (e) => {
      if (watchPcRef.current !== pc) return;
      setRemoteStream(e.streams[0] ?? new MediaStream([e.track]));
    };
    pc.onicecandidate = (e) => {
      if (e.candidate) sendSignal({ type: "ice", from: peerId, to: sharerId, candidate: toIce(e.candidate) });
    };
    pc.onconnectionstatechange = () => {
      if (watchPcRef.current !== pc) return;
      if (pc.connectionState === "connected") setConnection("connected");
      else if (pc.connectionState === "failed") {
        setConnection("failed");
        setError("Couldn't connect to the share. Strict networks may need a TURN server (see docs/config.js).");
      }
    };
    try {
      await pc.setRemoteDescription({ type: "offer", sdp });
      drainIce(sharerId, pc);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      const local = pc.localDescription?.sdp;
      if (!local) throw new Error("no answer");
      sendSignal({ type: "answer", from: peerId, to: sharerId, sdp: { type: "answer", sdp: local } });
    } catch {
      if (watchPcRef.current === pc) {
        dropWatchConnection();
        setConnection("failed");
        setError("Couldn't set up the share. Try again.");
      }
    }
  }

  function drainIce(key: string, pc: RTCPeerConnection) {
    const queued = pendingIceRef.current.get(key);
    pendingIceRef.current.delete(key);
    queued?.forEach((c) => pc.addIceCandidate(c).catch(() => {}));
  }

  function addIce(key: string, pc: RTCPeerConnection | null, c: RTCIceCandidateInit) {
    if (pc && pc.remoteDescription) {
      pc.addIceCandidate(c).catch(() => {});
      return;
    }
    const queue = pendingIceRef.current.get(key) ?? [];
    if (queue.length < MAX_QUEUED_ICE) {
      queue.push(c);
      pendingIceRef.current.set(key, queue);
    }
  }

  // ----- share control ------------------------------------------------------

  async function startShare(): Promise<void> {
    if (localRef.current || startingRef.current) return;
    if (realtimeRef.current !== "connected") {
      setError("Not connected to the share room yet. Try again in a moment.");
      return;
    }
    if (liveStates(presenceRef.current).some((s) => s.role === "sharer" && s.peerId !== peerId)) {
      setError("Someone is already sharing. Wait for them to stop.");
      return;
    }
    if (!navigator.mediaDevices?.getDisplayMedia) {
      setError("This browser can't share the screen. Try Chrome, Edge or Safari on a computer.");
      return;
    }
    setError(null);
    setNotice(null);

    let stream: MediaStream;
    startingRef.current = true;
    try {
      stream = await captureScreen();
    } catch (e) {
      const name = errName(e);
      if (name === "NotAllowedError" || name === "AbortError") {
        setNotice("Screen share cancelled.");
      } else {
        setError(
          `Couldn't start the share${name ? ` (${name})` : ""}. The page needs https and the browser must allow screen sharing.`
        );
      }
      return;
    } finally {
      startingRef.current = false;
    }

    const video = stream.getVideoTracks()[0];
    if (!video) {
      stream.getTracks().forEach((t) => t.stop());
      setError("No picture was shared. Pick a screen, window or tab.");
      return;
    }

    closeWatch();
    localRef.current = stream;
    startedAtRef.current = new Date().toISOString();
    // The browser's own "Stop sharing" bar ends the video track.
    video.onended = () => stopShare("You stopped sharing from the browser bar.");
    setLocalStream(stream);

    try {
      const room = roomRef.current;
      if (!room) throw new Error("no room");
      await room.track({ peerId, role: "sharer", startedAt: startedAtRef.current });
    } catch {
      stopShare();
      setError("Couldn't announce the share to the room. Try again.");
    }
  }

  function stopShare(message?: string) {
    const stream = localRef.current;
    if (!stream) return;
    const startedAt = startedAtRef.current;
    localRef.current = null;
    startedAtRef.current = null;
    stream.getTracks().forEach((t) => {
      t.onended = null;
      t.stop();
    });
    closeAllViewers();
    if (startedAt) sendSignal({ type: "stop", from: peerId, startedAt });
    setLocalStream(null);
    setNotice(message ?? null);
    roomRef.current?.track({ peerId, role: "viewer", startedAt: null }).catch(() => {});
  }

  // ----- Realtime events ----------------------------------------------------

  function handlePresence(states: PresenceState[]) {
    presenceRef.current = states;
    const me = peerId;
    const live = liveStates(states);
    setOtherSharing(live.some((s) => s.role === "sharer" && s.peerId !== me));

    if (localRef.current) {
      // Two tabs started at the same moment: the later one gives way.
      if (shouldYieldShare(me, states)) {
        stopShare("Someone else started sharing at the same moment, so their share kept going.");
        return;
      }
      // Drop connections to viewers who have left the room.
      for (const id of [...viewersRef.current.keys()]) {
        if (!states.some((s) => s.peerId === id)) closeViewer(id);
      }
      return;
    }

    // Viewer: follow whichever tab is sharing.
    const sharer = pickSharer(live, me);
    if (sharerIdRef.current && sharerIdRef.current !== sharer?.peerId) closeWatch();
    if (sharer && sharerIdRef.current !== sharer.peerId) watchSharer(sharer.peerId);
  }

  function handleSignal(msg: SignalMessage) {
    if ("to" in msg && msg.to !== peerId) return;
    // Only tabs that are in the room may send signals.
    if (!presenceRef.current.some((s) => s.peerId === msg.from)) return;

    switch (msg.type) {
      case "join":
        if (localRef.current && isViewer(msg.from)) void offerTo(msg.from);
        return;
      case "leave":
        if (localRef.current) closeViewer(msg.from);
        return;
      case "offer":
        if (!localRef.current && sharerIdRef.current === msg.from) void answerOffer(msg.from, msg.sdp.sdp);
        return;
      case "answer":
        if (localRef.current) void applyAnswer(msg.from, msg.sdp.sdp);
        return;
      case "ice": {
        const pc =
          viewersRef.current.get(msg.from) ??
          (sharerIdRef.current === msg.from ? watchPcRef.current : null);
        addIce(msg.from, pc, msg.candidate);
        return;
      }
      case "stop":
        endedSharesRef.current.set(msg.from, msg.startedAt);
        setOtherSharing(
          liveStates(presenceRef.current).some((s) => s.role === "sharer" && s.peerId !== peerId)
        );
        if (sharerIdRef.current === msg.from) {
          closeWatch();
          setNotice("The share has ended.");
        }
        return;
    }
  }

  // ----- room lifecycle ----------------------------------------------------

  useEffect(() => {
    if (!enabled || !config.url || !config.key) {
      setRt("off");
      return;
    }
    let active = true;
    let joined: Room | undefined;
    try {
      joined = createRoom(configRef.current, peerId, {
        onSignal: (msg) => {
          if (active) handleSignal(msg);
        },
        onPresence: (states) => {
          if (active) handlePresence(states);
        },
        onStatus: (status) => {
          if (!active) return;
          setRt(status);
          if (status === "connected") {
            joined
              ?.track({ peerId, role: "viewer", startedAt: null })
              .catch(() => setError("Couldn't join the share room. Refresh the page to retry."));
          }
        },
      });
    } catch {
      setRt("error");
      setError("Screen share couldn't start on this page.");
      return;
    }
    roomRef.current = joined;

    return () => {
      active = false;
      if (localRef.current) stopShare();
      closeAllViewers();
      closeWatch();
      presenceRef.current = [];
      endedSharesRef.current.clear();
      roomRef.current = null;
      setOtherSharing(false);
      joined?.close().catch(() => {});
    };
    // The room is rebuilt only when its identity changes; handlers read refs.
  }, [enabled, config.url, config.key, config.room, createRoom, peerId]);

  return {
    sharing: localStream !== null,
    localStream,
    remoteStream,
    otherSharing,
    viewerCount,
    connection,
    realtime,
    canShare: localStream === null && !otherSharing && realtime === "connected",
    notice,
    error,
    startShare,
    stopShare: () => stopShare(),
  };
}
