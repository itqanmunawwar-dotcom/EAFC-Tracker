"""Upload finished matches to Supabase (its REST API, no extra packages).

Matches are always saved to the local SQLite file first; this thread copies new
and changed rows up. With no internet it just retries later, nothing is lost.

config.yaml:
    supabase:
      url: https://<project>.supabase.co
      key: <secret key>     # Supabase → Project Settings → API Keys → secret (service_role)
"""
from __future__ import annotations

import json
import logging
import threading
import urllib.error
import urllib.request
from datetime import datetime, timezone

from .store import Store

log = logging.getLogger("tracker")

BOOLS = ("ended_early", "went_to_pens", "vs_ai", "deleted")
FIELDS = ("id", "played_at", "session_date", "home_player", "away_player", "home_code",
          "away_code", "home_team", "away_team", "home_goals", "away_goals", "ended_early",
          "ended_minute", "went_to_pens", "home_pens", "away_pens", "vs_ai", "restart_of",
          "source", "deleted", "goals")
IDLE_CHECK_S = 300          # look for leftovers / new players this often
RETRY_S = (30, 60, 120, 300)


def to_remote(row) -> dict:
    have = row.keys()
    out = {k: row[k] if k in have else None for k in FIELDS}   # an old local file may lack new columns
    for k in BOOLS:
        out[k] = bool(out[k])
    try:
        out["goals"] = json.loads(out["goals"]) if out["goals"] else None
    except ValueError:
        out["goals"] = None
    # local rows hold naive local time; send it with this PC's UTC offset
    out["played_at"] = datetime.fromisoformat(row["played_at"]).astimezone().isoformat()
    out["updated_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    return out


def headers(key: str) -> dict:
    h = {"apikey": key, "Content-Type": "application/json"}
    if key.startswith("eyJ"):                  # legacy JWT keys also go in Authorization
        h["Authorization"] = f"Bearer {key}"
    return h


class Uploader:
    def __init__(self, url: str, key: str, store: Store, timeout: float = 15):
        self.base = url.strip().rstrip("/").removesuffix("/rest/v1").rstrip("/")   # with or without /rest/v1
        self.endpoint = self.base + "/rest/v1/matches?on_conflict=id"
        self.key, self.store, self.timeout = key, store, timeout

    def fetch_players(self) -> list[str]:
        """The shared player list (added from the standings page)."""
        req = urllib.request.Request(self.base + "/rest/v1/players?select=name&order=name",
                                     headers=headers(self.key))
        with urllib.request.urlopen(req, timeout=self.timeout) as r:
            return [row["name"] for row in json.load(r)]

    def fetch_renames(self) -> list[tuple[str, str]]:
        """Every player rename made on the page, oldest first."""
        req = urllib.request.Request(self.base + "/rest/v1/player_renames?select=old_name,new_name&order=id",
                                     headers=headers(self.key))
        with urllib.request.urlopen(req, timeout=self.timeout) as r:
            return [(row["old_name"], row["new_name"]) for row in json.load(r)]

    _no_goals_col = False

    def _post(self, out: list) -> None:
        req = urllib.request.Request(self.endpoint, data=json.dumps(out).encode(), method="POST", headers={
            **headers(self.key), "Prefer": "resolution=merge-duplicates,return=minimal"})
        with urllib.request.urlopen(req, timeout=self.timeout):
            pass

    def push(self) -> int:
        """Upload everything pending. Returns rows sent; raises on network/API errors."""
        sent = 0
        while True:
            rows = self.store.unsynced()
            if not rows:
                return sent
            out = [to_remote(r) for r in rows]
            if self._no_goals_col:
                for o in out:
                    o.pop("goals", None)
            try:
                self._post(out)
            except urllib.error.HTTPError as e:
                if e.code != 400 or self._no_goals_col or "goals" not in e.read().decode(errors="replace"):
                    raise
                # schema.sql not re-run yet: upload without the goal minutes
                log.warning("matches table has no goals column (re-run supabase/schema.sql): "
                            "uploading without goal minutes")
                self._no_goals_col = True
                for o in out:
                    o.pop("goals", None)
                self._post(out)
            self.store.mark_synced([(r["id"], r["rev"]) for r in rows])
            sent += len(rows)
            if len(rows) < 200:
                return sent


def describe_error(e: Exception) -> str:
    if isinstance(e, urllib.error.HTTPError):
        detail = e.read().decode(errors="replace")[:300]
        hint = {401: " (wrong key?)", 403: " (use the SECRET key, not the publishable one)",
                404: " (wrong url, or schema.sql not run yet?)"}.get(e.code, "")
        return f"HTTP {e.code}{hint}: {detail}"
    return str(getattr(e, "reason", e))


class SyncThread(threading.Thread):
    """Wakes when the store changes (or every few minutes) and uploads."""

    def __init__(self, uploader: Uploader, stop_event: threading.Event, roster=None):
        super().__init__(daemon=True, name="sync")
        self.up, self.stop_event, self.roster = uploader, stop_event, roster

    _players_failing = False
    _renames_failing = False

    def _refresh_players(self) -> None:
        """Separate from uploads: a missing players table must not block matches."""
        if self.roster is None:
            return
        try:
            self.roster.update(self.up.fetch_players())
            self._players_failing = False
        except Exception as e:
            if not self._players_failing:
                log.warning("couldn't fetch the player list (using the cached one): %s",
                            describe_error(e))
            self._players_failing = True
        try:                                   # before uploading, so old names can't come back
            renames = self.up.fetch_renames()
            self.roster.set_renames(renames)
            n = self.up.store.apply_renames(renames)
            if n:
                log.info("renamed players in %d saved match%s", n, "" if n == 1 else "es")
        except Exception as e:
            if not self._renames_failing:
                log.warning("couldn't fetch player renames (re-run supabase/schema.sql?): %s",
                            describe_error(e))
            self._renames_failing = True
        else:
            self._renames_failing = False

    def run(self) -> None:
        failures = 0
        changed = self.up.store.changed
        changed.set()                          # first pass: anything left from last time
        while not self.stop_event.is_set():
            if failures:
                wait = RETRY_S[min(failures, len(RETRY_S)) - 1]
                self.stop_event.wait(wait)
            else:
                changed.wait(IDLE_CHECK_S)
            if self.stop_event.is_set():
                return
            changed.clear()
            self._refresh_players()
            try:
                n = self.up.push()
                if n:
                    log.info("uploaded %d match%s", n, "" if n == 1 else "es")
                if failures:
                    log.info("upload working again")
                failures = 0
            except Exception as e:             # offline, Supabase down, bad key...
                if failures == 0:
                    log.warning("upload failed, will retry: %s", describe_error(e))
                failures += 1


def start(cfg: dict, store: Store, stop_event: threading.Event, roster=None, live=None) -> SyncThread | None:
    sb = cfg.get("supabase") or {}
    url, key = (sb.get("url") or "").strip(), (sb.get("key") or "").strip()
    if not url or not key or "<" in url:
        log.info("upload off: no supabase url/key in config.yaml (matches stay on this PC)")
        return None
    t = SyncThread(Uploader(url, key, store), stop_event, roster)
    t.start()
    if live is not None:
        from .live import LiveThread
        LiveThread(url, key, live, stop_event).start()
    log.info("upload on: %s (with live updates)", url)
    return t
