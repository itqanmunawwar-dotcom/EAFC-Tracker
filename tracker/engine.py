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
import re
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Protocol

from PIL import Image

from . import ocr
from . import banner, hud, live, menus, pause, penalty, pens, results
from .layouts import CORNER, ScoreboardReader
from .match_state import Match, MatchDiscarded, MatchEnded, MatchStarted, MatchTracker, Settings
from .session import Session
from .store import Store

log = logging.getLogger("tracker")

DEBUG_EVERY_S = 15        # --debug: snapshot of an unrecognised screen at most this often
DEBUG_MAX_FILES = 600
INTRO_EVERY_S = 3         # between matches: look for the stadium intro this often
PAUSE_AFTER_S = 2         # scoreboard gone this long during a match: look for the pause menu
PAUSE_EVERY_S = 3         # ...and then ask at most this often
HUD_FRESH_S = 40          # a player bar read this recently before a goal names its scorer
PEN_WINDOW_S = 30        # a goal banner this soon after the penalty kick view = the penalty scored
CHECKPOINT_EVERY_S = 60   # --debug: while a match is on, one screenshot this often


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
        self._last_checkpoint = 0.0
        self._hud_last: dict[str, tuple[float, int, str]] = {}      # "left"/"right" -> (time, shirt, NAME)
        self._hud_votes: dict[tuple[str, int], dict[str, int]] = {}  # (home/away, shirt) -> name spellings seen
        self._period = 0                            # 0 first half, 1 second, 2 ET1, 3 ET2: the sides swap each time
        self._prev_min: float | None = None
        self._prev_min_t = 0.0
        self._intro_up = False                      # "Hold for Full Match Intro" is showing
        self._last_intro_check = 0.0
        self._paused: str | None = None             # pause screen on now (pause.py), if any
        self._last_pause_check = 0.0
        self._pen_kick_at: float | None = None      # penalty kick view seen, outcome not known yet
        self._last_cp_label = ("", 0.0)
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
        self._save_shot(now, why)

    def _checkpoint(self, label: str) -> None:
        """--debug: a full screenshot at a key moment (kickoff, goal, results, shootout,
        menus, every minute in a match), named by what the tracker thinks it is."""
        if self.debug_dir is None:
            return
        now = time.time()
        last_label, last_t = self._last_cp_label
        if label == last_label and now - last_t < 3:
            return
        self._last_cp_label = (label, now)
        self._save_shot(now, "cp-" + label)

    def _save_shot(self, now: float, why: str) -> None:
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
            self._checkpoint("menu-" + mt.screen)
            self._last_menu = mt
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
        self._hud_last.clear()
        self._hud_votes.clear()
        self._period, self._prev_min = 0, None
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
            self._checkpoint("goal-%d-%d" % b.score)
        self._banner_seen = b
        return b

    def _read_kickoff_banner(self) -> banner.Banner | None:
        b = banner.read(self.screen.grab, self.screen.size, names=False)
        if b is not None and b.score == (0, 0) and (self._banner_seen is None or self._banner_seen.score != (0, 0)):
            log.info("banner 0-0 (kickoff?)")
            self._checkpoint("kickoff-banner")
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
                self._checkpoint("ended")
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
                self._checkpoint("pens-%d-%d" % (p.home_pens, p.away_pens))
            self._pens_prev = p or self._pens_prev
        f = None
        if r is None and p is None and self.tracker.wants_final(now):   # MATCH RESULTS screen?
            f = results.read(self.screen.grab, self.screen.size)
            if f is not None and f != self._final_prev:
                log.info("match results screen: %s", "%d-%d" % f.score if f.score else "score unreadable")
                self._checkpoint("results")
            self._final_prev = f
        b = None
        cur = self.tracker.current
        if p is None and f is None:
            # The banner is the score (0-0 at kickoff starts the match, then every goal
            # banner sets it). Read every tick: it can show while the board is up.
            b = self._read_banner(cur) if cur is not None else self._read_kickoff_banner()
        self._watch_hud(now, r)
        self._watch_pause(now, r)
        self._watch_intro(now, r)
        self._handle(now, self.tracker.feed(now, r, p, f, goal=b.score if b else None))
        self._watch_penalty(now, b)
        self._attribute_scorer(now, b)
        if cur is not None and self.tracker.current is cur and r is None and p is None and f is None:
            self._check_banner(cur, b)
        if r is None and p is None and f is None and b is None:
            self._debug_snapshot(now, "in-match-unread" if self.tracker.current else "unknown")
        if (self.debug_dir is not None and self.tracker.current is not None
                and now - self._last_checkpoint >= CHECKPOINT_EVERY_S):
            self._last_checkpoint = now
            self._checkpoint("min-%d" % self.tracker.current.max_minute)
        self._publish(now)
        return 1.0

    # -- who scored ------------------------------------------------------
    def _home_is_left(self) -> bool:
        return self._period % 2 == 0

    def _watch_hud(self, now: float, r) -> None:
        """Read the two player bars while play is on and remember who each side is controlling."""
        m = self.tracker.current
        if m is None or r is None or r.minute is None:
            return
        mn = r.minute
        if self._prev_min is None:                         # joined mid-match: work out the half
            self._period = 0 if mn < 46 else 1 if mn < 91 else 2 if mn < 106 else 3
        elif now - self._prev_min_t >= 15:                 # scoreboard was gone (half-time): a new half?
            for edge, per in ((45, 1), (90, 2), (105, 3)):
                if self._period == per - 1 and edge - 0.5 <= mn <= edge + 1.5 and self._prev_min >= edge - 1.5:
                    self._period = per
                    log.info("sides swapped (period %d)", per)
        self._prev_min, self._prev_min_t = mn, now
        for side, reading in zip(("left", "right"), hud.read(self.screen.grab, self.screen.size)):
            if reading is None:
                continue
            number, name = reading
            team = "home" if (side == "left") == self._home_is_left() else "away"
            votes = self._hud_votes.setdefault((team, number), {})
            votes[name] = votes.get(name, 0) + 1
            self._hud_last[side] = (now, number, name)

    def _attribute_scorer(self, now: float, b: banner.Banner | None) -> None:
        """A new goal: the scorer is the name on the banner card if it has one (Premier League),
        else the player the scoring side was controlling just before (the bottom bars)."""
        m = self.tracker.current
        if b is None or b.score is None or m is None or not m.goals:
            return
        g = m.goals[-1]
        if (g["h"], g["a"]) != b.score or "scorer" in g:
            return
        prev = m.goals[-2] if len(m.goals) > 1 else {"h": 0, "a": 0}
        side = "home" if g["h"] > prev["h"] else "away" if g["a"] > prev["a"] else None
        if side is None:
            return
        if b.scorer:
            g["scorer"], src = b.scorer, "banner"
        else:
            bar = "left" if (side == "home") == self._home_is_left() else "right"
            seen = self._hud_last.get(bar)
            if seen is None or now - seen[0] > HUD_FRESH_S:
                return
            _, number, name = seen
            votes = self._hud_votes.get((side, number), {})
            name = max(votes, key=votes.get) if votes else name
            g["scorer"], g["no"], src = name.title(), number, "player bar"
        log.info("scorer (%s): %s%s  %d-%d", src, g["scorer"], " #%d" % g["no"] if "no" in g else "", *b.score)

    def _watch_intro(self, now: float, r) -> None:
        """The stadium intro before kickoff ("Hold for Full Match Intro", bottom right):
        a checkpoint that a match is about to start. Only looked for between matches."""
        if r is not None or self.tracker.current is not None or now - self._last_intro_check < INTRO_EVERY_S:
            return
        self._last_intro_check = now
        w, h = self.screen.size
        img = self.screen.grab((int(w * 0.62), int(h * 0.92), w, h))
        up = re.search(r"full\s*match\s*intro", ocr.read_text(img, scale=2), re.I) is not None
        if up and not self._intro_up:
            log.info("stadium intro (match about to start)")
            self._checkpoint("stadium-intro")
        self._intro_up = up

    def _watch_pause(self, now: float, r) -> None:
        """Pause menu / Team Management / Edit Tactic (also half-time): the scoreboard is
        hidden but the match is still on, so keep it alive and log when it starts and ends."""
        m = self.tracker.current
        if m is None:
            self._paused = None
            return
        if r is not None:
            if self._paused is not None:
                log.info("resumed play at %.0f'", m.max_minute)
                self._checkpoint("resumed")
                self._paused = None
            return
        if now - m.last_seen < PAUSE_AFTER_S and self._paused is None:
            return
        if now - self._last_pause_check < PAUSE_EVERY_S:
            if self._paused is not None:
                m.last_seen = now
            return
        self._last_pause_check = now
        ps = pause.read(self.screen.grab, self.screen.size)
        if ps is None:
            return
        m.last_seen = now                          # paused, not gone
        if ps.screen == "match_facts":
            self._checkpoint("match-facts")        # a screenshot at every check: tabs and scrolling change it
        if ps.screen != self._paused:
            clock = " (clock %d:%02d)" % divmod(round(ps.minute * 60), 60) if ps.minute is not None else ""
            log.info("paused: %s at %.0f'%s", ps.screen.replace("_", " "), m.max_minute, clock)
            self._checkpoint("pause-" + ps.screen)
            self._paused = ps.screen

    def _watch_penalty(self, now: float, banner_now: banner.Banner | None) -> None:
        """A penalty is the kick view (penalty.py); its outcome is the goal banner that
        follows: scored (the goal is flagged "pen") or, after PEN_WINDOW_S, missed/saved.
        The scorer card saying "(P)" flags a penalty goal even if the kick view was missed."""
        m = self.tracker.current
        if m is None:
            self._pen_kick_at = None
            return
        if self._pen_kick_at is None and penalty.read(self.screen.grab, self.screen.size):
            self._pen_kick_at = now
            log.info("penalty kick at %.0f'", m.max_minute)
            self._checkpoint("pen-kick")
        b = banner_now
        if b is not None and b.score is not None and m.goals:
            g = m.goals[-1]
            in_window = self._pen_kick_at is not None and now - self._pen_kick_at <= PEN_WINDOW_S
            if (g["h"], g["a"]) == b.score and not g.get("pen") and (b.pen or in_window):
                g["pen"] = True
                self._pen_kick_at = None
                log.info("penalty scored: %d-%d", *b.score)
                self._checkpoint("pen-scored-%d-%d" % b.score)
        if self._pen_kick_at is not None and now - self._pen_kick_at > PEN_WINDOW_S:
            self._pen_kick_at = None
            log.info("penalty missed or saved (no goal banner after the kick)")
            self._checkpoint("pen-missed")

    def _publish(self, now: float) -> None:
        if self.live is not None:
            self.live.update(live.state_of(now, self.tracker.current, self._last_ended))

    def game_closed(self, now: float) -> None:
        self._handle(now, self.tracker.close(now))
        self.session.reset_menus()
        self._last_menu = None
        self._publish(now)
