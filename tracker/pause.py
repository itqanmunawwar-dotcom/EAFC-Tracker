"""The pause menu and its Team Management / Edit Tactic screens.

Pausing a match (or half-time) hides the scoreboard, so the tracker would think
the match went away. These screens are recognised from their text in the top-left
corner of the screen:

    pause_menu       "Classic Match" and the list RESUME MATCH / TEAM MANAGEMENT / ...
                     (its top-right box also shows the match clock, "27:10")
    team_management  header "Team Management" (tabs Squad / Tactics / Assignments)
    edit_tactic      header "Edit Tactic"     (tabs Team Tactics / Player Roles)
    match_facts      header "Match Facts"     (goals, scorers, stats)

The engine only asks while a match is on and its scoreboard has been gone for a
couple of seconds, at most every few seconds (one small OCR, ~20 ms).
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Callable

from PIL import Image

from . import ocr

CORNER = (0.40, 0.42)                 # top-left part of the screen (fractions of width, height)
HEADER_Y = 0.13                       # a screen header sits above this (fraction of height)
CLOCK = (0.66, 0.05, 1.0, 0.115)      # the pause menu's clock box (top right)
_RESUME = re.compile(r"RESUME\s*MATCH", re.I)
_CLOCK = re.compile(r"(\d{1,3}):(\d\d)")


@dataclass(frozen=True)
class Pause:
    screen: str                       # pause_menu / team_management / edit_tactic
    minute: float | None = None       # match clock from the pause menu, if it read


def read_corner(corner: Image.Image, screen_h: int) -> str | None:
    """`corner` is the CORNER area of the screen -> which pause screen, or None."""
    lines = ocr.read_lines(corner)
    text = " ".join(t for t, *_ in lines)
    if _RESUME.search(text):
        return "pause_menu"
    for t, l, top, r, b in lines:
        if top < HEADER_Y * screen_h:
            t = t.lower()
            if "edit tactic" in t:
                return "edit_tactic"
            if "team management" in t:
                return "team_management"
            if "match facts" in t:
                return "match_facts"
    return None


def _minute(img: Image.Image) -> float | None:
    for scale in (2, 3):
        m = _CLOCK.search(ocr.read_text(img, scale=scale))
        if m:
            return int(m.group(1)) + int(m.group(2)) / 60
    return None


def read(grab: Callable, size: tuple[int, int]) -> Pause | None:
    w, h = size
    screen = read_corner(grab((0, 0, int(w * CORNER[0]), int(h * CORNER[1]))), h)
    if screen is None:
        return None
    minute = None
    if screen == "pause_menu":
        minute = _minute(grab((int(w * CLOCK[0]), int(h * CLOCK[1]), int(w * CLOCK[2]), int(h * CLOCK[3]))))
    return Pause(screen, minute)
