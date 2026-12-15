"""Who plays which team. The popup always asks, per side: "Who's Spurs?" (with
"(home)" / "(away)" added when both sides picked the same club).

Match Preview is the ONE source of truth for teams and players. The scoreboard
only says when a match starts and ends and what the score is: its codes (MUN,
TOT) are never used to work out who is playing.

* Select Teams: NEVER asks, never names anything (people are still choosing).
  If it settles (3 equal reads) on teams other than the last Match Preview's,
  that preview is out of date and is forgotten.
* Match Preview: ALWAYS asks, once each time the screen comes up; answers
  already given for those teams are the defaults.
* The first kickoff after a preview never asks. It takes the preview's teams
  (preview order = home, away) and players. A popup still open is fine: its
  answer is applied when it arrives (to matches not over yet).
* Popup Skipped or left 45 s: those players stay empty and the match isn't
  counted. Answers never change a match that has already ended.
* Rematch (no new preview) and Restart keep the same teams and players, and the
  engine shows a confirm popup pre-filled with them (start_kind tells which).
* No preview at all -> no teams, no players: the first goal banner names the
  teams and asks who has each (engine._check_banner).
Every match is two friends: there is no CPU / AI handling.
"""
from __future__ import annotations

from dataclasses import dataclass

from . import menus
from .match_state import Match

# Select Teams must show the same pair this many reads in a row (~1 s apart)
# before it is remembered: scrolling through clubs flips the names every second.
SELECT_STABLE_READS = 3
# Match Preview must show the same teams this many reads in a row before the
# popup opens (or re-opens): a misread name for one frame must not reopen it.
PREVIEW_STABLE_READS = 3


@dataclass
class Pair:
    home_team: str
    away_team: str

    @property
    def key(self) -> tuple[str, str]:
        return (self.home_team, self.away_team)


class Session:
    def __init__(self):
        self.pair: Pair | None = None
        self.answers: dict[str, str] = {}          # "home"/"away" -> player, for the current pair
        self.awaiting: tuple[str, str] | None = None   # pair with a popup still open
        self._candidate: tuple[str, str] | None = None
        self._streak = 0
        self._in_preview = False                   # a Match Preview is up (settled reads)
        self._asked: tuple[str, str] | None = None
        self._played_since_ask = False
        self._since_ask: list[Match] = []
        self._matches: dict[str, Match] = {}
        self.start_kind = "none"                   # last kickoff: first / rematch / restart / none

    def reset_menus(self) -> None:
        """The game closed: forget the Match Preview that was up. Without this, a preview
        of the same two teams after a restart looks like "the same preview still up"
        and the popup never opens."""
        self.pair = None
        self.awaiting = None
        self._candidate = None
        self._streak = 0
        self._in_preview = False
        self._asked = None
        self._played_since_ask = False
        self.answers = {}

    # -- menus -----------------------------------------------------------
    def on_menu(self, mt: menus.MenuTeams) -> Pair | None:
        """Returns the pair to ask about now (Match Preview only), or None."""
        key = mt.pair
        # Streak is per (screen, teams): one misread frame (a flicker in a name or
        # header) never counts as a new screen or a new pair.
        cand = (mt.screen, key)
        self._streak = self._streak + 1 if self._candidate == cand else 1
        self._candidate = cand
        if mt.screen == "select_teams":
            if self._streak >= SELECT_STABLE_READS:
                self._in_preview = False           # the preview has really closed
                if self.pair is not None and self.pair.key != key:
                    self.pair = None               # new teams being picked: old preview is out of date
            return None
        if self._streak < PREVIEW_STABLE_READS:
            return None                            # not settled yet: don't ask on a flicker
        entered_preview = not self._in_preview
        self._in_preview = True
        new_pair = key != self._asked or self._played_since_ask
        if not (new_pair or entered_preview):
            return None                            # same preview still up: keep the open popup
        if key != self._asked:
            self.answers = {}                      # other teams: old answers don't apply
        if new_pair:
            self._since_ask = []
        self._asked, self._played_since_ask = key, False
        self.pair = Pair(*key)
        self.awaiting = key
        return self.pair

    def answer(self, pair_key: tuple[str, str], answers: dict[str, str]) -> list[Match]:
        """Popup answers {"home"/"away": player}. Returns matches that changed (to re-save)."""
        if self.awaiting == pair_key:
            self.awaiting = None
        if self._asked != pair_key:
            return []                              # an outdated popup
        self.answers.update({t: p for t, p in answers.items() if p})
        changed = []
        for m in self._since_ask:
            if m.ended_at is not None:
                continue                           # over already: answers are for the next kickoff
            for side in ("home", "away"):
                if side in self.answers:
                    setattr(m, f"{side}_player", self.answers[side])
                    changed.append(m)
        return list({m.id: m for m in changed}.values())

    # -- kickoff ---------------------------------------------------------
    def will_fill(self, m: Match) -> bool:
        """True if a Match Preview popup is still open and its answer will name m's players."""
        return self.awaiting is not None and m in self._since_ask

    def on_started(self, ts: float, m: Match) -> list[str]:
        """Fill in teams/players from Match Preview. Returns the sides still without a
        player (nobody is asked at kickoff; the goal banner asks later as a fallback)."""
        self._matches[m.id] = m
        prev = self._matches.get(m.restart_of) if m.restart_of else None
        if prev is not None:
            self.start_kind = "restart"
            for f in ("home_player", "away_player", "home_team_name", "away_team_name"):
                setattr(m, f, getattr(prev, f))
            if prev in self._since_ask:
                self._since_ask.append(m)
            return [s for s in ("home", "away") if getattr(m, f"{s}_player") is None]

        p = self.pair                              # latest Match Preview, if still current
        if p is None:
            self.start_kind = "none"
            return ["home", "away"]                # goal banner will name the teams and ask
        self.start_kind = "rematch" if self._played_since_ask else "first"
        teams = [p.home_team, p.away_team]
        need = []
        for side, team in zip(("home", "away"), teams):
            setattr(m, f"{side}_team_name", team)
            player = self.answers.get(side)
            setattr(m, f"{side}_player", player)
            if player is None:
                need.append(side)
        self._since_ask.append(m)
        self._played_since_ask = True
        if self.awaiting == p.key:
            return []                              # the open popup will fill them in
        return need

    @property
    def preview_seen(self) -> bool:
        """A Match Preview names the current teams (so the goal banner never asks)."""
        return self.pair is not None

    def set_player(self, m: Match, side: str, player: str) -> None:
        """Banner popup answer."""
        setattr(m, f"{side}_player", player)

    def confirm(self, m: Match, answers: dict[str, str]) -> None:
        """Restart / rematch confirm popup: the players as picked (missing = none).
        They also become the defaults for the next rematch."""
        if m.ended_at is not None:
            return
        for side in ("home", "away"):
            setattr(m, f"{side}_player", answers.get(side) or None)
        if m in self._since_ask:
            self.answers = {s: p for s, p in answers.items() if p}
