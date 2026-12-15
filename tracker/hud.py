"""The two player bars at the bottom of the screen during play.

    [crest] 26 HEAVEN            ...            WIRTZ 7 [crest]

Each bar names the player that side is controlling right now: left bar "number
name", right bar "name number". The bars follow the SCREEN side, not the team: the
home team is on the left in the first half and the sides swap at half-time (and
again in extra time). The engine keeps the last reading per side and, when a goal
banner appears, takes the scoring side's name as the scorer. That is the player
the user was controlling, which is usually the scorer, but not always.

Two small OCR reads (~20 ms), only while the scoreboard is showing.
"""
from __future__ import annotations

import re
from typing import Callable

from . import ocr

REF_W = 1920
LEFT = (80, 955, 440, 1015)           # 1920x1080 pixels
RIGHT = (1480, 955, 1840, 1015)
_NAME = r"[A-ZÀ-ÝÇ][A-ZÀ-ÝÇ'.\- ]{2,}"
_L = re.compile(rf"^\s*(\d{{1,2}})\s+({_NAME})\s*$")
_R = re.compile(rf"^\s*({_NAME}?)\s+(\d{{1,2}})\s*$")


def parse_left(text: str) -> tuple[int, str] | None:
    m = _L.match(text.upper())
    return (int(m.group(1)), m.group(2).strip()) if m else None


def parse_right(text: str) -> tuple[int, str] | None:
    m = _R.match(text.upper())
    return (int(m.group(2)), m.group(1).strip()) if m else None


def read(grab: Callable, size: tuple[int, int]) -> tuple[tuple[int, str] | None, tuple[int, str] | None]:
    """-> (left bar, right bar), each (shirt number, NAME) or None when unreadable."""
    sx = size[0] / REF_W
    boxes = [tuple(round(v * sx) for v in b) for b in (LEFT, RIGHT)]
    left = parse_left(ocr.read_text(grab(boxes[0]), scale=2))
    right = parse_right(ocr.read_text(grab(boxes[1]), scale=2))
    return left, right
