"""Match lifecycle: turn a stream of screen readings into match events.

Feed it one reading per poll (or None when no scoreboard is visible) and it
returns events: MatchStarted, MatchEnded, MatchDiscarded.

Two sources, each for what it reads reliably:
* The GOAL BANNER is the score. The 0-0 banner at kickoff starts the match;
  every goal banner sets the score (one read; a jump such as 0-0 ->
  2-0 means a banner was missed, and is accepted; the score never goes down).
* The SCOREBOARD is the clock (and whether play is on). Its score is ignored,
  except to seed a match the tracker only saw from mid-match. A minute is only
  trusted if it follows on from the previous frames (counts up at a plausible
  rate), or if a few new frames count up together; goals are stamped with the
  last trusted minute.

Rules:
* Start: the 0-0 banner (one read). Fallback when it was missed: a scoreboard
  clock that counts up over a few frames.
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
  match at once (or confirms one that already ended). Its score, read the same
  on 2 frames, may add at most one goal per side that the banners missed; it
  never lowers the score.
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

NO_TEAM = "?"
CLOCK_RATE = 0.3       # fastest in-game minutes per real second (short halves ~0.19)
CLOCK_SLACK = 0.6      # minutes of OCR / timing slack on a trusted step

log = logging.getLogger("tracker")

if TYPE_CHECKING:
    from .pens import Pens
    from .results import Final


@dataclass
class Settings:
    start_confirm_frames: int = 3
    score_confirm_frames: int = 2
    restart_confirm_frames: int = 3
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
    final_extra_goals: int = 1         # results screen may add this many goals per side
    clock_run_frames: int = 3          # new clock reads that must count up together to be trusted
    banner_confirm_reads: int = 1      # the banner is the score: one read updates it
    banner_window_s: float = 20.0      # (if set above 1) identical reads within this confirm it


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
    # Score changes in order, for the Live tab's timeline: {"m": minute, "h": home
    # goals, "a": away goals} after each goal; "pre": True = already on the board
    # when tracking started (joined mid-match).
    goals: list = field(default_factory=list)
    score_from_banner: bool = False    # a banner has set the score (else: seeded from the board)
    clock_ts: float | None = None      # last trusted clock read: when, and what minute
    clock_min: float | None = None
    clock_run: list = field(default_factory=list)   # untrusted reads that may become trusted

    @property
    def minutes_played(self) -> float:
        return max(0.0, self.max_minute - self.first_minute)

    def set_score(self, home: int, away: int) -> None:
        """Change the score and keep the goal timeline in step. A correction that
        lowers a side (misread confirmed earlier) drops the goals it undoes."""
        while self.goals and (self.goals[-1]["h"] > home or self.goals[-1]["a"] > away):
            self.goals.pop()
        last = (self.goals[-1]["h"], self.goals[-1]["a"]) if self.goals else (0, 0)
        if (home, away) != last and (home, away) != (0, 0):
            self.goals.append({"m": int(self.max_minute) + 1, "h": home, "a": away})
        self.home_goals, self.away_goals = home, away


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
        self._misread: set = set()                         # misread codes already logged
        self._banner_votes: dict = {}      # banner score -> times it was read (recent)
        self._start_run: list = []         # clock reads that may start a match (banner missed)
        self._restart_hint: float | None = None   # when a 0-0 banner was read mid-match
        self._restart_run: list = []       # clock reads back at kickoff (restart?)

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

    @staticmethod
    def _follows(prev: tuple[float, float], ts: float, minute: float) -> bool:
        """Does a clock read at (ts, minute) follow on from (ts0, minute0)?"""
        t0, m0 = prev
        return m0 - 0.2 <= minute <= m0 + CLOCK_RATE * max(0.0, ts - t0) + CLOCK_SLACK

    def _trust_clock(self, m: Match, ts: float, minute: float) -> bool:
        """Is this clock read right? Yes if it follows the last trusted one; else it
        joins a run of new reads, and a run that counts up together becomes the
        new reference (the first reads of a match, or after a long unread spell)."""
        if m.clock_min is not None and self._follows((m.clock_ts, m.clock_min), ts, minute):
            m.clock_ts, m.clock_min, m.clock_run = ts, minute, []
            return True
        run = m.clock_run
        if run and not self._follows(run[-1], ts, minute):
            run.clear()
        run.append((ts, minute))
        if len(run) >= (2 if m.clock_min is None else self.s.clock_run_frames):
            m.clock_ts, m.clock_min, m.clock_run = ts, minute, []
            return True
        return False

    def _new_match(self, ts: float, home: str, away: str, minute: float) -> Match:
        m = Match(home, away, started_at=ts, first_minute=minute, max_minute=minute,
                  last_seen=ts, joined_late=minute >= 5)
        prev = self.last
        same = prev is not None and (prev.home, prev.away) == (home, away) and home != NO_TEAM
        if (same and prev.ended_at is not None and prev.ended_early
                and ts - prev.ended_at <= self.s.restart_window_s):
            m.restart_of = prev.id
        self.current = m
        return m

    def _start_from_banner(self, ts: float) -> list:
        """The 0-0 banner at kickoff: the match starts (teams come from Match Preview)."""
        m = self._new_match(ts, NO_TEAM, NO_TEAM, 0.0)
        m.score_from_banner = True
        log.info("kickoff banner 0-0: match started")
        return [MatchStarted(m, same_teams_as_last=False)]

    def _start(self, ts: float, r: Reading) -> list:
        """Fallback start from the scoreboard clock (kickoff banner missed). Its score
        seeds the match once (joined mid-match); banners take over from there."""
        prev = self.last
        same = prev is not None and (prev.home, prev.away) == (r.home, r.away) and r.home != NO_TEAM
        m = self._new_match(ts, r.home, r.away, r.minute)
        m.clock_ts, m.clock_min = ts, r.minute
        if r.home_goals > 0 or r.away_goals > 0:     # already scored before we saw it
            m.home_goals, m.away_goals = r.home_goals, r.away_goals
            m.goals.append({"m": int(r.minute) + 1, "h": r.home_goals, "a": r.away_goals, "pre": True})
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
        adds = f.score is not None and f.score != live and all(
            lv <= sc <= lv + self.s.final_extra_goals for lv, sc in zip(live, f.score))
        if f.score is not None and f.score != live and not adds:
            # The banners are the score. The results screen may only add a goal a
            # banner missed; a lower or much higher read (3-2 read as 9-2) is a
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
        if not self._confirm(("final", f.score if adds else None), self.s.final_confirm_frames):
            return []
        if self._final_clash is not None:
            log.info("match results screen now agrees: %d-%d", *(f.score if adds else live))
        self._final_clash = None
        m.final_seen = True
        if adds:
            log.info("match results screen %d-%d adds a goal the banners missed (was %d-%d)",
                     *f.score, *live)
            m.set_score(*f.score)
            if m is not self.current:
                m.ended_early = False
                return [MatchEnded(m, amended=True)]
        if m is self.current:
            return self._end(ts)
        if m.ended_early:                          # ended already (scoreboard lost): it did finish
            m.ended_early = False
            return [MatchEnded(m, amended=True)]
        return []

    def _banner_vote(self, ts: float, score: tuple[int, int]) -> bool:
        """The banner is the score: banner_confirm_reads reads (default 1) within
        banner_window_s update it."""
        w = self.s.banner_window_s
        self._banner_votes = {k: [t for t in v if ts - t <= w] for k, v in self._banner_votes.items()}
        votes = self._banner_votes.setdefault(score, [])
        votes.append(ts)
        if len(votes) >= self.s.banner_confirm_reads:
            self._banner_votes = {}
            return True
        return False

    def _feed_goal(self, ts: float, score: tuple[int, int]) -> list:
        """The banner: the score. 0-0 with no match on = kickoff. During a match one
        read sets the score; it never goes down (unless the score
        so far was only seeded from the scoreboard)."""
        cur = self.current
        if cur is None:
            if score == (0, 0) and self._banner_vote(ts, score):
                return self._start_from_banner(ts)
            return []
        if score == (0, 0) and (cur.home_goals, cur.away_goals) != (0, 0)                 and cur.max_minute < self.s.full_time_minute and not cur.final_seen:
            # 0-0 with goals on the board: a restart (Pause > Restart Match), or a
            # misread. The first clock read near 0' confirms it (see feed).
            if self._restart_hint is None:
                log.info("banner 0-0 with %d-%d on: restart?", cur.home_goals, cur.away_goals)
            self._restart_hint = ts
            return []
        if score == (0, 0) and (cur.max_minute >= self.s.full_time_minute or cur.final_seen):
            # The next kickoff (rematch) while the last match was still waiting out
            # its full-time timeout: end it and start the new one.
            if self._banner_vote(ts, score):
                return self._end(ts) + self._start_from_banner(ts)
            return []
        now = (cur.home_goals, cur.away_goals)
        cur.last_seen = ts                       # a banner: the match is still on
        lower = any(n < c for n, c in zip(score, now))
        if score == now or (lower and cur.score_from_banner):
            return []
        if self._banner_vote(ts, score):
            if sum(score) - sum(now) > 1:
                log.info("banner %d-%d after %d-%d: a goal banner was missed", *score, *now)
            cur.score_from_banner = True
            cur.set_score(*score)
        return []

    # -- public API ------------------------------------------------------
    def feed(self, ts: float, r: Reading | None, pens: Pens | None = None,
             final: Final | None = None, goal: tuple[int, int] | None = None) -> list:
        """Process one poll. `ts` is seconds (monotonic or video time). `pens` (the
        shootout board) and `final` (the MATCH RESULTS screen) are read only when
        there is no scoreboard reading; `goal` (the banner's score) every frame."""
        if r is None and final is not None:
            return self._feed_final(ts, final)
        if goal is not None:
            # The banner is read every frame (it can show with the scoreboard up).
            events = self._feed_goal(ts, goal)
            if events or r is None:
                return events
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
            # Clock unreadable this frame: the scoreboard is still showing.
            if cur is not None:
                cur.last_seen = ts
            return []

        if cur is None:
            prev = self.last
            if (prev is not None and not self._last_discarded and not prev.ended_early
                    and prev.ended_at is not None
                    and ts - prev.ended_at <= self.s.amend_window_s
                    and r.minute >= self.s.full_time_minute
                    and self._confirm(("reopen",), self.s.start_confirm_frames)):
                # Extra time after a full-time break: carry on with the same match.
                prev.ended_at = None
                prev.last_seen = ts
                prev.max_minute = max(prev.max_minute, r.minute)
                prev.clock_ts, prev.clock_min, prev.clock_run = ts, r.minute, []
                self.current = prev
                self._reopened = True
                return []
            if self._pending and self._pending[0] == "reopen":
                return []
            # Kickoff banner missed: a clock counting up over a few frames starts it.
            run = self._start_run
            if run and not self._follows(run[-1], ts, r.minute):
                run.clear()
            run.append((ts, r.minute))
            if len(run) >= self.s.start_confirm_frames:
                self._start_run = []
                return self._start(ts, r)
            return []
        self._start_run = []

        if cur.home == NO_TEAM and r.home != NO_TEAM and r.away != NO_TEAM:
            cur.home, cur.away = r.home, r.away   # started from the banner: take the codes once
        if (r.home, r.away) != (cur.home, cur.away) and (r.home, r.away) not in self._misread \
                and NO_TEAM not in (r.home, r.away):
            # Codes don't decide anything: misreads (ARG read as ARA, ARQ) are common.
            self._misread.add((r.home, r.away))
            log.info("scoreboard codes read as %s v %s at %.0f': same match as %s v %s (misread)",
                     r.home, r.away, r.minute, cur.home, cur.away)

        # Clock back at kickoff over a few frames that count up together: a restart
        # (Pause > Restart Match) or another fixture kicking off. Either way this one
        # was quit.
        if r.minute < 5 and cur.max_minute - r.minute >= 2:
            run = self._restart_run
            if run and not self._follows(run[-1], ts, r.minute):
                run.clear()
            run.append((ts, r.minute))
            hinted = self._restart_hint is not None and ts - self._restart_hint <= 60
            if len(run) >= (1 if hinted else self.s.restart_confirm_frames):
                self._restart_run, self._restart_hint = [], None
                if NO_TEAM in (r.home, r.away):
                    r = Reading(cur.home, cur.away, r.home_goals, r.away_goals, r.minute)
                return self._finish_and_start(ts, r)
            return []
        self._restart_run = []

        cur.last_seen = ts
        if self._trust_clock(cur, ts, r.minute):
            cur.max_minute = max(cur.max_minute, r.minute)
        return []

    def _finish_and_start(self, ts: float, r: Reading) -> list:
        return self._end(ts) + self._start(ts, r)

    def close(self, ts: float) -> list:
        """Call when the game process exits: ends whatever is in progress."""
        self._pending, self._pending_count = None, 0
        if self.current is None:
            return []
        return self._end(ts)
