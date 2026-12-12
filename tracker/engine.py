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


# scoreboard gone this long during a match: also look for team menus (a quit)
MENU_WHILE_GONE_S = 8

@dataclass
class AskRequest:
    title: str
    slots: list[Slot]
    players: list[str]
    defaults: dict[str, str] = field(default_factory=dict)
    on_answer: Callable[[dict[str, str]], None] = lambda answers: None
    group: str | None = None   # a newer request in the same group replaces an open one
    timeout_saves: bool = False  # left alone 45 s: save what's picked (True) or count as Skip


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
                 debug_dir: Path | None = None, roster=None, live=None, streamer=None):
        self.cfg, self.store, self.ui, self.screen = cfg, store, ui, screen
        self.roster = roster                     # players.Roster: config + online list
        self.live = live                         # live.Live: what the page's Live tab shows
        self.streamer = streamer                 # stream.ScreenStreamer: auto screen share
        self._last_ended: Match | None = None
        self.reader = ScoreboardReader()
        self.tracker = MatchTracker(Settings(min_minute_to_count=cfg.get("min_minute_to_count", 10)))
        self.session = Session()
        self.debug_dir = debug_dir
        self._last_debug = 0.0
        self._last_menu: menus.MenuTeams | None = None
        self._saved: set[str] = set()
        self._menu_hits = 0                              # team menu seen while a match was on
        self._banner_prev: banner.Banner | None = None   # needs 2 identical reads
        self._banner_seen: banner.Banner | None = None   # for logging banner goals once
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

    def _record(self, m: Match) -> bool:
        """Save an ended match if both players were picked (popup not skipped or
        left to time out). Quits and restarts count, with the score at that moment."""
        if not (m.home_player and m.away_player):
            log.info("not counted (no players picked): %s", summary(m))
            return False
        self._save(m)
        return True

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
        """True while a team menu is showing. Also checked while a match is on but
        its scoreboard has been gone a while: Select Teams / Match Preview showing
        then means the match was quit (Pause > Quit Match), so it ends right away."""
        mt = menus.read_menu(self.screen.grab, self.screen.size)
        if mt is None:
            self._menu_hits = 0
            return False
        if self.tracker.current is not None:
            self._menu_hits += 1
            if self._menu_hits < 2:
                return True
            log.info("team menu during a match: it was quit (counts as a quit)")
            self._handle(now, self.tracker.close(now))
        self._menu_hits = 0
        if mt != self._last_menu:
            log.info("menu: %s  %s v %s", mt.screen, mt.home_team, mt.away_team)
            self._last_menu = mt
        if self.streamer is not None and mt.screen in ("select_teams", "match_preview"):
            self.streamer.start()
        pair = self.session.on_menu(mt)
        if pair is not None:
            sides = {"home": pair.home_team, "away": pair.away_team}
            same = pair.home_team.lower() == pair.away_team.lower()      # mirror match
            defaults = {}
            for side, t in sides.items():
                d = self.session.answers.get(side) or (None if same else self.store.last_player_for_team(t))
                if d and d not in defaults.values():
                    defaults[side] = d
            req = AskRequest(title="Who's playing?",
                             slots=[Slot(side, f"Who's {t}{f' ({side})' if same else ''}?")
                                    for side, t in sides.items()],
                             players=self.players, defaults=defaults, group="teams")

            def answered(ans: dict[str, str], key=pair.key) -> None:
                self.session.answer(key, ans)            # only matches not over yet
                if not (ans.get("home") and ans.get("away")):
                    log.info("preview popup skipped / timed out: the match won't count")
            req.on_answer = answered
            log.info("asking: %s", ", ".join(s.label for s in req.slots))
            self.ui.ask(req)
        return True

    # -- events ----------------------------------------------------------
    def _on_started(self, now: float, m: Match) -> None:
        """The first kickoff after Match Preview never asks. A rematch or restart
        (same teams, no new preview) shows a confirm popup pre-filled with the
        players; left alone it keeps them. No preview at all: the goal banner asks."""
        need = self.session.on_started(now, m)
        kind = self.session.start_kind
        log.info("kickoff (%s): %s v %s (%s v %s)  players=%s/%s", kind, m.home, m.away,
                 m.home_team_name, m.away_team_name, m.home_player, m.away_player)
        if kind in ("rematch", "restart") and self.session.awaiting is None:
            self._ask_confirm(m, kind)

    def _ask_confirm(self, m: Match, kind: str) -> None:
        same = (m.home_team_name or m.home).lower() == (m.away_team_name or m.away).lower()
        def label(side: str) -> str:
            t = getattr(m, f"{side}_team_name") or getattr(m, side)
            return f"Who's {t}{f' ({side})' if same else ''}?"
        req = AskRequest(title="Same players?" if kind == "rematch" else "Restarted: same players?",
                         slots=[Slot(s, label(s)) for s in ("home", "away")], players=self.players,
                         defaults={s: getattr(m, f"{s}_player") for s in ("home", "away")
                                   if getattr(m, f"{s}_player")},
                         group="teams", timeout_saves=True)
        req.on_answer = lambda ans, m=m: self.session.confirm(m, ans)
        log.info("asking (%s): %s", kind, ", ".join(s.label for s in req.slots))
        self.ui.ask(req)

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
            if m.ended_at is not None:
                return                               # over already: it doesn't count
            for side in need:
                if ans.get(side):
                    self.session.set_player(m, side, ans[side])
        req.on_answer = answered
        log.info("asking: %s", ", ".join(s.label for s in req.slots))
        self.ui.ask(req)

    # -- goal banner -----------------------------------------------------
    def _wants_banner_names(self, m: Match) -> bool:
        """Only when no Match Preview was seen for this match. A preview whose popup
        was skipped means "don't count it": the banner doesn't ask again."""
        if self.session.preview_seen or m.id in self._banner_done:
            return False
        need = any(getattr(m, f"{s}_player") is None for s in ("home", "away"))
        named = bool(m.home_team_name and m.away_team_name)
        return not (named and not need)

    def _read_banner(self, m: Match) -> banner.Banner | None:
        """The goal banner, if showing (the scoreboard is hidden while it is).
        Its names are only OCR'd while this match still needs them."""
        b = banner.read(self.screen.grab, self.screen.size, names=self._wants_banner_names(m))
        if b is not None and b.score is not None:
            log.debug("banner read %d-%d", *b.score)
        if (b is not None and b.score is not None and b.score != (m.home_goals, m.away_goals)
                and (self._banner_seen is None or self._banner_seen.score != b.score)):
            log.info("goal banner: %d-%d (was %d-%d)", *b.score, m.home_goals, m.away_goals)
        self._banner_seen = b
        return b

    def _read_kickoff_banner(self) -> banner.Banner | None:
        b = banner.read(self.screen.grab, self.screen.size, names=False)
        if b is not None and b.score == (0, 0) and (self._banner_seen is None or self._banner_seen.score != (0, 0)):
            log.info("banner 0-0 (kickoff?)")
        self._banner_seen = b
        return b if b is not None and b.score is not None else None

    def _check_banner(self, m: Match, b: banner.Banner | None) -> None:
        """Fallback when no Match Preview registered this match: on the first goal
        banner (2 equal reads), take the teams from the banner and ask who has each.
        Never when a preview was seen (see _wants_banner_names)."""
        if not self._wants_banner_names(m):
            return
        need = [s for s in ("home", "away") if getattr(m, f"{s}_player") is None]
        named = bool(m.home_team_name and m.away_team_name)
        if b is None or b.home is None or b != self._banner_prev:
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
                log.info("ended: %s", summary(ev.match))
                if self._record(ev.match):
                    self._last_ended = ev.match          # Live tab: "Full time" for a minute
                    self.ui.notify(summary(ev.match))
            elif isinstance(ev, MatchDiscarded):
                if self._last_ended is ev.match:
                    self._last_ended = None
                log.info("discarded (oops restart): %s v %s", ev.match.home, ev.match.away)

    # -- public ----------------------------------------------------------
    def tick(self, now: float) -> float:
        cur = self.tracker.current
        if (cur is None or now - cur.last_seen >= MENU_WHILE_GONE_S) and self._check_menu(now):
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
        b = None
        cur = self.tracker.current
        if p is None and f is None:
            # The banner is the score (0-0 at kickoff starts the match, then every goal
            # banner sets it). Read every tick: it can show while the board is up.
            b = self._read_banner(cur) if cur is not None else self._read_kickoff_banner()
        self._handle(now, self.tracker.feed(now, r, p, f, goal=b.score if b else None))
        if self.tracker.current is not None and self.streamer is not None:
            self.streamer.start()
        if cur is not None and self.tracker.current is cur and r is None and p is None and f is None:
            self._check_banner(cur, b)
        if r is None and p is None and f is None and b is None:
            self._debug_snapshot(now, "in-match-unread" if self.tracker.current else "unknown")
        self._publish(now)
        return 1.0

    def _publish(self, now: float) -> None:
        if self.live is not None:
            self.live.update(live.state_of(now, self.tracker.current, self._last_ended))

    def game_closed(self, now: float) -> None:
        self._handle(now, self.tracker.close(now))
        self._publish(now)
        if self.streamer is not None:
            self.streamer.stop()
            self.streamer.release()
