"""Who plays which team. The popup always asks, per team: "Who's Spurs?".

Match Preview is the ONE source of truth for teams and players. The scoreboard
only says when a match starts and ends and what the score is: its codes (MUN,
TOT) are never used to work out who is playing.

* Select Teams: NEVER asks, never names anything (people are still choosing).
  If it settles (3 equal reads) on teams other than the last Match Preview's,
  that preview is out of date and is forgotten.
* Match Preview: ALWAYS asks, once each time the screen comes up; answers
  already given for those teams are the defaults.
* Kickoff NEVER asks. It takes the latest Match Preview's teams (preview order
  = home, away) and players. A popup still open is fine: its answer is applied
  when it arrives. The same preview keeps applying to later kickoffs (rematches)
  until another Select Teams / Match Preview pair is seen.
* No preview -> no teams, no players: the first goal banner names the teams and
  asks who has each (engine._check_banner).
* A restart keeps everything from the match it restarted.
Every match is two friends: there is no CPU / AI handling.
"""
from __future__ import annotations

from dataclasses import dataclass

from . import menus
from .match_state import Match

# Select Teams must show the same pair this many reads in a row (~1 s apart)
# before it is remembered: scrolling through clubs flips the names every second.
SELECT_STABLE_READS = 3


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
        self.answers: dict[str, str] = {}          # team -> player, for the current pair
        self.awaiting: tuple[str, str] | None = None   # pair with a popup still open
        self._candidate: tuple[str, str] | None = None
        self._streak = 0
        self._screen: tuple[str, tuple[str, str]] | None = None   # last menu read
        self._asked: tuple[str, str] | None = None
        self._played_since_ask = False
        self._since_ask: list[Match] = []
        self._matches: dict[str, Match] = {}

    # -- menus -----------------------------------------------------------
    def on_menu(self, mt: menus.MenuTeams) -> Pair | None:
        """Returns the pair to ask about now (Match Preview only), or None."""
        key = mt.pair
        self._streak = self._streak + 1 if self._candidate == key else 1
        self._candidate = key
        prev_screen, self._screen = self._screen, (mt.screen, key)
        if mt.screen == "select_teams":
            if self._streak >= SELECT_STABLE_READS and self.pair is not None and self.pair.key != key:
                self.pair = None                   # new teams being picked: old preview is out of date
            return None
        entered_preview = prev_screen != self._screen
        new_pair = key != self._asked or self._played_since_ask
        if not (new_pair or entered_preview):
            return None
        if key != self._asked:
            self.answers = {}                      # other teams: old answers don't apply
        if new_pair:
            self._since_ask = []
        self._asked, self._played_since_ask = key, False
        self.pair = Pair(*key)
        self.awaiting = key
        return self.pair

    def answer(self, pair_key: tuple[str, str], answers: dict[str, str]) -> list[Match]:
        """Popup answers {team: player}. Returns matches that changed (to re-save)."""
        if self.awaiting == pair_key:
            self.awaiting = None
        if self._asked != pair_key:
            return []                              # an outdated popup
        self.answers.update({t: p for t, p in answers.items() if p})
        changed = []
        for m in self._since_ask:
            for side in ("home", "away"):
                team = getattr(m, f"{side}_team_name")
                if team in self.answers:
                    setattr(m, f"{side}_player", self.answers[team])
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
            for f in ("home_player", "away_player", "home_team_name", "away_team_name"):
                setattr(m, f, getattr(prev, f))
            if prev in self._since_ask:
                self._since_ask.append(m)
            return [s for s in ("home", "away") if getattr(m, f"{s}_player") is None]

        p = self.pair                              # latest Match Preview, if still current
        if p is None:
            return ["home", "away"]                # goal banner will name the teams and ask
        teams = [p.home_team, p.away_team]
        need = []
        for side, team in zip(("home", "away"), teams):
            setattr(m, f"{side}_team_name", team)
            player = self.answers.get(team)
            setattr(m, f"{side}_player", player)
            if player is None:
                need.append(side)
        self._since_ask.append(m)
        self._played_since_ask = True
        if self.awaiting == p.key:
            return []                              # the open popup will fill them in
        return need

    def set_player(self, m: Match, side: str, player: str) -> None:
        """Banner popup answer."""
        setattr(m, f"{side}_player", player)
