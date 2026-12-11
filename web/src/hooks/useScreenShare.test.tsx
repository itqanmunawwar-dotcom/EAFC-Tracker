import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useScreenShare } from "./useScreenShare";
import type {
  PresenceState,
  RealtimeStatus,
  Room,
  RoomConfig,
  RoomHandlers,
  SignalMessage,
} from "../lib/signaling";

const CFG: RoomConfig = {
  url: "https://example.supabase.co",
  key: "sb_publishable_test",
  room: "main",
  iceServers: [],
};
const SHARER = "sharer0001aaaa";
const VIEWER = "viewer0002bbbb";
const OTHER = "other0003cccc";
const EARLY = "2000-01-01T00:00:00.000Z";

/** Just enough of RTCPeerConnection for the hook to drive. */
class FakePC {
  static instances: FakePC[] = [];
  connectionState = "new";
  localDescription: { type: string; sdp: string } | null = null;
  remoteDescription: { type: string; sdp: string } | null = null;
  ontrack: ((e: { streams: MediaStream[]; track: unknown }) => void) | null = null;
  onicecandidate: ((e: { candidate: unknown }) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  addTrack = vi.fn();
  addIceCandidate = vi.fn(async (_c: unknown) => {});
  close = vi.fn(() => {
    this.connectionState = "closed";
  });

  constructor(_cfg: unknown) {
    FakePC.instances.push(this);
  }
  async createOffer() {
    return { type: "offer", sdp: "offer-sdp" };
  }
  async createAnswer() {
    return { type: "answer", sdp: "answer-sdp" };
  }
  async setLocalDescription(d: { type: string; sdp: string }) {
    this.localDescription = d;
  }
  async setRemoteDescription(d: { type: string; sdp: string }) {
    this.remoteDescription = d;
  }
}

function makeStream(label: string) {
  const video = { kind: "video", label, stop: vi.fn(), onended: null as (() => void) | null };
  const audio = { kind: "audio", label, stop: vi.fn(), onended: null as (() => void) | null };
  const stream = { id: label, getTracks: () => [video, audio], getVideoTracks: () => [video] };
  return { stream: stream as unknown as MediaStream, video, audio };
}

const viewer = (peerId: string): PresenceState => ({ peerId, role: "viewer", startedAt: null });
const sharer = (peerId: string, startedAt: string): PresenceState => ({
  peerId,
  role: "sharer",
  startedAt,
});

let gdm = vi.fn();

function setup(config: RoomConfig = CFG) {
  const handlers: { current: RoomHandlers | null } = { current: null };
  const room = {
    track: vi.fn(async (_s: PresenceState) => {}),
    send: vi.fn(async (_m: SignalMessage) => {}),
    close: vi.fn(async () => {}),
  };
  const createRoom = vi.fn((_c: RoomConfig, _id: string, h: RoomHandlers): Room => {
    handlers.current = h;
    return room;
  });
  const rendered = renderHook(
    ({ enabled }: { enabled: boolean }) => useScreenShare({ enabled, config, createRoom }),
    { initialProps: { enabled: true } }
  );
  const emit = {
    status: (s: RealtimeStatus) => act(() => handlers.current!.onStatus(s)),
    presence: (states: PresenceState[]) => act(() => handlers.current!.onPresence(states)),
    signal: (m: SignalMessage) => act(() => handlers.current!.onSignal(m)),
  };
  return { ...rendered, room, createRoom, emit };
}

type Ctx = ReturnType<typeof setup>;

/** Connects to the room and returns my peer id (from the first Presence track). */
function connect(ctx: Ctx): string {
  ctx.emit.status("connected");
  return (ctx.room.track.mock.calls[0][0] as PresenceState).peerId;
}

function myShare(ctx: Ctx): PresenceState {
  return ctx.room.track.mock.calls.at(-1)![0] as PresenceState;
}

function joinCount(ctx: Ctx): number {
  return ctx.room.send.mock.calls.filter(([m]) => m.type === "join").length;
}

describe("useScreenShare", () => {
  beforeEach(() => {
    FakePC.instances = [];
    gdm = vi.fn();
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getDisplayMedia: gdm },
    });
    vi.stubGlobal("RTCPeerConnection", FakePC);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, "mediaDevices");
  });

  it("stays off and never opens a room when the page has no Supabase settings", () => {
    const ctx = setup({ ...CFG, url: "" });
    expect(ctx.createRoom).not.toHaveBeenCalled();
    expect(ctx.result.current.realtime).toBe("off");
  });

  it("joins the room as a viewer once connected", () => {
    const ctx = setup();
    const me = connect(ctx);
    expect(ctx.result.current.realtime).toBe("connected");
    expect(ctx.room.track).toHaveBeenLastCalledWith({ peerId: me, role: "viewer", startedAt: null });
    expect(ctx.result.current.canShare).toBe(true);
  });

  it("viewer joins automatically when a sharer appears and shows the incoming stream", async () => {
    const ctx = setup();
    const me = connect(ctx);
    ctx.emit.presence([viewer(me), sharer(SHARER, EARLY)]);
    expect(ctx.room.send).toHaveBeenCalledWith({ type: "join", from: me, to: SHARER });

    ctx.emit.signal({ type: "offer", from: SHARER, to: me, sdp: { type: "offer", sdp: "offer-sdp" } });
    await vi.waitFor(() =>
      expect(ctx.room.send).toHaveBeenCalledWith({
        type: "answer",
        from: me,
        to: SHARER,
        sdp: { type: "answer", sdp: "answer-sdp" },
      })
    );

    const pc = FakePC.instances[0];
    const { stream: remote } = makeStream("remote");
    act(() => pc.ontrack?.({ streams: [remote], track: {} }));
    expect(ctx.result.current.remoteStream).toBe(remote);

    pc.connectionState = "connected";
    act(() => pc.onconnectionstatechange?.());
    expect(ctx.result.current.connection).toBe("connected");
  });

  it("queues ICE candidates that arrive before the offer and applies them afterwards", async () => {
    const ctx = setup();
    const me = connect(ctx);
    ctx.emit.presence([viewer(me), sharer(SHARER, EARLY)]);
    const candidate = { candidate: "candidate:1 1 udp", sdpMid: "0", sdpMLineIndex: 0 };
    ctx.emit.signal({ type: "ice", from: SHARER, to: me, candidate });
    expect(FakePC.instances).toHaveLength(0);

    ctx.emit.signal({ type: "offer", from: SHARER, to: me, sdp: { type: "offer", sdp: "offer-sdp" } });
    await vi.waitFor(() => expect(FakePC.instances[0]?.addIceCandidate).toHaveBeenCalledWith(candidate));
  });

  it("sharer starts the picker, announces the share, and answers a viewer's join with an offer", async () => {
    const ctx = setup();
    const me = connect(ctx);
    const { stream, video } = makeStream("screen");
    gdm.mockResolvedValue(stream);

    await act(async () => {
      await ctx.result.current.startShare();
    });
    expect(gdm).toHaveBeenCalledWith({ video: { frameRate: 30 }, audio: true });
    expect(ctx.result.current.sharing).toBe(true);
    expect(myShare(ctx)).toMatchObject({ peerId: me, role: "sharer" });

    ctx.emit.presence([myShare(ctx), viewer(VIEWER)]);
    ctx.emit.signal({ type: "join", from: VIEWER, to: me });
    await vi.waitFor(() =>
      expect(ctx.room.send).toHaveBeenCalledWith({
        type: "offer",
        from: me,
        to: VIEWER,
        sdp: { type: "offer", sdp: "offer-sdp" },
      })
    );
    const pc = FakePC.instances[0];
    expect(pc.addTrack).toHaveBeenCalledTimes(2);
    expect(ctx.result.current.viewerCount).toBe(1);

    ctx.emit.signal({ type: "answer", from: VIEWER, to: me, sdp: { type: "answer", sdp: "answer-sdp" } });
    await vi.waitFor(() => expect(pc.remoteDescription).toEqual({ type: "answer", sdp: "answer-sdp" }));
    expect(video.stop).not.toHaveBeenCalled();
  });

  it("cancelling the screen picker is quiet and leaves nothing running", async () => {
    const ctx = setup();
    connect(ctx);
    gdm.mockRejectedValue(Object.assign(new Error("denied"), { name: "NotAllowedError" }));

    await act(async () => {
      await ctx.result.current.startShare();
    });
    expect(ctx.result.current.sharing).toBe(false);
    expect(ctx.result.current.notice).toBe("Screen share cancelled.");
    expect(ctx.result.current.error).toBeNull();
  });

  it("the browser's own Stop sharing bar ends the share for everyone", async () => {
    const ctx = setup();
    const me = connect(ctx);
    const { stream, video } = makeStream("screen");
    gdm.mockResolvedValue(stream);
    await act(async () => {
      await ctx.result.current.startShare();
    });

    act(() => video.onended?.());
    expect(video.stop).toHaveBeenCalled();
    expect(ctx.room.send).toHaveBeenLastCalledWith({ type: "stop", from: me, startedAt: expect.any(String) });
    expect(ctx.room.track).toHaveBeenLastCalledWith({ peerId: me, role: "viewer", startedAt: null });
    expect(ctx.result.current.sharing).toBe(false);
    expect(ctx.result.current.notice).toBe("You stopped sharing from the browser bar.");
  });

  it("the Stop button closes every viewer connection and stops the tracks", async () => {
    const ctx = setup();
    const me = connect(ctx);
    const { stream, video, audio } = makeStream("screen");
    gdm.mockResolvedValue(stream);
    await act(async () => {
      await ctx.result.current.startShare();
    });
    ctx.emit.presence([myShare(ctx), viewer(VIEWER)]);
    ctx.emit.signal({ type: "join", from: VIEWER, to: me });
    await vi.waitFor(() => expect(FakePC.instances).toHaveLength(1));

    act(() => ctx.result.current.stopShare());
    expect(FakePC.instances[0].close).toHaveBeenCalled();
    expect(video.stop).toHaveBeenCalled();
    expect(audio.stop).toHaveBeenCalled();
    expect(ctx.result.current.viewerCount).toBe(0);
    expect(ctx.result.current.sharing).toBe(false);
  });

  it("ignores signals from tabs that aren't in the room, or that are addressed to someone else", async () => {
    const ctx = setup();
    const me = connect(ctx);

    ctx.emit.signal({ type: "offer", from: SHARER, to: me, sdp: { type: "offer", sdp: "offer-sdp" } });
    expect(FakePC.instances).toHaveLength(0);

    ctx.emit.presence([viewer(me), sharer(SHARER, EARLY)]);
    ctx.emit.signal({ type: "offer", from: SHARER, to: OTHER, sdp: { type: "offer", sdp: "offer-sdp" } });
    expect(FakePC.instances).toHaveLength(0);
  });

  it("a stop from the sharer clears the stream I'm watching", async () => {
    const ctx = setup();
    const me = connect(ctx);
    ctx.emit.presence([viewer(me), sharer(SHARER, EARLY)]);
    ctx.emit.signal({ type: "offer", from: SHARER, to: me, sdp: { type: "offer", sdp: "offer-sdp" } });
    await vi.waitFor(() => expect(FakePC.instances).toHaveLength(1));
    const pc = FakePC.instances[0];
    const { stream: remote } = makeStream("remote");
    act(() => pc.ontrack?.({ streams: [remote], track: {} }));
    expect(ctx.result.current.remoteStream).toBe(remote);

    ctx.emit.signal({ type: "stop", from: SHARER, startedAt: EARLY });
    expect(ctx.result.current.remoteStream).toBeNull();
    expect(ctx.result.current.notice).toBe("The share has ended.");
    expect(pc.close).toHaveBeenCalled();
  });

  it("does not re-join a sharer whose stop arrived before Presence caught up", async () => {
    const ctx = setup();
    const me = connect(ctx);
    ctx.emit.presence([viewer(me), sharer(SHARER, EARLY)]);
    expect(joinCount(ctx)).toBe(1);
    ctx.emit.signal({ type: "offer", from: SHARER, to: me, sdp: { type: "offer", sdp: "offer-sdp" } });
    await vi.waitFor(() => expect(FakePC.instances).toHaveLength(1));

    ctx.emit.signal({ type: "stop", from: SHARER, startedAt: EARLY });
    expect(ctx.result.current.otherSharing).toBe(false);
    expect(ctx.result.current.remoteStream).toBeNull();

    // Presence still shows the old share for a moment: no new join, no "connecting".
    ctx.emit.presence([viewer(me), sharer(SHARER, EARLY)]);
    expect(joinCount(ctx)).toBe(1);
    expect(ctx.result.current.otherSharing).toBe(false);
    expect(ctx.result.current.connection).toBe("idle");
  });

  it("a new share from the same tab is picked up even if an old stop is still in mind", () => {
    const ctx = setup();
    const me = connect(ctx);
    ctx.emit.presence([viewer(me), sharer(SHARER, EARLY)]);
    ctx.emit.signal({ type: "stop", from: SHARER, startedAt: EARLY });

    const LATER = "2026-12-11T09:00:00.000Z";
    ctx.emit.presence([viewer(me), sharer(SHARER, LATER)]);
    expect(joinCount(ctx)).toBe(2);
    expect(ctx.result.current.otherSharing).toBe(true);
  });

  it("two tabs sharing at the same moment: the later one gives way", async () => {
    const ctx = setup();
    const me = connect(ctx);
    const { stream, video } = makeStream("screen");
    gdm.mockResolvedValue(stream);
    await act(async () => {
      await ctx.result.current.startShare();
    });

    ctx.emit.presence([myShare(ctx), sharer(OTHER, EARLY)]);
    expect(ctx.result.current.sharing).toBe(false);
    expect(video.stop).toHaveBeenCalled();
    expect(ctx.room.send).toHaveBeenLastCalledWith({ type: "stop", from: me, startedAt: expect.any(String) });
    expect(ctx.result.current.notice).toMatch(/Someone else started sharing/);
  });

  it("refuses to share while someone else is sharing", async () => {
    const ctx = setup();
    connect(ctx);
    ctx.emit.presence([viewer(ctx.room.track.mock.calls[0][0].peerId), sharer(SHARER, EARLY)]);
    expect(ctx.result.current.otherSharing).toBe(true);
    expect(ctx.result.current.canShare).toBe(false);

    await act(async () => {
      await ctx.result.current.startShare();
    });
    expect(gdm).not.toHaveBeenCalled();
    expect(ctx.result.current.error).toBe("Someone is already sharing. Wait for them to stop.");
  });

  it("re-sends the join until the offer arrives, then gives up", () => {
    vi.useFakeTimers();
    const ctx = setup();
    const me = connect(ctx);
    ctx.emit.presence([viewer(me), sharer(SHARER, EARLY)]);
    expect(joinCount(ctx)).toBe(1);

    act(() => vi.advanceTimersByTime(3_000 * 2));
    expect(joinCount(ctx)).toBe(3);

    act(() => vi.advanceTimersByTime(3_000 * 10));
    expect(joinCount(ctx)).toBe(5);
    expect(ctx.result.current.connection).toBe("failed");
    expect(ctx.result.current.error).toMatch(/didn't answer/);
  });

  it("leaving the Live tab stops my share, closes the room and clears everything", async () => {
    const ctx = setup();
    connect(ctx);
    const { stream, video } = makeStream("screen");
    gdm.mockResolvedValue(stream);
    await act(async () => {
      await ctx.result.current.startShare();
    });

    ctx.rerender({ enabled: false });
    expect(video.stop).toHaveBeenCalled();
    expect(ctx.room.close).toHaveBeenCalled();
    expect(ctx.result.current.realtime).toBe("off");
  });
});
