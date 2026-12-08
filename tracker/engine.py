"""The polling loop's brain: screen -> menus / scoreboard -> matches -> store.

No windows or threads here (see main.py), so it can be driven by tests with
screenshots. Each tick returns how long to wait before the next one (1 s).

  no match running   header OCR: Select Teams / Match Preview? -> read the teams,
                     ask "Who's <team>?"; otherwise read the scoreboard corner
  in a match         scoreboard corner; while the match has no team names (no
                     menu was seen) and the scoreboard is hidden, the goal banner
"""
from __future__ import annotations

import logging
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Protocol

from PIL import Image

from . import banner, live, menus, pens, results
from .layouts import CORNER, ScoreboardReader
from .match_state import Match, MatchDiscarded, MatchEnded, MatchStarted, MatchTracker, Settings
from .session import Session
from .store import Store

log = logging.getLogger("tracker")

DEBUG_EVERY_S = 15        # --debug: snapshot of an unrecognised screen at most this often
DEBUG_MAX_FILES = 300


class Screen(Protocol):
    size: tuple[int, int]
    def grab(self, box: tuple[int, int, int, int] | None = None) -> Image.Image: ...


@dataclass
class Slot:
    key: str           # team name (menu) or "home"/"away" (kickoff)
    label: str         # e.g. "Who's Spurs?"


@dataclass
class AskRequest:
    title: str
    slots: list[Slot]
    players: list[str]
    defaults: dict[str, str] = field(default_factory=dict)
    on_answer: Callable[[dict[str, str]], None] = lambda answers: None
    group: str | None = None   # a newer request in the same group replaces an open one


class UI(Protocol):
    def ask(self, req: AskRequest) -> None: ...
    def notify(self, text: str) -> None: ...


def summary(m: Match) -> str:
    def side(p, code, team):
        return f"{p or '?'} ({team or code})"
    s = (f"{side(m.home_player, m.home, m.home_team_name)} {m.home_goals}-{m.away_goals} "
         f"{side(m.away_player, m.away, m.away_team_name)}")
    if m.home_pens is not None:
        s += f"  · pens {m.home_pens}-{m.away_pens}"
    if m.ended_early:
        s += f"  · quit at {m.max_minute:.0f}'"
    return s


def player_names(cfg: dict) -> list[str]:
    return [p if isinstance(p, str) else p["name"] for p in cfg["players"]]


class Engine:
    def __init__(self, cfg: dict, store: Store, ui: UI, screen: Screen,
                 debug_dir: Path | None = None, roster=None, live=None):
        self.cfg, self.store, self.ui, self.screen = cfg, store, ui, screen
        self.roster = roster                     # players.Roster: config + online list
        self.live = live                         # live.Live: what the page's Live tab shows
        self._last_ended: Match | None = None
        self.reader = ScoreboardReader()
        self.tracker = MatchTracker(Settings(min_minute_to_count=cfg.get("min_minute_to_count", 10)))
        self.session = Session()
        self.debug_dir = debug_dir
        self._last_debug = 0.0
        self._last_menu: menus.MenuTeams | None = None
        self._saved: set[str] = set()
        self._banner_prev: banner.Banner | None = None   # needs 2 identical reads
        self._banner_done: set[str] = set()              # match ids already named by a banner
        self._pens_prev: pens.Pens | None = None         # for logging shootout changes only
        self._final_prev: results.Final | None = None    # for logging the results screen once

    # -- helpers ---------------------------------------------------------
    @property
    def players(self) -> list[str]:
        """Dropdown names, looked up at the moment a popup opens (the online list may grow)."""
        return self.roster.names() if self.roster is not None else player_names(self.cfg)

    def _corner(self) -> Image.Image:
        w, h = self.screen.size
        return self.screen.grab((0, 0, int(w * CORNER[0]), int(h * CORNER[1])))

    def _save(self, m: Match) -> None:
        self.store.save(m)
        self._saved.add(m.id)

    def _debug_snapshot(self, now: float, why: str) -> None:
        if self.debug_dir is None or now - self._last_debug < DEBUG_EVERY_S:
            return
        self._last_debug = now
        self.debug_dir.mkdir(parents=True, exist_ok=True)
        shots = sorted(self.debug_dir.glob("*.png"))
        for old in shots[:max(0, len(shots) - DEBUG_MAX_FILES + 1)]:
            old.unlink()
        path = self.debug_dir / f"{time.strftime('%Y%m%d-%H%M%S', time.localtime(now))}-{why}.png"
        self.screen.grab().save(path)
        log.info("debug snapshot: %s", path.name)

    # -- menus -----------------------------------------------------------
    def _check_menu(self, now: float) -> bool:
        """True while a team menu is showing."""
        mt = menus.read_menu(self.screen.grab, self.screen.size)
        if mt is None:
            return False
        if mt != self._last_menu:
            log.info("menu: %s  %s v %s", mt.screen, mt.home_team, mt.away_team)
            self._last_menu = mt
        pair = self.session.on_menu(mt)
        if pair is not None:
            teams = [pair.home_team, pair.away_team]
            defaults = {}
            for t in teams:
                d = self.session.answers.get(t) or self.store.last_player_for_team(t)
                if d and d not in defaults.values():
                    defaults[t] = d
            req = AskRequest(title="Who's playing?",
                             slots=[Slot(t, f"Who's {t}?") for t in teams],
                             players=self.players, defaults=defaults, group="teams")

            def answered(ans: dict[str, str], key=pair.key) -> None:
                for m in self.session.answer(key, ans):
                    if m.id in self._saved:              # match already over: update the row
                        self._save(m)
            req.on_answer = answered
            log.info("asking: %s", ", ".join(s.label for s in req.slots))
            self.ui.ask(req)
        return True

    # -- events ----------------------------------------------------------
    def _on_started(self, now: float, m: Match) -> None:
        """Kickoff never shows a popup: players come from Match Preview, or else the
        goal banner asks (see _check_banner)."""
        need = self.session.on_started(now, m)
        log.info("kickoff: %s v %s (%s v %s)  players=%s/%s%s", m.home, m.away,
                 m.home_team_name, m.away_team_name, m.home_player, m.away_player,
                 f"  missing={need} (goal banner will ask)" if need and not self.session.will_fill(m) else "")

    def _ask_sides(self, m: Match, need: list[str], defaults: dict[str, str]) -> None:
        """Popup for a match in progress: "Who's <team>?" per side in `need`."""
        def label(side: str) -> str:
            name = getattr(m, f"{side}_team_name") or getattr(m, side)
            return name if name != "?" else f"{side} team"
        req = AskRequest(
            title="Who's playing?",
            slots=[Slot(s, f"Who's {label(s)}?") for s in need],
            players=self.players,
            defaults={s: defaults[s] for s in need if defaults.get(s)},
            group="banner",
        )

        def answered(ans: dict[str, str], m=m) -> None:
            for side in need:
                if ans.get(side):
                    self.session.set_player(m, side, ans[side])
            if m.id in self._saved:
                self._save(m)
        req.on_answer = answered
        log.info("asking: %s", ", ".join(s.label for s in req.slots))
        self.ui.ask(req)

    # -- goal banner -----------------------------------------------------
    def _check_banner(self, m: Match) -> None:
        """Fallback when no Match Preview registered this match: on the first goal
        banner (2 equal reads), take the teams from the banner and ask who has each.
        Also asks if a preview's popup was left unanswered."""
        need = [s for s in ("home", "away") if getattr(m, f"{s}_player") is None]
        named = bool(m.home_team_name and m.away_team_name)
        if m.id in self._banner_done or (named and not need) or self.session.will_fill(m):
            return
        b = banner.read(self.screen.grab, self.screen.size)
        if b is None or b != self._banner_prev:
            self._banner_prev = b
            return
        self._banner_prev = None
        names = (b.home, b.away)                 # banner order = home, away (no code matching)
        self._banner_done.add(m.id)
        repeats_codes = (names[0].upper(), names[1].upper()) == (m.home.upper(), m.away.upper())
        if not named and not repeats_codes:          # banner only repeating TOT v BVB adds nothing
            m.home_team_name, m.away_team_name = names
        log.info("banner: %s v %s  (scoreboard %s v %s)", *names, m.home, m.away)
        if need:
            defaults = {s: self.store.last_player_for_team(getattr(m, f"{s}_team_name") or getattr(m, s))
                        for s in need}
            self._ask_sides(m, need, defaults)

    def _handle(self, now: float, events: list) -> None:
        for ev in events:
            if isinstance(ev, MatchStarted):
                self._on_started(now, ev.match)
            elif isinstance(ev, MatchEnded):
                self._save(ev.match)
                self._last_ended = ev.match
                log.info("ended: %s", summary(ev.match))
                self.ui.notify(summary(ev.match))
            elif isinstance(ev, MatchDiscarded):
                if self._last_ended is ev.match:
                    self._last_ended = None
                log.info("discarded (oops restart): %s v %s", ev.match.home, ev.match.away)

    # -- public ----------------------------------------------------------
    def tick(self, now: float) -> float:
        if self.tracker.current is None and self._check_menu(now):
            return 1.0
        corner = self._corner()
        r, layout = self.reader.read(corner, self.screen.size)
        p = None
        if r is None and self.tracker.wants_pens(now):      # level after 90': shootout board?
            p = pens.read_image(corner, self.screen.size[0])
            if p is not None and p != self._pens_prev:
                log.info("shootout: %s %d-%d %s", p.home, p.home_pens, p.away_pens, p.away)
            self._pens_prev = p or self._pens_prev
        f = None
        if r is None and p is None and self.tracker.wants_final(now):   # MATCH RESULTS screen?
            f = results.read(self.screen.grab, self.screen.size)
            if f is not None and f != self._final_prev:
                log.info("match results screen: %s", "%d-%d" % f.score if f.score else "score unreadable")
            self._final_prev = f
        self._handle(now, self.tracker.feed(now, r, p, f))
        if r is None and p is None and f is None and self.tracker.current is not None:
            self._check_banner(self.tracker.current)   # scoreboard hidden: goal banner?
        if r is None and p is None and f is None:
            self._debug_snapshot(now, "in-match-unread" if self.tracker.current else "unknown")
        self._publish(now)
        return 1.0

    def _publish(self, now: float) -> None:
        if self.live is not None:
            self.live.update(live.state_of(now, self.tracker.current, self._last_ended))

    def game_closed(self, now: float) -> None:
        self._handle(now, self.tracker.close(now))
        self._publish(now)
