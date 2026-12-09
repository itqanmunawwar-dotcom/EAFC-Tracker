"""Match lifecycle: turn a stream of scoreboard readings into match events.

Feed it one reading per poll (or None when no scoreboard is visible) and it
returns events: MatchStarted, MatchEnded, MatchDiscarded.

Rules (see the plan):
* A match starts once the same two teams are read on a few frames in a row.
* A score change only counts once it is read on consecutive frames (OCR noise).
* Full time: clock reached ~90' and the scoreboard then disappears briefly.
* Rage quits COUNT: a restart (clock jumps back to ~0') or a different match
  kicking off ends the current match early, with the score at that moment.
* A team code that changes while the clock simply runs on (one side the same,
  clock within a few minutes) is an OCR misread, not a new fixture.
* Before 90' the scoreboard also disappears at half-time, in the pause menu
  and during replays, so a hidden board only ends an early match after a long
  timeout (or when the game closes).
* "Oops" restarts (0-0 with almost nothing played) are discarded.
* If the same teams reappear >= 90' shortly after full time (extra time in a
  cup game), the match is reopened and later re-ended with the same id.
* The MATCH RESULTS screen (results.py) is the surest full time: it ends the
  match at once (or confirms one that already ended), and its score, read the
  same on 2 frames, is the final one.
* Penalty shootout: after a level match the shootout board (pens.py) is fed in
  instead of a reading. It keeps the match open (reopening it if full time was
  already called) and its last confirmed score is the shootout result; the
  match ends once the board has been gone for pens_gone_s.
"""
from __future__ import annotations

import logging
import uuid
from dataclasses import dataclass, field
from typing import TYPE_CHECKING


from .scoreboard import Reading

log = logging.getLogger("tracker")

if TYPE_CHECKING:
    from .pens import Pens
    from .results import Final


@dataclass
class Settings:
    start_confirm_frames: int = 3
    score_confirm_frames: int = 2
    restart_confirm_frames: int = 2
    full_time_minute: float = 89.5     # last OCR'd tick before the whistle may be 89:5x
    full_time_gone_s: float = 45.0     # board hidden this long after ~90' = full time (goal replays
                                       # and celebrations in added time can hide it ~30 s)
    early_gone_s: float = 600.0        # board hidden this long before 90' = quit to menu
    min_minute_to_count: float = 10.0  # 0-0 with fewer in-game minutes played = "oops", dropped
    restart_window_s: float = 180.0    # new kickoff this soon after an early end, same teams = restart
    amend_window_s: float = 300.0      # same teams back at >= 90' within this = extra time
    pens_window_s: float = 600.0       # shootout board this soon after a level full time = its pens
    pens_gone_s: float = 30.0          # shootout board hidden this long = shootout over
    pens_confirm_frames: int = 2
    final_window_s: float = 180.0      # MATCH RESULTS this soon after an end still corrects it
    final_confirm_frames: int = 2


@dataclass
class Match:
    home: str
    away: str
    started_at: float
    first_minute: float
    id: str = field(default_factory=lambda: uuid.uuid4().hex)
    home_goals: int = 0
    away_goals: int = 0
    max_minute: float = 0.0
    last_seen: float = 0.0
    ended_at: float | None = None
    ended_early: bool = False
    went_to_pens: bool = False
    home_pens: int | None = None       # shootout score, once read from the screen
    away_pens: int | None = None
    restart_of: str | None = None      # id of the match this one restarted (same players)
    final_seen: bool = False           # the MATCH RESULTS screen confirmed it
    joined_late: bool = False          # tracker only saw it from mid-match
    # Filled in by session.Session from the Match Preview screen or the popup:
    home_player: str | None = None
    away_player: str | None = None
    home_team_name: str | None = None  # full name, e.g. "FC Barcelona"
    away_team_name: str | None = None
    vs_ai: bool = False

    @property
    def minutes_played(self) -> float:
        return max(0.0, self.max_minute - self.first_minute)


@dataclass
class MatchStarted:
    match: Match
    same_teams_as_last: bool   # popup can default to "same players as last match"


@dataclass
class MatchEnded:
    match: Match
    amended: bool = False      # True when re-ending a reopened (extra-time) match


@dataclass
class MatchDiscarded:
    match: Match


class MatchTracker:
    def __init__(self, settings: Settings | None = None):
        self.s = settings or Settings()
        self.current: Match | None = None
        self.last: Match | None = None
        self._last_discarded = False
        self._pending: tuple | None = None
        self._pending_count = 0
        self._reopened = False             # current match was reopened for extra time
        self._final_clash: tuple[int, int] | None = None   # results screen read != live score

    # -- helpers ---------------------------------------------------------
    def _confirm(self, key: tuple, needed: int) -> bool:
        """True once `key` has been seen on `needed` consecutive frames."""
        if self._pending == key:
            self._pending_count += 1
        else:
            self._pending, self._pending_count = key, 1
        if self._pending_count >= needed:
            self._pending, self._pending_count = None, 0
            return True
        return False

    def _start(self, ts: float, r: Reading) -> list:
        m = Match(r.home, r.away, started_at=ts, first_minute=r.minute,
                  home_goals=r.home_goals, away_goals=r.away_goals,
                  max_minute=r.minute, last_seen=ts, joined_late=r.minute >= 5)
        prev = self.last
        same = prev is not None and (prev.home, prev.away) == (r.home, r.away)
        if (same and prev.ended_at is not None and prev.ended_early
                and ts - prev.ended_at <= self.s.restart_window_s):
            m.restart_of = prev.id
        self.current = m
        return [MatchStarted(m, same_teams_as_last=same)]

    def _end(self, ts: float) -> list:
        m = self.current
        assert m is not None
        self.current = None
        amended, self._reopened = self._reopened, False
        m.ended_at = ts
        m.ended_early = m.max_minute < self.s.full_time_minute and not m.final_seen
        m.went_to_pens = m.home_pens is not None or (m.max_minute >= 119.5 and m.home_goals == m.away_goals)
        self.last = m
        if (m.home_goals == 0 and m.away_goals == 0
                and m.minutes_played < self.s.min_minute_to_count):
            self._last_discarded = True
            return [MatchDiscarded(m)]
        self._last_discarded = False
        return [MatchEnded(m, amended=amended)]

    def _shootout_match(self, ts: float) -> Match | None:
        """The match a shootout board would belong to: a level match past 90'
        (in progress, or just ended), else None."""
        cur = self.current
        if cur is not None:
            ok = cur.max_minute >= self.s.full_time_minute and cur.home_goals == cur.away_goals
            return cur if ok else None
        prev = self.last
        if (prev is not None and not self._last_discarded and not prev.ended_early
                and prev.ended_at is not None and ts - prev.ended_at <= self.s.pens_window_s
                and prev.home_goals == prev.away_goals):
            return prev
        return None

    def wants_pens(self, ts: float) -> bool:
        """Should the engine look for the shootout board this tick?"""
        return self._shootout_match(ts) is not None

    def _feed_pens(self, ts: float, p: Pens) -> list:
        m = self._shootout_match(ts)
        if m is None or (p.home, p.away) != (m.home, m.away):
            self._pending, self._pending_count = None, 0
            return []
        score = (p.home_pens, p.away_pens)
        if (m.home_pens, m.away_pens) != score or m is not self.current:
            if not self._confirm(("pens",) + score, self.s.pens_confirm_frames):
                return []
        else:
            self._pending, self._pending_count = None, 0
        if m is not self.current:              # full time was already called: reopen it
            m.ended_at = None
            self.current = m
            self._reopened = True
        m.home_pens, m.away_pens = score
        m.last_seen = ts
        return []

    def _final_match(self, ts: float) -> Match | None:
        """The match a MATCH RESULTS screen would belong to."""
        if self.current is not None:
            return self.current
        prev = self.last
        if (prev is not None and not self._last_discarded and not prev.final_seen
                and prev.ended_at is not None and ts - prev.ended_at <= self.s.final_window_s):
            return prev
        return None

    def wants_final(self, ts: float) -> bool:
        """Should the engine look for the MATCH RESULTS screen this tick?"""
        return self._final_match(ts) is not None

    def _feed_final(self, ts: float, f: Final) -> list:
        m = self._final_match(ts)
        if m is None:
            self._pending, self._pending_count = None, 0
            return []
        live = (m.home_goals, m.away_goals)
        if f.score is not None and f.score != live:
            # The score comes from the scoreboard and goal banners only. The results
            # screen must agree with it; a different read (3-2 read as 9-2) is a
            # misread: ignore that frame and keep reading while the screen is up.
            if self._final_clash != f.score:
                log.warning("match results screen read %d-%d, live score is %d-%d: re-reading",
                            *f.score, *live)
            self._final_clash = f.score
            # The screen itself is proof the match finished (not a quit), even if
            # its score never agrees: then the live score is saved once it's gone.
            if self._confirm(("final-clash",), self.s.final_confirm_frames) and not m.final_seen:
                m.final_seen = True
                if m is not self.current and m.ended_early:
                    m.ended_early = False
                    return [MatchEnded(m, amended=True)]
            return []
        if not self._confirm(("final",), self.s.final_confirm_frames):
            return []
        if self._final_clash is not None:
            log.info("match results screen now agrees: %d-%d", *live)
        self._final_clash = None
        m.final_seen = True
        if m is self.current:
            return self._end(ts)
        if m.ended_early:                          # ended already (scoreboard lost): it did finish
            m.ended_early = False
            return [MatchEnded(m, amended=True)]
        return []

    def _feed_goal(self, ts: float, score: tuple[int, int]) -> list:
        """The goal banner's score: the second source (with the scoreboard) that a
        goal went in. A banner shows after one goal, so it must be the live score
        plus exactly one goal for one side; anything else is a misread."""
        cur = self.current
        if cur is None:
            return []
        now = (cur.home_goals, cur.away_goals)
        gain = [n - c for n, c in zip(score, now)]
        cur.last_seen = ts                       # a goal banner: the match is still on
        if sorted(gain) != [0, 1]:
            self._pending, self._pending_count = None, 0
            return []
        if self._confirm(("banner",) + score, self.s.score_confirm_frames):
            cur.home_goals, cur.away_goals = score
        return []

    # -- public API ------------------------------------------------------
    def feed(self, ts: float, r: Reading | None, pens: Pens | None = None,
             final: Final | None = None, goal: tuple[int, int] | None = None) -> list:
        """Process one poll. `ts` is seconds (monotonic or video time). `pens` (the
        shootout board), `final` (the MATCH RESULTS screen) and `goal` (the goal
        banner's score) are read only when there is no scoreboard reading."""
        if r is None and final is not None:
            return self._feed_final(ts, final)
        if r is None and goal is not None:
            return self._feed_goal(ts, goal)
        if r is None and pens is not None:
            return self._feed_pens(ts, pens)
        cur = self.current

        if r is None:
            self._pending, self._pending_count = None, 0
            if cur is not None:
                limit = (self.s.pens_gone_s if cur.home_pens is not None
                         else self.s.full_time_gone_s
                         if cur.max_minute >= self.s.full_time_minute or cur.final_seen
                         else self.s.early_gone_s)
                if ts - cur.last_seen >= limit:
                    return self._end(ts)
            return []

        if r.minute is None:
            # Clock misread this frame: only trust it for the score of the match in progress.
            if cur is not None and (r.home, r.away) == (cur.home, cur.away):
                cur.last_seen = ts
                self._update_score(cur, r)
            return []

        if cur is None:
            prev = self.last
            if (prev is not None and not self._last_discarded and not prev.ended_early
                    and prev.ended_at is not None
                    and ts - prev.ended_at <= self.s.amend_window_s
                    and (prev.home, prev.away) == (r.home, r.away)
                    and r.minute >= self.s.full_time_minute
                    and self._confirm(("reopen", r.home, r.away), self.s.start_confirm_frames)):
                # Extra time after a full-time break: carry on with the same match.
                prev.ended_at = None
                prev.last_seen = ts
                prev.max_minute = max(prev.max_minute, r.minute)
                self.current = prev
                self._reopened = True
                return []
            if self._pending and self._pending[0] == "reopen":
                return []
            if self._confirm(("start", r.home, r.away), self.s.start_confirm_frames):
                return self._start(ts, r)
            return []

        if (r.home, r.away) != (cur.home, cur.away):
            one_side = r.home == cur.home or r.away == cur.away
            clock_runs_on = r.minute >= 5 and cur.max_minute - 1 <= r.minute <= cur.max_minute + 5
            if one_side and clock_runs_on:
                # One code misread mid-match (CHI read as CYT at 89'): a new fixture
                # would kick off near 0', so this is still the same match.
                r = Reading(cur.home, cur.away, r.home_goals, r.away_goals, r.minute)
            else:
                # A different fixture kicked off: the current one was quit.
                if self._confirm(("teams", r.home, r.away), self.s.start_confirm_frames):
                    return self._finish_and_start(ts, r)
                return []

        # Same teams, clock jumped back to kickoff: restart (rage quit).
        if r.minute < 5 and cur.max_minute - r.minute >= 2:
            if self._confirm(("restart", r.home, r.away), self.s.restart_confirm_frames):
                return self._finish_and_start(ts, r)
            return []

        cur.last_seen = ts
        cur.max_minute = max(cur.max_minute, r.minute)
        self._update_score(cur, r)
        return []

    def _update_score(self, cur: Match, r: Reading) -> None:
        if r.score != (cur.home_goals, cur.away_goals):
            if self._confirm(("score",) + r.score, self.s.score_confirm_frames):
                cur.home_goals, cur.away_goals = r.score
        else:
            self._pending, self._pending_count = None, 0

    def _finish_and_start(self, ts: float, r: Reading) -> list:
        return self._end(ts) + self._start(ts, r)

    def close(self, ts: float) -> list:
        """Call when the game process exits: ends whatever is in progress."""
        self._pending, self._pending_count = None, 0
        if self.current is None:
            return []
        return self._end(ts)
