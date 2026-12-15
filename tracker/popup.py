"""The "Who's Spurs?" popup (tkinter): one dropdown of names per team.

* Stays on top but never takes focus from the game (Windows WS_EX_NOACTIVATE),
  so the controller keeps working; pick with the mouse.
* The dropdowns are drawn inside the popup itself (a native dropdown list is a
  separate window that would grab focus).
* Pre-filled with who had each team last time; saves itself after AUTO_CLOSE_S.
* If the teams change while it's open (still in the menus), it is replaced.

TkUI is thread-safe: the polling thread calls ask()/notify(); the Tk main
thread shows popups one at a time.
"""
from __future__ import annotations

import ctypes
import logging
import queue
import sys
import tkinter as tk
from typing import Callable

from .engine import AskRequest

log = logging.getLogger("tracker")

AUTO_CLOSE_S = 45
BG, CARD, HOVER, FG, MUTED, ACCENT = "#14151c", "#232533", "#2e3142", "#f2f2f5", "#9a9cad", "#3ddc97"
FONT = "Segoe UI"


def _no_activate(win: tk.Toplevel) -> None:
    """Keep the game focused: clicks work, but the popup never becomes the active window."""
    if sys.platform != "win32":
        return
    GWL_EXSTYLE, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST = -20, 0x08000000, 0x80, 0x8
    user32 = ctypes.windll.user32
    hwnd = user32.GetParent(win.winfo_id())
    style = user32.GetWindowLongW(hwnd, GWL_EXSTYLE)
    user32.SetWindowLongW(hwnd, GWL_EXSTYLE, style | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST)
    # Invisible to screen capture (Windows 10 2004+): the tracker's own screenshots
    # see the game underneath, so the popup can't hide the team names it is reading.
    WDA_EXCLUDEFROMCAPTURE = 0x11
    user32.SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE)


def _button(parent, text, bg, fg, font, cmd, **kw) -> tk.Label:
    b = tk.Label(parent, text=text, bg=bg, fg=fg, font=font, cursor="hand2", **kw)
    b.bind("<Button-1>", lambda _e: cmd())
    return b


class Dropdown:
    """A select box whose option list opens inside the same window."""

    def __init__(self, parent: tk.Frame, options: list[str], value: str | None,
                 on_change: Callable[[], None], on_open: Callable[["Dropdown"], None]):
        self.options, self.value = options, value
        self.on_change, self.on_open = on_change, on_open
        self.box = _button(parent, "", CARD, FG, (FONT, 15, "bold"), self.toggle,
                           anchor="w", padx=16, pady=9, width=16)
        self.box.pack(fill="x")
        self.menu = tk.Frame(parent, bg=BG)
        for i, name in enumerate(options):
            b = _button(self.menu, name, CARD, FG, (FONT, 13), lambda n=name: self.choose(n),
                        padx=14, pady=7, anchor="w", width=12)
            b.grid(row=i // 3, column=i % 3, padx=2, pady=2, sticky="we")
            b.bind("<Enter>", lambda _e, b=b: b.configure(bg=HOVER))
            b.bind("<Leave>", lambda _e, b=b: b.configure(bg=CARD))
        self.render()

    def render(self) -> None:
        self.box.configure(text=f"{self.value or 'Choose…'}   ▾",
                           fg=FG if self.value else MUTED)

    def toggle(self) -> None:
        if self.menu.winfo_ismapped():
            self.close()
        else:
            self.on_open(self)
            self.menu.pack(fill="x", pady=(4, 0))
            self.on_change()

    def close(self) -> None:
        self.menu.pack_forget()

    def choose(self, name: str) -> None:
        self.value = name
        self.close()
        self.render()
        self.on_change(self)


class Popup:
    def __init__(self, root: tk.Tk, req: AskRequest, on_close: Callable[[], None]):
        self.req, self.on_close = req, on_close
        self.remaining = AUTO_CLOSE_S
        self.dropdowns: dict[str, Dropdown] = {}

        w = self.win = tk.Toplevel(root, bg=BG)
        w.overrideredirect(True)
        w.attributes("-topmost", True)
        w.attributes("-alpha", 0.97)
        frame = tk.Frame(w, bg=BG, padx=26, pady=20)
        frame.pack()
        tk.Label(frame, text=req.title, bg=BG, fg=FG, font=(FONT, 19, "bold")).pack(anchor="w")

        for slot in req.slots:
            block = tk.Frame(frame, bg=BG, pady=8)
            block.pack(fill="x")
            tk.Label(block, text=slot.label, bg=BG, fg=FG, font=(FONT, 13),
                     pady=4).pack(anchor="w")
            self.dropdowns[slot.key] = Dropdown(block, req.players, req.defaults.get(slot.key),
                                                self.changed, self.opening)

        bottom = tk.Frame(frame, bg=BG, pady=10)
        bottom.pack(fill="x")
        _button(bottom, "Save", ACCENT, BG, (FONT, 14, "bold"), lambda: self.close(True, why="Save clicked"),
                padx=26, pady=8).pack(side="right")
        _button(bottom, "Skip", CARD, MUTED, (FONT, 12), lambda: self.close(False, why="Skip clicked"),
                padx=16, pady=8).pack(side="right", padx=8)
        self.timer = tk.Label(bottom, bg=BG, fg=MUTED, font=(FONT, 11))
        self.timer.pack(side="left")

        w.update_idletasks()
        self._place()
        _no_activate(w)
        log.info("popup shown: %s at x=%d y=%d (%dx%d)", " / ".join(s.label for s in req.slots),
                 w.winfo_x(), w.winfo_y(), w.winfo_width(), w.winfo_height())
        self.tick()

    def _place(self) -> None:
        w = self.win
        x = (w.winfo_screenwidth() - w.winfo_reqwidth()) // 2
        w.geometry(f"+{x}+{int(w.winfo_screenheight() * 0.06)}")

    def opening(self, dd: Dropdown) -> None:
        for other in self.dropdowns.values():
            if other is not dd:
                other.close()

    def changed(self, dd: Dropdown | None = None) -> None:
        # The same friend can't have both teams: clear the other dropdown.
        if dd is not None and dd.value:
            for other in self.dropdowns.values():
                if other is not dd and other.value == dd.value:
                    other.value = None
                    other.render()
        self.remaining = max(self.remaining, 20)    # someone is using it: don't vanish mid-pick
        self.win.update_idletasks()
        self._place()

    def tick(self) -> None:
        if self.win is None:
            return
        if self.remaining <= 0:
            self.close(self.req.timeout_saves, why="timed out")     # Match Preview: same as Skip (not counted)
            return
        self.timer.configure(text=f"Keeps these in {self.remaining}s" if self.req.timeout_saves
                             else f"Closes in {self.remaining}s · not counted if unanswered")
        self.remaining -= 1
        self.win.after(1000, self.tick)

    def close(self, save: bool, notify: bool = True, why: str = "replaced by a newer popup") -> None:
        if self.win is None:
            return
        log.info("popup closed after %ds: %s", AUTO_CLOSE_S - self.remaining, why)
        answers = {k: d.value for k, d in self.dropdowns.items() if d.value} if save else {}
        self.win.destroy()
        self.win = None
        if notify:
            try:
                self.req.on_answer(answers)
            except Exception:
                log.exception("popup answer handler failed")
        self.on_close()


class TkUI:
    """Thread-safe front for the Tk main thread."""

    def __init__(self, root: tk.Tk, notifier: Callable[[str], None] | None = None):
        self.root = root
        self.notifier = notifier
        self._q: queue.Queue = queue.Queue()
        self._open: Popup | None = None
        self.root.after(200, self._drain)

    # called from any thread
    def ask(self, req: AskRequest) -> None:
        self._q.put(("ask", req))

    def notify(self, text: str) -> None:
        self._q.put(("notify", text))

    def call(self, fn: Callable[[], None]) -> None:
        self._q.put(("call", fn))

    # Tk thread
    def _drain(self) -> None:
        while True:
            try:
                kind, payload = self._q.queue[0]
            except IndexError:
                break
            if kind == "ask" and self._open is not None:
                same = payload.group and self._open.req.group == payload.group
                if not same:
                    break                          # wait for the open popup to close
                self._open.close(save=False, notify=False)   # teams changed: replace it
            self._q.get_nowait()
            if kind == "ask":
                self._open = Popup(self.root, payload, on_close=self._closed)
            elif kind == "notify":
                log.info("notify: %s", payload)
                if self.notifier:
                    self.notifier(payload)
            else:
                payload()
        self.root.after(200, self._drain)

    def _closed(self) -> None:
        self._open = None
