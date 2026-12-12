"""FIFA session tracker: tray app for the gaming PC.

    .venv\\Scripts\\pythonw -m tracker.main            # normal (no console window)
    .venv\\Scripts\\python  -m tracker.main --always   # ignore the game-process check (testing)
    .venv\\Scripts\\python  -m tracker.main --perf     # log own CPU/RAM every minute
    .venv\\Scripts\\python  -m tracker.main --demo-popup   # just show the popup once

Threads: Tk owns the main thread (popups, today's window); the tray icon runs
detached; one worker thread polls the screen.
"""
from __future__ import annotations

import argparse
import logging
import os
import threading
import time
import tkinter as tk
from datetime import datetime
from logging.handlers import RotatingFileHandler

import mss.exception
import psutil
import pystray
from PIL import Image, ImageDraw

from . import config, sync
from .live import LOCAL_LIVE_KEY, LOCAL_LIVE_URL, Live, LiveThread
from .players import Roster
from .capture import Grabber
from .engine import AskRequest, Engine, Slot, player_names
from .popup import BG, FG, MUTED, FONT, TkUI
from .store import DB_PATH, Store, describe, session_date
from .stream import ScreenStreamer
from .watcher import game_running, lower_own_priority

log = logging.getLogger("tracker")
NO_GAME_POLL_S = 10


def setup_logging() -> None:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    fmt = logging.Formatter("%(asctime)s %(levelname)s %(message)s", "%Y-%m-%d %H:%M:%S")
    fh = RotatingFileHandler(DB_PATH.parent / "tracker.log", maxBytes=1_000_000, backupCount=3,
                             encoding="utf-8")
    fh.setFormatter(fmt)
    log.addHandler(fh)
    sh = logging.StreamHandler()
    sh.setFormatter(fmt)
    log.addHandler(sh)
    log.setLevel(logging.INFO)


def tray_image(active: bool) -> Image.Image:
    img = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.ellipse((4, 4, 60, 60), fill=(61, 220, 151) if active else (120, 124, 140))
    d.polygon([(32, 18), (45, 28), (40, 44), (24, 44), (19, 28)], fill=(20, 21, 28))
    return img


class Worker(threading.Thread):
    def __init__(self, cfg: dict, store: Store, ui: TkUI, always: bool, perf: bool,
                 on_state: callable, debug: bool = False, roster: Roster | None = None,
                 live=None, streamer: ScreenStreamer | None = None):
        super().__init__(daemon=True, name="poller")
        self.cfg, self.store, self.ui = cfg, store, ui
        self.always, self.perf, self.on_state, self.debug = always, perf, on_state, debug
        self.roster = roster
        self.live = live
        self.streamer = streamer
        self.stop_event = threading.Event()

    def run(self) -> None:
        lower_own_priority()
        names = self.cfg.get("game_process")
        names = [names] if isinstance(names, str) else list(names or [])
        if not names or any(str(n).strip().lower() == "always" for n in names):
            self.always = True              # game_process: always (or empty): don't wait for the game
        screen = Grabber()
        engine = Engine(self.cfg, self.store, self.ui, screen,
                        debug_dir=DB_PATH.parent / "debug" if self.debug else None,
                        roster=self.roster, live=self.live, streamer=self.streamer)
        proc = psutil.Process()
        proc.cpu_percent(None)
        next_perf = time.time() + 60
        running = False
        capture_down = False
        log.info("tracker started (screen %sx%s, watching %s)", *screen.size,
                 "always" if self.always else names)
        while not self.stop_event.is_set():
            now = time.time()
            try:
                is_on = self.always or game_running(names)
                if is_on != running:
                    running = is_on
                    log.info("game %s", "detected" if running else "closed")
                    self.on_state(running)
                    if not running:
                        engine.game_closed(now)
                    elif self.streamer is not None:
                        # Game is on, including a match already in progress: share now,
                        # don't wait for the scoreboard to be read.
                        self.streamer.start()
                delay = engine.tick(now) if running else NO_GAME_POLL_S
                capture_down = False
            except mss.exception.ScreenShotError:
                # Windows locked / UAC prompt / display asleep: capture is impossible for now.
                if not capture_down:
                    log.warning("screen capture unavailable (locked or asleep?); retrying")
                    capture_down = True
                screen = Grabber()
                engine.screen = screen
                delay = 5
            except Exception:
                log.exception("tick failed")
                delay = 5
            if self.perf and now >= next_perf:
                log.info("perf: cpu %.1f%% of one core, ram %.0f MB",
                         proc.cpu_percent(None), proc.memory_info().rss / 2**20)
                next_perf = now + 60
            self.stop_event.wait(delay)


def show_today(root: tk.Tk, store: Store) -> None:
    day = session_date(time.time())
    rows = store.matches_on(day)
    table: dict[str, list[int]] = {}               # player -> [P, W, D, L, GF, GA]
    for r in rows:
        for me, gf, ga in ((r["home_player"], r["home_goals"], r["away_goals"]),
                           (r["away_player"], r["away_goals"], r["home_goals"])):
            if not me:
                continue
            t = table.setdefault(me, [0, 0, 0, 0, 0, 0])
            t[0] += 1
            t[1 if gf > ga else 2 if gf == ga else 3] += 1
            t[4] += gf
            t[5] += ga
    win = tk.Toplevel(root, bg=BG, padx=24, pady=18)
    win.title(f"Today ({day})")
    win.attributes("-topmost", True)
    tk.Label(win, text=f"Today · {datetime.strptime(day, '%Y-%m-%d'):%a %d %b}", bg=BG, fg=FG,
             font=(FONT, 18, "bold")).pack(anchor="w")
    if not rows:
        tk.Label(win, text="No matches yet.", bg=BG, fg=MUTED, font=(FONT, 12)).pack(anchor="w")
    standings = sorted(table.items(), key=lambda kv: (-(kv[1][1] * 3 + kv[1][2]), -(kv[1][4] - kv[1][5])))
    if standings:
        lines = [f"{'':14}{'P':>3}{'W':>3}{'D':>3}{'L':>3}{'GD':>5}{'Pts':>5}"]
        for name, (p, w, d, l, gf, ga) in standings:
            lines.append(f"{name[:13]:14}{p:>3}{w:>3}{d:>3}{l:>3}{gf - ga:>+5}{w * 3 + d:>5}")
        tk.Label(win, text="\n".join(lines), bg=BG, fg=FG, font=("Consolas", 12),
                 justify="left").pack(anchor="w", pady=(10, 10))
    for r in rows[-15:]:
        tk.Label(win, text=f"{r['played_at'][11:16]}  {describe(r)}", bg=BG, fg=MUTED,
                 font=(FONT, 11)).pack(anchor="w")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--always", action="store_true", help="don't wait for the game process")
    ap.add_argument("--perf", action="store_true", help="log own CPU/RAM every minute")
    ap.add_argument("--demo-popup", action="store_true", help="show the popup once and exit")
    ap.add_argument("--debug", action="store_true",
                    help="save a screenshot to data/debug every 15 s when nothing is recognised")
    ap.add_argument("--local-live", nargs="?", const=LOCAL_LIVE_URL, metavar="URL",
                    help="send ONLY live updates to the local test server (tools.fake_supabase, "
                         f"default {LOCAL_LIVE_URL}) to try the Live tab without Supabase. "
                         "Saved matches are not uploaded or marked as uploaded.")
    ap.add_argument("--local", nargs="?", const=LOCAL_LIVE_URL, metavar="URL",
                    help="local test environment: matches AND live updates go to the local test "
                         f"server (tools.fake_supabase, default {LOCAL_LIVE_URL}), saved in "
                         "data/local-test.db. Your real database and Supabase are not touched.")
    args = ap.parse_args()

    setup_logging()
    cfg = config.load()
    if args.local:
        cfg = {**cfg, "supabase": {"url": args.local, "key": LOCAL_LIVE_KEY}}
        store = Store(DB_PATH.with_name("local-test.db"))
        log.info("LOCAL TEST MODE: matches and live -> %s, saved in data/local-test.db", args.local)
    else:
        store = Store()
    root = tk.Tk()
    root.withdraw()

    if args.demo_popup:
        ui = TkUI(root)
        names = player_names(cfg)
        ui.ask(AskRequest("Who's playing?", [Slot("Spurs", "Who's Spurs?"),
                                             Slot("Borussia Dortmund", "Who's Borussia Dortmund?")],
                          names, defaults={"Spurs": names[0]},
                          on_answer=lambda a: (print("answer:", a), root.after(300, root.quit))))
        root.mainloop()
        return

    icon = pystray.Icon("fifa-tracker", tray_image(False), "FIFA tracker: waiting for the game")
    ui = TkUI(root, notifier=lambda text: icon.notify(text, "Match saved"))

    def on_state(active: bool) -> None:
        icon.icon = tray_image(active)
        icon.title = "FIFA tracker: watching matches" if active else "FIFA tracker: waiting for the game"

    roster = Roster(cfg)
    live_state = Live()
    streamer = ScreenStreamer(cfg)
    worker = Worker(cfg, store, ui, args.always, args.perf, on_state, debug=args.debug,
                    roster=roster, live=live_state, streamer=streamer)

    def undo(_icon=None, _item=None):
        row = store.delete_last()
        ui.notify(f"Removed: {describe(row)}" if row else "Nothing to undo")

    def share_screen(_icon=None, _item=None):
        # Left-click / menu: always try a clean start, even mid-game or after a stuck session.
        reason = streamer.why_disabled()
        if reason:
            log.warning("screen share: tray start blocked (%s)", reason)
            icon.notify(reason, "Screen share")
            return
        status = streamer.start(force=True)
        if status == "already":
            icon.notify("Already sharing this screen on the Live tab", "Screen share")
            return
        # Thread starts async: wait briefly so we don't claim success on a dead start.
        for _ in range(25):
            if streamer.active:
                break
            time.sleep(0.1)
        if streamer.active:
            log.info("screen share: started from the tray")
            icon.notify("Sharing this screen on the Live tab", "Screen share")
            try:
                icon.update_menu()
            except Exception:
                pass
        else:
            detail = streamer.why_disabled() or "Check data\\tracker.log."
            log.warning("screen share: tray start failed (%s)", detail)
            icon.notify(f"Couldn't start. {detail}", "Screen share")

    def stop_share(_icon=None, _item=None):
        streamer.stop(user=True)
        log.info("screen share: stopped from the tray")
        icon.notify("Screen share stopped", "Screen share")
        try:
            icon.update_menu()
        except Exception:
            pass

    def toggle_share(_icon=None, _item=None):
        # Windows left-click runs the default item — share on / off without opening the menu.
        if streamer.active:
            stop_share()
        else:
            share_screen()

    def quit_app(_icon=None, _item=None):
        streamer.stop()
        worker.stop_event.set()
        icon.stop()
        ui.call(root.quit)

    if streamer.enabled:
        log.info("screen share ready (room='%s')", streamer.room)
    else:
        log.warning("screen share off: %s", streamer.why_disabled() or "disabled in config")

    icon.menu = pystray.Menu(
        pystray.MenuItem(
            lambda _item: "Stop sharing" if streamer.active else "Share screen",
            toggle_share,
            default=True,
        ),
        pystray.MenuItem("Today's matches", lambda: ui.call(lambda: show_today(root, store))),
        pystray.MenuItem("Undo last match", undo),
        pystray.Menu.SEPARATOR,
        pystray.MenuItem("Open data folder", lambda: os.startfile(DB_PATH.parent)),
        pystray.MenuItem("Quit", quit_app),
    )
    icon.run_detached()
    worker.start()
    if args.local_live:
        LiveThread(args.local_live, LOCAL_LIVE_KEY, live_state, worker.stop_event).start()
        log.info("live updates -> local test server %s (matches are not uploaded there)", args.local_live)
        sync.start(cfg, store, worker.stop_event, roster)          # real Supabase, if set: matches only
    else:
        sync.start(cfg, store, worker.stop_event, roster, live_state)
    try:
        root.mainloop()
    finally:
        streamer.stop()
        worker.stop_event.set()
        icon.stop()


if __name__ == "__main__":
    main()
