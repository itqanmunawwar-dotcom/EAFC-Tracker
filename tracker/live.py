"""The match being played right now, for the standings page's Live tab.

The engine calls Live.update() every tick with what it sees (cheap: a dict
compare). LiveThread uploads it to Supabase's one-row `live` table only when
something a viewer would notice changed (kickoff, a goal, the minute, pause,
players picked, full time), at most every MIN_GAP_S seconds, plus a heartbeat
every HEARTBEAT_S while a match is on so the page can tell the tracker is alive.
"""
from __future__ import annotations

import json
import logging
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone

from .match_state import Match

log = logging.getLogger("tracker")

MIN_GAP_S = 5          # never upload more often than this
HEARTBEAT_S = 30       # while playing, upload at least this often
PAUSED_AFTER_S = 8     # scoreboard hidden this long = paused / half time / replay
FULL_TIME_SHOW_S = 60  # a finished match stays on the Live tab this long, then "nothing on"
# `python -m tracker.main --local-live`: the local test server (tools.fake_supabase)
LOCAL_LIVE_URL = "http://127.0.0.1:54321"
LOCAL_LIVE_KEY = "local-secret"


def iso(ts: float | None) -> str | None:
    return datetime.fromtimestamp(ts, timezone.utc).isoformat(timespec="seconds") if ts else None


def state_of(now: float, current: Match | None, last_ended: Match | None) -> dict:
    """The live row: the match on now, else the one that ended in the last minute, else idle."""
    if last_ended is not None and (last_ended.ended_at is None or now - last_ended.ended_at >= FULL_TIME_SHOW_S):
        last_ended = None
    m, status = (current, "playing") if current else (last_ended, "ended") if last_ended else (None, "idle")
    if m is None:
        return {"id": "now", "status": "idle", "match_id": None}
    return {
        "id": "now", "status": status, "match_id": m.id,
        "home_player": m.home_player, "away_player": m.away_player,
        "home_code": m.home, "away_code": m.away,
        "home_team": m.home_team_name, "away_team": m.away_team_name,
        "home_goals": m.home_goals, "away_goals": m.away_goals,
        "minute": float(int(m.max_minute)),            # whole minutes: fewer uploads
        "paused": status == "playing" and now - m.last_seen >= PAUSED_AFTER_S,
        "went_to_pens": m.went_to_pens or m.home_pens is not None,
        "home_pens": m.home_pens, "away_pens": m.away_pens,
        "started_at": iso(m.started_at),
        "goals": [dict(g) for g in m.goals],           # the goal timeline
    }


class Live:
    """Latest live state, shared by the engine (writer) and LiveThread (reader)."""

    def __init__(self):
        self._lock = threading.Lock()
        self._state: dict | None = None
        self.version = 0
        self.changed = threading.Event()

    def update(self, state: dict) -> bool:
        with self._lock:
            if state == self._state:
                return False
            self._state, self.version = state, self.version + 1
        self.changed.set()
        return True

    def snapshot(self) -> tuple[int, dict | None]:
        with self._lock:
            return self.version, self._state


class LiveThread(threading.Thread):
    def __init__(self, url: str, key: str, live: Live, stop_event: threading.Event, timeout: float = 10):
        super().__init__(daemon=True, name="live")
        base = url.strip().rstrip("/").removesuffix("/rest/v1").rstrip("/")   # with or without /rest/v1
        self.endpoint = base + "/rest/v1/live?on_conflict=id"
        self.key, self.live, self.stop_event, self.timeout = key, live, stop_event, timeout
        self._failing = False
        self._no_goals_col = False          # Supabase table without the newer "goals" column

    def push(self, state: dict) -> None:
        from .sync import headers
        if self._no_goals_col:
            state = {k: v for k, v in state.items() if k != "goals"}
        body = json.dumps({**state, "updated_at": iso(time.time())}).encode()
        req = urllib.request.Request(self.endpoint, data=body, method="POST", headers={
            **headers(self.key), "Prefer": "resolution=merge-duplicates,return=minimal"})
        with urllib.request.urlopen(req, timeout=self.timeout):
            pass

    def step(self, pushed: int, last_push: float) -> tuple[int, float]:
        """One upload decision. Returns the new (pushed version, last push time)."""
        version, state = self.live.snapshot()
        now = time.time()
        if state is None:
            return pushed, last_push
        beat = state["status"] == "playing" and now - last_push >= HEARTBEAT_S
        if version == pushed and not beat:
            return pushed, last_push
        try:
            try:
                self.push(state)
            except urllib.error.HTTPError as e:
                # schema.sql not re-run yet: no "goals" column. Send the rest without it.
                if e.code != 400 or self._no_goals_col or "goals" not in e.read().decode("utf-8", "replace"):
                    raise
                self._no_goals_col = True
                log.warning("live: Supabase has no 'goals' column yet (re-run supabase/schema.sql); "
                            "sending live updates without the goal timeline")
                self.push(state)
            if self._failing:
                log.info("live updates working again")
            self._failing = False
            return version, now
        except Exception as e:                  # offline, or schema.sql not re-run yet
            if not self._failing:
                from .sync import describe_error
                log.warning("live update failed (will keep trying): %s", describe_error(e))
            self._failing = True
            return pushed, now                  # wait a full gap/heartbeat before retrying

    def run(self) -> None:
        pushed, last_push = -1, 0.0
        while not self.stop_event.is_set():
            self.live.changed.wait(HEARTBEAT_S)
            self.live.changed.clear()
            gap = MIN_GAP_S - (time.time() - last_push)
            if gap > 0 and self.stop_event.wait(gap):
                return
            pushed, last_push = self.step(pushed, last_push)
