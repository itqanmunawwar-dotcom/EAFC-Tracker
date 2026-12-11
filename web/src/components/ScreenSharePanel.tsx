import { useEffect, useRef, useState } from "react";
import { useScreenShare, type RealtimeState, type ScreenShare } from "../hooks/useScreenShare";
import type { RoomConfig } from "../lib/signaling";

interface ScreenSharePanelProps {
  config: RoomConfig;
}

export function ScreenSharePanel({ config }: ScreenSharePanelProps) {
  const share = useScreenShare({ enabled: true, config });
  const [muted, setMuted] = useState(true);

  const incomingLabel =
    share.connection === "connected"
      ? null
      : share.connection === "failed"
        ? "Couldn't connect"
        : "Connecting…";

  return (
    <section className="screenshare" aria-label="Screen share">
      <div className="ss-head">
        <span className="ss-title">🖥️ Screen share</span>
        <span className="ss-status">
          {share.sharing
            ? `You're sharing · ${share.viewerCount} watching`
            : share.remoteStream
              ? "Watching live"
              : share.otherSharing
                ? "Someone is sharing"
                : realtimeLabel(share.realtime)}
        </span>
      </div>

      {share.sharing && share.localStream ? (
        <>
          <VideoFeed stream={share.localStream} muted label="Your shared screen" />
          <div className="ss-row">
            <p className="ss-note">Everyone on the Live tab can watch this. Stop anytime.</p>
            <button type="button" className="ss-btn stop" onClick={share.stopShare}>
              Stop sharing
            </button>
          </div>
        </>
      ) : share.remoteStream ? (
        <>
          <VideoFeed stream={share.remoteStream} muted={muted} label="Shared screen" />
          <div className="ss-row">
            <p className="ss-note">
              {incomingLabel ?? "Live now. Starts muted; tap unmute for sound."}
            </p>
            <button type="button" className="ss-btn" onClick={() => setMuted((m) => !m)}>
              {muted ? "🔊 Unmute" : "🔇 Mute"}
            </button>
          </div>
        </>
      ) : (
        <div className="ss-row">
          <p className="ss-note">{idleNote(share)}</p>
          <button
            type="button"
            className="ss-btn"
            onClick={() => void share.startShare()}
            disabled={!share.canShare}
          >
            🖥️ Share screen
          </button>
        </div>
      )}

      {share.notice && <p className="ss-note">{share.notice}</p>}
      {share.error && <div className="error ss-error">{share.error}</div>}
    </section>
  );
}

/** What to say next to the Share button when nobody is being watched yet. */
function idleNote(share: ScreenShare): string {
  if (share.otherSharing) {
    return share.connection === "failed"
      ? "Couldn't connect to the share. Refresh the page to try again."
      : "Someone is sharing. Connecting to their screen…";
  }
  if (share.canShare) return "Share your screen with everyone on this page. Only one share at a time.";
  if (share.realtime === "connected") return "Sharing is busy right now.";
  return "Connecting to the share room…";
}

function realtimeLabel(state: RealtimeState): string {
  switch (state) {
    case "connected":
      return "Ready";
    case "connecting":
      return "Connecting…";
    case "error":
    case "closed":
      return "Offline";
    default:
      return "Not connected";
  }
}

/** A video element that plays the given stream. Keeps the stream attached across re-renders. */
function VideoFeed({ stream, muted, label }: { stream: MediaStream; muted: boolean; label: string }) {
  const ref = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.srcObject = stream;
    void el.play().catch(() => {
      // Autoplay can be refused; the user can press play on the video.
    });
    return () => {
      el.srcObject = null;
    };
  }, [stream]);

  return (
    <div className="ss-frame">
      <video ref={ref} autoPlay playsInline muted={muted} aria-label={label} />
      <button
        type="button"
        className="ss-full"
        onClick={() => void ref.current?.requestFullscreen?.()}
      >
        ⛶ Fullscreen
      </button>
    </div>
  );
}
