import { describe, expect, it } from "vitest";
import {
  compareSharers,
  parsePresence,
  parseSignal,
  pickSharer,
  shouldYieldShare,
  type PresenceState,
} from "./signaling";

const A = "aaaaaaaa-1111";
const EARLY = "2026-12-11T08:00:00.000Z";
const B = "bbbbbbbb-2222";
const C = "cccccccc-3333";
const sharer = (peerId: string, startedAt: string): PresenceState => ({
  peerId,
  role: "sharer",
  startedAt,
});
const viewer = (peerId: string): PresenceState => ({ peerId, role: "viewer", startedAt: null });

describe("parseSignal", () => {
  it("accepts well-formed messages of every type", () => {
    expect(parseSignal({ type: "join", from: A, to: B })).toEqual({ type: "join", from: A, to: B });
    expect(parseSignal({ type: "leave", from: A, to: B })).toEqual({ type: "leave", from: A, to: B });
    expect(parseSignal({ type: "stop", from: A, startedAt: EARLY })).toEqual({ type: "stop", from: A, startedAt: EARLY });
    expect(
      parseSignal({ type: "offer", from: A, to: B, sdp: { type: "offer", sdp: "v=0" } })
    ).toEqual({ type: "offer", from: A, to: B, sdp: { type: "offer", sdp: "v=0" } });
    expect(
      parseSignal({ type: "answer", from: B, to: A, sdp: { type: "answer", sdp: "v=0" } })
    ).toEqual({ type: "answer", from: B, to: A, sdp: { type: "answer", sdp: "v=0" } });
    expect(
      parseSignal({
        type: "ice",
        from: A,
        to: B,
        candidate: { candidate: "candidate:1 1 udp", sdpMid: "0", sdpMLineIndex: 0 },
      })
    ).toEqual({
      type: "ice",
      from: A,
      to: B,
      candidate: { candidate: "candidate:1 1 udp", sdpMid: "0", sdpMLineIndex: 0 },
    });
  });

  it("drops anything that is not an object or has no valid sender", () => {
    expect(parseSignal(null)).toBeNull();
    expect(parseSignal("join")).toBeNull();
    expect(parseSignal({ type: "stop" })).toBeNull();
    expect(parseSignal({ type: "stop", from: "x" })).toBeNull(); // too short
    expect(parseSignal({ type: "stop", from: "bad id with spaces!" })).toBeNull();
  });

  it("requires the start time on stop messages", () => {
    expect(parseSignal({ type: "stop", from: A })).toBeNull();
    expect(parseSignal({ type: "stop", from: A, startedAt: "not a date" })).toBeNull();
  });

  it("drops unknown types and missing recipients", () => {
    expect(parseSignal({ type: "hack", from: A, to: B })).toBeNull();
    expect(parseSignal({ type: "join", from: A })).toBeNull();
    expect(parseSignal({ type: "offer", from: A, sdp: { type: "offer", sdp: "v=0" } })).toBeNull();
  });

  it("checks SDP shape and size", () => {
    expect(parseSignal({ type: "offer", from: A, to: B, sdp: "v=0" })).toBeNull();
    expect(parseSignal({ type: "offer", from: A, to: B, sdp: { type: "answer", sdp: "v=0" } })).toBeNull();
    expect(parseSignal({ type: "answer", from: A, to: B, sdp: { type: "answer", sdp: "" } })).toBeNull();
    expect(
      parseSignal({ type: "answer", from: A, to: B, sdp: { type: "answer", sdp: "x".repeat(40_000) } })
    ).toBeNull();
  });

  it("checks ICE candidate shape and size", () => {
    expect(parseSignal({ type: "ice", from: A, to: B, candidate: "nope" })).toBeNull();
    expect(
      parseSignal({ type: "ice", from: A, to: B, candidate: { candidate: 5 } })
    ).toBeNull();
    expect(
      parseSignal({ type: "ice", from: A, to: B, candidate: { candidate: "c", sdpMid: 3 } })
    ).toBeNull();
    expect(
      parseSignal({ type: "ice", from: A, to: B, candidate: { candidate: "x".repeat(2_000) } })
    ).toBeNull();
  });
});

describe("parsePresence", () => {
  it("accepts viewers and sharers with a start time", () => {
    expect(parsePresence(viewer(A))).toEqual({ peerId: A, role: "viewer", startedAt: null });
    expect(parsePresence(sharer(B, "2026-12-11T08:00:00.000Z"))).toEqual(
      sharer(B, "2026-12-11T08:00:00.000Z")
    );
  });

  it("rejects bad roles, ids and sharers without a valid start time", () => {
    expect(parsePresence({ peerId: A, role: "admin", startedAt: null })).toBeNull();
    expect(parsePresence({ peerId: "no", role: "viewer", startedAt: null })).toBeNull();
    expect(parsePresence({ peerId: A, role: "sharer", startedAt: null })).toBeNull();
    expect(parsePresence({ peerId: A, role: "sharer", startedAt: "not a date" })).toBeNull();
    expect(parsePresence(null)).toBeNull();
  });
});

describe("sharer conflicts", () => {
  const early = sharer(A, "2026-12-11T08:00:00.000Z");
  const late = sharer(B, "2026-12-11T08:00:05.000Z");

  it("orders by start time, then by peer id", () => {
    expect(compareSharers(early, late)).toBeLessThan(0);
    const tie1 = sharer(A, "2026-12-11T08:00:00.000Z");
    const tie2 = sharer(B, "2026-12-11T08:00:00.000Z");
    expect(compareSharers(tie1, tie2)).toBeLessThan(0);
    expect(compareSharers(tie2, tie1)).toBeGreaterThan(0);
  });

  it("only the later sharer yields", () => {
    expect(shouldYieldShare(A, [early, late])).toBe(false);
    expect(shouldYieldShare(B, [early, late])).toBe(true);
  });

  it("a viewer never yields and a lone sharer keeps going", () => {
    expect(shouldYieldShare(C, [early, viewer(C)])).toBe(false);
    expect(shouldYieldShare(A, [early])).toBe(false);
  });

  it("viewers pick the earliest other sharer, ignoring themselves", () => {
    expect(pickSharer([viewer(C), late, early], C)?.peerId).toBe(A);
    expect(pickSharer([viewer(C)], C)).toBeNull();
    expect(pickSharer([early], A)).toBeNull();
  });
});
