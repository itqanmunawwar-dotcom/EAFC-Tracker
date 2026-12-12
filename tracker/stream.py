"""Automatic WebRTC screen sharing from the gaming PC to the Live tab.

When the tracker sees the "Select Teams" screen (or a match in progress), it
starts streaming the primary monitor over WebRTC peer-to-peer to anyone watching
the Live tab. Signaling uses the same Supabase Realtime channel (`screen-share:<room>`)
and JSON message format as `web/src/lib/signaling.ts`, so viewers auto-connect
and auto-play with no extra server.

Requires `aiortc` and `websockets` (listed in requirements.txt). If either is
missing, the tracker logs a note and keeps tracking matches without streaming.
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
import secrets
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

log = logging.getLogger("tracker")

DEFAULT_ROOM = "main"
DEFAULT_FPS = 10
DEFAULT_WIDTH = 854
DEFAULT_HEIGHT = 480
DEFAULT_MAX_VIEWERS = 3
DEFAULT_ICE_SERVERS = [{"urls": "stun:stun.l.google.com:19302"}]
HEARTBEAT_S = 25
RETRY_COOLDOWN_S = 15

_DOCS_CONFIG = Path(__file__).resolve().parent.parent / "docs" / "config.js"


def _publishable_key_from_docs(path: Path = _DOCS_CONFIG) -> str:
    """Read the publishable (anon) key from docs/config.js for Supabase Realtime."""
    try:
        text = path.read_text(encoding="utf-8")
    except OSError:
        return ""
    m = re.search(r"""\bkey\s*:\s*["'](sb_publishable_[^"']+|eyJ[^"']+)["']""", text)
    return m.group(1) if m else ""


def resolve_realtime_key(cfg: dict, docs_config: Path = _DOCS_CONFIG) -> str:
    """Pick the API key for Supabase Realtime WebSockets.

    Supabase Realtime rejects `sb_secret_*` keys; when `config.yaml` uses a
    secret key for REST writes, fall back to `screen_share.key` or the
    publishable key in `docs/config.js`.
    """
    sb = cfg.get("supabase") or {}
    ss = cfg.get("screen_share") or {}
    explicit = (ss.get("key") or "").strip()
    if explicit:
        return explicit
    sb_key = (sb.get("key") or "").strip()
    if sb_key.startswith("sb_secret_"):
        pub = _publishable_key_from_docs(docs_config)
        if pub:
            return pub
    return sb_key


def realtime_ws_url(supabase_url: str, key: str) -> str:
    """Build the Supabase Realtime Phoenix WebSocket URL from the project URL."""
    base = supabase_url.strip().rstrip("/").removesuffix("/rest/v1").rstrip("/")
    parsed = urlparse(base)
    scheme = "wss" if parsed.scheme == "https" else "ws"
    return f"{scheme}://{parsed.netloc}/realtime/v1/websocket?apikey={key}&vsn=1.0.0"


def new_peer_id() -> str:
    return secrets.token_hex(16)


def parse_signal(raw: Any) -> dict[str, Any] | None:
    """Validate an incoming broadcast signal payload (matches web/src/lib/signaling.ts)."""
    if not isinstance(raw, dict):
        return None
    msg_type = raw.get("type")
    sender = raw.get("from")
    if not isinstance(sender, str) or len(sender) < 8:
        return None
    if msg_type in ("join", "leave"):
        to = raw.get("to")
        return {"type": msg_type, "from": sender, "to": to} if isinstance(to, str) else None
    if msg_type == "answer":
        to = raw.get("to")
        sdp = raw.get("sdp")
        if isinstance(to, str) and isinstance(sdp, dict) and sdp.get("type") == "answer" and isinstance(sdp.get("sdp"), str):
            return {"type": "answer", "from": sender, "to": to, "sdp": sdp}
        return None
    if msg_type == "ice":
        to = raw.get("to")
        cand = raw.get("candidate")
        if isinstance(to, str) and isinstance(cand, dict) and isinstance(cand.get("candidate"), str):
            return {"type": "ice", "from": sender, "to": to, "candidate": cand}
        return None
    return None


def _make_screen_track(fps: int, width: int, height: int):
    """Create a low-overhead aiortc VideoStreamTrack using mss + FFmpeg swscale.

    Uses BGRA -> YUV420P directly via av.VideoFrame.reformat() (SIMD C code, no
    PIL resize or extra RGB copy) and paces frames at the configured low FPS so
    the gaming PC's CPU stays free for EA FC 26.
    """
    from fractions import Fraction

    import av
    import mss
    import numpy as np
    from aiortc import VideoStreamTrack

    clock_rate = 90000
    time_base = Fraction(1, clock_rate)
    interval = 1.0 / max(1, fps)

    class ScreenTrack(VideoStreamTrack):
        kind = "video"

        def __init__(self) -> None:
            super().__init__()
            self._sct = mss.mss()
            self._mon = self._sct.monitors[1]
            self._start: float | None = None
            self._next_t: float = 0.0

        async def recv(self):
            now = time.monotonic()
            if self._start is None:
                self._start = now
                self._next_t = now
            else:
                self._next_t += interval
                wait = self._next_t - now
                if wait > 0:
                    await asyncio.sleep(wait)
                elif wait < -interval:
                    # Fell behind (e.g. game spike): jump ahead instead of bursting frames
                    self._next_t = time.monotonic()

            raw = self._sct.grab(self._mon)
            bgra = np.frombuffer(raw.bgra, dtype=np.uint8).reshape((raw.height, raw.width, 4))
            frame = av.VideoFrame.from_ndarray(bgra, format="bgra")
            frame = frame.reformat(width=width, height=height, format="yuv420p")
            frame.pts = int((time.monotonic() - self._start) * clock_rate)
            frame.time_base = time_base
            return frame

        def stop(self) -> None:
            super().stop()
            try:
                self._sct.close()
            except Exception:
                pass

    return ScreenTrack()


def _parse_ice_candidate(cand: dict[str, Any]):
    """Convert a browser RTCIceCandidateInit dict into an aiortc RTCIceCandidate."""
    from aiortc.sdp import candidate_from_sdp

    line = cand.get("candidate", "")
    if not line:
        return None
    sdp_part = line[len("candidate:"):] if line.startswith("candidate:") else line
    parsed = candidate_from_sdp(sdp_part)
    parsed.sdpMid = cand.get("sdpMid")
    parsed.sdpMLineIndex = cand.get("sdpMLineIndex")
    return parsed


def _build_rtc_config(ice_servers: list[dict[str, Any]]):
    from aiortc import RTCConfiguration, RTCIceServer

    servers = []
    for s in ice_servers or DEFAULT_ICE_SERVERS:
        urls = s.get("urls")
        if not urls:
            continue
        servers.append(
            RTCIceServer(
                urls=urls,
                username=s.get("username"),
                credential=s.get("credential"),
            )
        )
    return RTCConfiguration(iceServers=servers)


class _RealtimeSession:
    """Asyncio session that joins Supabase Realtime as a sharer and serves WebRTC viewers."""

    def __init__(
        self,
        supabase_url: str,
        key: str,
        room: str,
        ice_servers: list[dict[str, Any]],
        fps: int,
        width: int,
        height: int,
        max_viewers: int = DEFAULT_MAX_VIEWERS,
    ) -> None:
        self.ws_url = realtime_ws_url(supabase_url, key)
        self.topic = f"realtime:screen-share:{room}"
        self.ice_servers = ice_servers
        self.fps = fps
        self.width = width
        self.height = height
        self.max_viewers = max(1, max_viewers)
        self.key = key
        self.peer_id = new_peer_id()
        self.started_at = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
        self._ref = 0
        self._join_ref: str | None = None
        self._ws: Any = None
        self._pcs: dict[str, Any] = {}
        self._pending_ice: dict[str, list[dict[str, Any]]] = {}
        self._track: Any = None
        self._relay: Any = None

    def _next_ref(self) -> str:
        self._ref += 1
        return str(self._ref)

    async def _send_phx(self, topic: str, event: str, payload: dict[str, Any]) -> None:
        if self._ws is None:
            return
        # Supabase Realtime drops channel pushes without join_ref after phx_join.
        msg: dict[str, Any] = {
            "topic": topic,
            "event": event,
            "payload": payload,
            "ref": self._next_ref(),
        }
        if self._join_ref is not None and topic == self.topic:
            msg["join_ref"] = self._join_ref
        await self._ws.send(json.dumps(msg))

    async def _send_signal(self, payload: dict[str, Any]) -> None:
        await self._send_phx(
            self.topic,
            "broadcast",
            {"type": "broadcast", "event": "signal", "payload": payload},
        )

    async def _close_viewer(self, viewer_id: str) -> None:
        pc = self._pcs.pop(viewer_id, None)
        self._pending_ice.pop(viewer_id, None)
        if pc is not None:
            try:
                await pc.close()
            except Exception:
                pass
        # Stop screen capture completely when nobody is watching (0% capture CPU).
        if not self._pcs and self._track is not None:
            self._track.stop()
            self._track = None
            self._relay = None

    async def _offer_to(self, viewer_id: str) -> None:
        from aiortc import RTCPeerConnection
        from aiortc.contrib.media import MediaRelay

        if viewer_id not in self._pcs and len(self._pcs) >= self.max_viewers:
            log.info("screen share: viewer %s skipped (max_viewers=%d reached)", viewer_id[:8], self.max_viewers)
            return
        await self._close_viewer(viewer_id)
        if self._track is None:
            self._track = _make_screen_track(self.fps, self.width, self.height)
            self._relay = MediaRelay()

        pc = RTCPeerConnection(configuration=_build_rtc_config(self.ice_servers))
        self._pcs[viewer_id] = pc
        pc.addTrack(self._relay.subscribe(self._track))

        @pc.on("connectionstatechange")
        async def _on_state() -> None:
            if pc.connectionState in ("failed", "closed"):
                if self._pcs.get(viewer_id) is pc:
                    await self._close_viewer(viewer_id)

        try:
            offer = await pc.createOffer()
            await pc.setLocalDescription(offer)
            # Wait briefly for ICE gathering so the offer carries candidates.
            for _ in range(20):
                if pc.iceGatheringState == "complete":
                    break
                await asyncio.sleep(0.05)
            await self._send_signal(
                {
                    "type": "offer",
                    "from": self.peer_id,
                    "to": viewer_id,
                    "sdp": {"type": "offer", "sdp": pc.localDescription.sdp},
                }
            )
            log.info("screen share: sent offer to viewer %s (%d watching)", viewer_id[:8], len(self._pcs))
        except Exception:
            log.exception("screen share: offer failed for %s", viewer_id[:8])
            await self._close_viewer(viewer_id)

    async def _apply_answer(self, viewer_id: str, sdp_str: str) -> None:
        from aiortc import RTCSessionDescription

        pc = self._pcs.get(viewer_id)
        if pc is None:
            return
        try:
            await pc.setRemoteDescription(RTCSessionDescription(sdp=sdp_str, type="answer"))
            for cand in self._pending_ice.pop(viewer_id, []):
                parsed = _parse_ice_candidate(cand)
                if parsed is not None:
                    await pc.addIceCandidate(parsed)
        except Exception:
            log.exception("screen share: answer failed for %s", viewer_id[:8])
            await self._close_viewer(viewer_id)

    async def _add_ice(self, viewer_id: str, cand: dict[str, Any]) -> None:
        pc = self._pcs.get(viewer_id)
        if pc is None or pc.remoteDescription is None:
            self._pending_ice.setdefault(viewer_id, []).append(cand)
            return
        try:
            parsed = _parse_ice_candidate(cand)
            if parsed is not None:
                await pc.addIceCandidate(parsed)
        except Exception:
            pass

    async def _handle_signal(self, msg: dict[str, Any]) -> None:
        if msg.get("to") != self.peer_id:
            return
        mtype = msg["type"]
        sender = msg["from"]
        if mtype == "join":
            await self._offer_to(sender)
        elif mtype == "leave":
            await self._close_viewer(sender)
        elif mtype == "answer":
            await self._apply_answer(sender, msg["sdp"]["sdp"])
        elif mtype == "ice":
            await self._add_ice(sender, msg["candidate"])

    async def run(self, stop_flag: asyncio.Event) -> None:
        import websockets

        async with websockets.connect(self.ws_url, ping_interval=None) as ws:
            self._ws = ws
            join_ref = self._next_ref()
            self._join_ref = join_ref
            await ws.send(
                json.dumps(
                    {
                        "topic": self.topic,
                        "event": "phx_join",
                        "payload": {
                            "config": {
                                "broadcast": {"ack": False, "self": False},
                                "presence": {"key": self.peer_id, "enabled": True},
                            },
                            "access_token": self.key,
                        },
                        "ref": join_ref,
                        "join_ref": join_ref,
                    }
                )
            )
            # Wait for phx_join reply before tracking presence so Supabase registers it.
            joined = False
            while not stop_flag.is_set() and not joined:
                raw = await asyncio.wait_for(ws.recv(), timeout=10)
                data = json.loads(raw)
                if data.get("event") == "phx_reply" and data.get("ref") == join_ref:
                    status = (data.get("payload") or {}).get("status")
                    if status != "ok":
                        raise RuntimeError(f"phx_join rejected: {data.get('payload')}")
                    joined = True
            if stop_flag.is_set():
                return

            await self._send_phx(
                self.topic,
                "presence",
                {
                    "type": "presence",
                    "event": "track",
                    "payload": {
                        "peerId": self.peer_id,
                        "role": "sharer",
                        "startedAt": self.started_at,
                    },
                },
            )
            log.info("screen share: live on room '%s' (peer %s)", self.topic.split(":")[-1], self.peer_id[:8])

            async def _heartbeat() -> None:
                while not stop_flag.is_set():
                    try:
                        await asyncio.wait_for(stop_flag.wait(), timeout=HEARTBEAT_S)
                    except asyncio.TimeoutError:
                        await self._send_phx("phoenix", "heartbeat", {})

            hb_task = asyncio.create_task(_heartbeat())
            try:
                while not stop_flag.is_set():
                    recv_task = asyncio.create_task(ws.recv())
                    stop_task = asyncio.create_task(stop_flag.wait())
                    done, pending = await asyncio.wait(
                        {recv_task, stop_task}, return_when=asyncio.FIRST_COMPLETED
                    )
                    for t in pending:
                        t.cancel()
                    if stop_task in done:
                        break
                    raw = recv_task.result()
                    data = json.loads(raw)
                    ev = data.get("event")
                    if ev == "broadcast":
                        inner = (data.get("payload") or {}).get("payload")
                        sig = parse_signal(inner)
                        if sig is not None:
                            await self._handle_signal(sig)
                    elif ev in ("phx_error", "phx_close"):
                        log.warning("screen share: channel event %s: %s", ev, data.get("payload"))
                        break
            finally:
                hb_task.cancel()
                try:
                    await self._send_signal(
                        {"type": "stop", "from": self.peer_id, "startedAt": self.started_at}
                    )
                    await self._send_phx(
                        self.topic,
                        "presence",
                        {"type": "presence", "event": "untrack"},
                    )
                except Exception:
                    pass
                for vid in list(self._pcs):
                    await self._close_viewer(vid)
                if self._track is not None:
                    self._track.stop()
                    self._track = None
                self._ws = None
                log.info("screen share: stopped")


class ScreenStreamer:
    """Thread-safe controller used by Engine and main.py to auto-start/stop sharing."""

    def __init__(self, cfg: dict) -> None:
        sb = cfg.get("supabase") or {}
        ss = cfg.get("screen_share") or {}
        self.url: str = (sb.get("url") or "").strip()
        self.key: str = resolve_realtime_key(cfg)
        # Realtime rejects sb_secret_* ; only a publishable/anon key can share.
        key_ok = bool(self.key) and not self.key.startswith("sb_secret_")
        self.enabled: bool = bool(ss.get("enabled", True)) and bool(self.url) and key_ok
        self.room: str = str(ss.get("room") or DEFAULT_ROOM).strip() or DEFAULT_ROOM
        self.fps: int = int(ss.get("fps") or DEFAULT_FPS)
        self.width: int = int(ss.get("width") or DEFAULT_WIDTH)
        self.height: int = int(ss.get("height") or DEFAULT_HEIGHT)
        self.max_viewers: int = int(ss.get("max_viewers") or DEFAULT_MAX_VIEWERS)
        self.ice_servers: list[dict[str, Any]] = list(ss.get("ice_servers") or DEFAULT_ICE_SERVERS)

        self._lock = threading.Lock()
        self._thread: threading.Thread | None = None
        self._loop: asyncio.AbstractEventLoop | None = None
        self._stop_flag: asyncio.Event | None = None
        self._retry_after: float = 0.0
        self._user_stopped = False
        self._deps_checked = False
        self._deps_ok = False

    @property
    def active(self) -> bool:
        with self._lock:
            return self._thread is not None and self._thread.is_alive()

    def _check_deps(self) -> bool:
        if self._deps_checked:
            return self._deps_ok
        self._deps_checked = True
        try:
            import aiortc  # noqa: F401
            import av  # noqa: F401
            import websockets  # noqa: F401
            self._deps_ok = True
        except ImportError as e:
            log.warning("screen share disabled: missing Python package (%s). Run setup.bat to install.", e)
            self._deps_ok = False
        return self._deps_ok

    def why_disabled(self) -> str:
        """Human reason sharing cannot start, or empty when it can."""
        if not self.url:
            return "Missing supabase.url in config.yaml."
        if not self.key:
            return "Missing a publishable Realtime key (docs/config.js or screen_share.key)."
        if self.key.startswith("sb_secret_"):
            return "Realtime rejects the secret key. Add the publishable key to docs/config.js."
        if not self._check_deps():
            return "Missing Python packages. Run setup.bat."
        if not self.enabled:
            return "Screen share is turned off in config.yaml."
        return ""

    def start(self, *, force: bool = False) -> str:
        """Start sharing. Returns started / already / disabled / cooling_down / user_stopped.

        force=True is for the tray button: clear a prior stop, skip the cooldown, and
        restart a stuck session so a click always tries again.
        """
        reason = self.why_disabled()
        if reason:
            log.warning("screen share: not starting (%s)", reason)
            return "disabled"
        if force:
            self._stop_and_wait()
            with self._lock:
                self._user_stopped = False
                self._retry_after = 0.0
        with self._lock:
            if self._user_stopped and not force:
                return "user_stopped"
            if self._thread is not None and self._thread.is_alive():
                return "already"
            if not force and time.monotonic() < self._retry_after:
                return "cooling_down"
            t = threading.Thread(target=self._run_thread, daemon=True, name="screen-share")
            self._thread = t
            t.start()
        return "started"

    def release(self) -> None:
        """Allow sharing again after a tray stop, or when a new game session begins."""
        with self._lock:
            self._user_stopped = False

    def stop(self, *, user: bool = False) -> None:
        with self._lock:
            if user:
                self._user_stopped = True
            loop = self._loop
            flag = self._stop_flag
            self._retry_after = 0.0
        if loop is not None and flag is not None:
            loop.call_soon_threadsafe(flag.set)

    def _stop_and_wait(self, timeout: float = 2.0) -> None:
        """Stop an existing session and wait briefly so a forced restart can begin cleanly."""
        with self._lock:
            thread = self._thread
        if thread is None or not thread.is_alive():
            return
        self.stop(user=False)
        thread.join(timeout=timeout)

    def _run_thread(self) -> None:
        loop = asyncio.new_event_loop()
        asyncio.set_event_loop(loop)
        flag = asyncio.Event()
        with self._lock:
            self._loop = loop
            self._stop_flag = flag
        session = _RealtimeSession(
            self.url, self.key, self.room, self.ice_servers, self.fps, self.width, self.height, self.max_viewers
        )
        try:
            loop.run_until_complete(session.run(flag))
        except Exception:
            log.exception("screen share: session ended with error (retrying in %ds)", RETRY_COOLDOWN_S)
            with self._lock:
                self._retry_after = time.monotonic() + RETRY_COOLDOWN_S
        finally:
            with self._lock:
                self._loop = None
                self._stop_flag = None
                self._thread = None
            loop.close()


def main() -> None:
    """Run screen sharing standalone from the command line: `python -m tracker.stream`."""
    import argparse

    ap = argparse.ArgumentParser(description="Stream this PC's screen to the EAFC Tracker Live tab.")
    ap.add_argument("--config", default="config.yaml", help="Path to config.yaml (default: config.yaml)")
    ap.add_argument("--room", help="Override screen_share.room (default: main)")
    ap.add_argument("--fps", type=int, help=f"Override fps (default: {DEFAULT_FPS})")
    ap.add_argument("--width", type=int, help=f"Override width (default: {DEFAULT_WIDTH})")
    ap.add_argument("--height", type=int, help=f"Override height (default: {DEFAULT_HEIGHT})")
    ap.add_argument("--max-viewers", type=int, help=f"Override max viewers (default: {DEFAULT_MAX_VIEWERS})")
    args = ap.parse_args()

    import yaml

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s", datefmt="%H:%M:%S")
    cfg_path = Path(args.config)
    cfg = yaml.safe_load(cfg_path.read_text(encoding="utf-8")) if cfg_path.exists() else {}
    ss = dict(cfg.get("screen_share") or {})
    if args.room:
        ss["room"] = args.room
    if args.fps:
        ss["fps"] = args.fps
    if args.width:
        ss["width"] = args.width
    if args.height:
        ss["height"] = args.height
    if args.max_viewers:
        ss["max_viewers"] = args.max_viewers
    ss["enabled"] = True
    cfg["screen_share"] = ss

    streamer = ScreenStreamer(cfg)
    if not streamer.enabled:
        raise SystemExit("Missing supabase.url / key in config.yaml (or docs/config.js).")
    if not streamer._check_deps():
        raise SystemExit(1)

    log.info("Starting standalone screen share (%dx%d @ %dfps, room='%s'). Press Ctrl+C to stop.",
             streamer.width, streamer.height, streamer.fps, streamer.room)
    streamer.start()
    try:
        while streamer.active:
            time.sleep(0.5)
    except KeyboardInterrupt:
        log.info("Stopping...")
        streamer.stop()
        time.sleep(0.5)


if __name__ == "__main__":
    main()
