"""Local SQLite store for finished matches.

Every match is saved here first, so nothing is lost if the internet is down.
`tracker/sync.py` uploads rows whose `synced` flag is 0. Saving the same match
id again (extra time, a late popup answer, undo) updates the row, bumps `rev`
and clears `synced`, so the change is uploaded too.
"""
from __future__ import annotations

import json
import sqlite3
import threading
from datetime import datetime, timedelta
from pathlib import Path

from .match_state import Match

DB_PATH = Path(__file__).resolve().parent.parent / "data" / "matches.db"
SESSION_DAY_STARTS_AT_HOUR = 6   # a session running past midnight counts as the same day

_SCHEMA = """
CREATE TABLE IF NOT EXISTS matches (
    id             TEXT PRIMARY KEY,
    played_at      TEXT NOT NULL,      -- ISO local time of kickoff
    session_date   TEXT NOT NULL,      -- YYYY-MM-DD, day starts at 06:00
    home_player    TEXT,
    away_player    TEXT,
    home_code      TEXT,               -- scoreboard code, e.g. MUN ("?" if none)
    away_code      TEXT,
    home_team      TEXT,               -- full name from the Match Preview, if seen
    away_team      TEXT,
    home_goals     INTEGER NOT NULL,
    away_goals     INTEGER NOT NULL,
    ended_early    INTEGER NOT NULL,   -- rage quit / restart before 90'
    ended_minute   REAL,
    went_to_pens   INTEGER NOT NULL,
    home_pens      INTEGER,            -- shootout score (null = no shootout / not read)
    away_pens      INTEGER,
    vs_ai          INTEGER NOT NULL,
    restart_of     TEXT,
    goals          TEXT,               -- JSON goal timeline [{"m": minute, "h": .., "a": ..}]
    source         TEXT NOT NULL DEFAULT 'auto',
    synced         INTEGER NOT NULL DEFAULT 0,
    deleted        INTEGER NOT NULL DEFAULT 0,
    rev            INTEGER NOT NULL DEFAULT 0  -- bumped on every change
);
"""


def session_date(ts: float) -> str:
    return (datetime.fromtimestamp(ts) - timedelta(hours=SESSION_DAY_STARTS_AT_HOUR)).date().isoformat()


class Store:
    def __init__(self, path: Path = DB_PATH):
        path.parent.mkdir(parents=True, exist_ok=True)
        self._db = sqlite3.connect(path, check_same_thread=False)
        self._db.row_factory = sqlite3.Row
        self._lock = threading.Lock()
        self.changed = threading.Event()        # set on every write: wakes the uploader
        with self._lock:
            self._db.executescript(_SCHEMA)
            cols = {r[1] for r in self._db.execute("PRAGMA table_info(matches)")}
            for col, decl in (("rev", "INTEGER NOT NULL DEFAULT 0"),   # from before sync existed
                              ("home_pens", "INTEGER"), ("away_pens", "INTEGER"),   # before shootouts
                              ("goals", "TEXT")):                                   # before goal minutes
                if col not in cols:
                    self._db.execute(f"ALTER TABLE matches ADD COLUMN {col} {decl}")
            self._db.commit()

    def save(self, m: Match) -> None:
        row = {
            "id": m.id,
            "played_at": datetime.fromtimestamp(m.started_at).isoformat(timespec="seconds"),
            "session_date": session_date(m.started_at),
            "home_player": m.home_player, "away_player": m.away_player,
            "home_code": m.home, "away_code": m.away,
            "home_team": m.home_team_name, "away_team": m.away_team_name,
            "home_goals": m.home_goals, "away_goals": m.away_goals,
            "ended_early": int(m.ended_early), "ended_minute": round(m.max_minute, 1),
            "went_to_pens": int(m.went_to_pens), "vs_ai": int(m.vs_ai),
            "home_pens": m.home_pens, "away_pens": m.away_pens,
            "restart_of": m.restart_of,
            "goals": json.dumps(m.goals) if m.goals else None,
        }
        cols = ", ".join(row)
        marks = ", ".join(f":{k}" for k in row)
        updates = ", ".join(f"{k}=excluded.{k}" for k in row if k != "id")
        with self._lock:
            self._db.execute(f"INSERT INTO matches ({cols}) VALUES ({marks}) "
                             f"ON CONFLICT(id) DO UPDATE SET {updates}, synced=0, rev=rev+1", row)
            self._db.commit()
        self.changed.set()

    def last_match(self) -> sqlite3.Row | None:
        with self._lock:
            return self._db.execute("SELECT * FROM matches WHERE deleted=0 "
                                    "ORDER BY played_at DESC LIMIT 1").fetchone()

    def last_player_for_team(self, team: str) -> str | None:
        """Who had this team most recently (popup default)."""
        with self._lock:
            row = self._db.execute(
                "SELECT CASE WHEN home_team=? COLLATE NOCASE THEN home_player ELSE away_player END AS p "
                "FROM matches WHERE deleted=0 AND (home_team=? COLLATE NOCASE OR away_team=? COLLATE NOCASE) "
                "ORDER BY played_at DESC LIMIT 1", (team, team, team)).fetchone()
        return row["p"] if row and row["p"] else None

    def matches_on(self, day: str) -> list[sqlite3.Row]:
        with self._lock:
            return self._db.execute("SELECT * FROM matches WHERE deleted=0 AND session_date=? "
                                    "ORDER BY played_at", (day,)).fetchall()

    def delete_last(self) -> sqlite3.Row | None:
        """Undo: soft-delete the most recent match (kept in the file, hidden everywhere)."""
        last = self.last_match()
        if last is not None:
            with self._lock:
                self._db.execute("UPDATE matches SET deleted=1, synced=0, rev=rev+1 WHERE id=?",
                                 (last["id"],))
                self._db.commit()
            self.changed.set()
        return last

    # -- upload bookkeeping (tracker/sync.py) -----------------------------
    def apply_renames(self, renames: list[tuple[str, str]]) -> int:
        """Replay player renames made online (oldest first). Changed rows are
        re-uploaded, so a match saved under the old name can't bring it back."""
        n = 0
        with self._lock, self._db:
            for old, new in renames:
                for col in ("home_player", "away_player"):
                    n += self._db.execute(
                        f"UPDATE matches SET {col}=?, synced=0, rev=rev+1 "
                        f"WHERE {col}=? COLLATE NOCASE AND {col}<>?", (new, old, new)).rowcount
        if n:
            self.changed.set()
        return n

    def unsynced(self, limit: int = 200) -> list[sqlite3.Row]:
        with self._lock:
            return self._db.execute("SELECT * FROM matches WHERE synced=0 "
                                    "ORDER BY played_at LIMIT ?", (limit,)).fetchall()

    def mark_synced(self, done: list[tuple[str, int]]) -> None:
        """Mark (id, rev) pairs uploaded. A row edited meanwhile has a newer rev
        and stays unsynced, so the newer version goes up next time."""
        with self._lock:
            self._db.executemany("UPDATE matches SET synced=1 WHERE id=? AND rev=?", done)
            self._db.commit()


def describe(row) -> str:
    """One-line summary, e.g. 'Itqan (MUN) 0-4 (CHE) Budi  [ended 63']'."""
    def side(player, code, team):
        return f"{player or '?'} ({team or code})"
    s = (f"{side(row['home_player'], row['home_code'], row['home_team'])} "
         f"{row['home_goals']}-{row['away_goals']} "
         f"{side(row['away_player'], row['away_code'], row['away_team'])}")
    if row["ended_early"]:
        s += f"  [quit at {row['ended_minute']:.0f}']"
    if row["went_to_pens"]:
        s += "  [pens]"
    return s
