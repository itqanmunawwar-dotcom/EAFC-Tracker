import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScreenShare } from "../hooks/useScreenShare";
import { ScreenSharePanel } from "./ScreenSharePanel";

const hookState: { current: ScreenShare } = {
  current: undefined as unknown as ScreenShare,
};

vi.mock("../hooks/useScreenShare", () => ({
  useScreenShare: () => hookState.current,
}));

function state(patch: Partial<ScreenShare>): ScreenShare {
  return {
    sharing: false,
    localStream: null,
    remoteStream: null,
    otherSharing: false,
    viewerCount: 0,
    connection: "idle",
    realtime: "connected",
    canShare: true,
    notice: null,
    error: null,
    startShare: vi.fn(async () => {}),
    stopShare: vi.fn(),
    ...patch,
  };
}

const CONFIG = { url: "https://x.supabase.co", key: "k", room: "main", iceServers: [] };

describe("ScreenSharePanel", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    hookState.current = state({});
    // jsdom has no media playback; real browsers return a promise here.
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  });

  it("offers a Share button that starts the share when clicked", () => {
    const startShare = vi.fn(async () => {});
    hookState.current = state({ startShare });
    render(<ScreenSharePanel config={CONFIG} />);
    fireEvent.click(screen.getByRole("button", { name: /share screen/i }));
    expect(startShare).toHaveBeenCalled();
  });

  it("disables Share while someone else is sharing", () => {
    hookState.current = state({ canShare: false, otherSharing: true });
    render(<ScreenSharePanel config={CONFIG} />);
    expect((screen.getByRole("button", { name: /share screen/i }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows the sharer's preview with a Stop button and viewer count", () => {
    const stopShare = vi.fn();
    hookState.current = state({
      sharing: true,
      localStream: {} as MediaStream,
      viewerCount: 2,
      stopShare,
    });
    render(<ScreenSharePanel config={CONFIG} />);
    expect(screen.getByText(/you're sharing · 2 watching/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /stop sharing/i }));
    expect(stopShare).toHaveBeenCalled();
  });

  it("shows the incoming share muted, with an unmute toggle", () => {
    hookState.current = state({ otherSharing: true, remoteStream: {} as MediaStream, connection: "connected" });
    render(<ScreenSharePanel config={CONFIG} />);
    const toggle = screen.getByRole("button", { name: /unmute/i });
    fireEvent.click(toggle);
    expect(screen.getByRole("button", { name: /mute/i })).toBeTruthy();
  });

  it("shows errors and notices", () => {
    hookState.current = state({ error: "Something broke", notice: "Screen share cancelled." });
    render(<ScreenSharePanel config={CONFIG} />);
    expect(screen.getByText("Something broke")).toBeTruthy();
    expect(screen.getByText("Screen share cancelled.")).toBeTruthy();
  });
});
