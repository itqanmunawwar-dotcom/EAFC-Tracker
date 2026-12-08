"""The goal banner: after every goal FC 26 shows a big white bar low on the
screen, e.g. "FC BARCELONA [crest] 2 LALIGA 1 [crest] REAL MADRID" or
"TOT [crest] 3 [FC] 0 [crest] BVB".

It names the teams, so it's the fallback when no menu was seen before kickoff
(e.g. the La Liga scoreboard shows badges, not codes). Only team names are read:
lone digits are unreliable with Windows OCR, and the scoreboard has the score.

Cost: a cheap brightness check of the area (~2 ms); OCR (~40 ms) only when a
banner-shaped white bar is there. The engine only looks while a match is
missing its team names.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Callable

import numpy as np
from PIL import Image

from . import ocr

BOX = (0.20, 0.76, 0.80, 0.94)          # where banners appear (fractions of the screen)
_WORD = re.compile(r"^[A-Z][A-Z&'.-]+$")  # one word of a team name: capitals only
_SKIP = {"LALIGA", "LIVE"}              # competition logos printed in the middle


@dataclass(frozen=True)
class Banner:
    home: str
    away: str


def _band(g: np.ndarray, screen_h: int, screen_w: int) -> tuple[int, int, int, int] | None:
    """The banner's white bar: (x0, y0, x1, y1) inside the crop, or None."""
    white = g > 200
    rows = np.nonzero(white.mean(1) > 0.25)[0]
    if len(rows) == 0:
        return None
    runs, start = [], rows[0]
    for a, b in zip(rows, rows[1:]):
        if b != a + 1:
            runs.append((start, a))
            start = b
    runs.append((start, rows[-1]))
    y0, y1 = max(runs, key=lambda r: r[1] - r[0])
    if y1 - y0 < 0.05 * screen_h:                   # a line or ad board, not a banner
        return None
    cols = np.nonzero(white[y0:y1 + 1].mean(0) > 0.5)[0]
    if len(cols) == 0:
        return None
    x0, x1 = int(cols[0]), int(cols[-1])
    centre = (x0 + x1) / 2 / g.shape[1]
    if x1 - x0 < 0.35 * screen_w or not 0.35 < centre < 0.65:
        return None
    return x0, int(y0), x1, int(y1)


def _name(text: str, from_end: bool) -> str | None:
    """Leading (left half) or trailing (right half) run of capitalised words."""
    words = text.split()
    if from_end:
        words = words[::-1]
    out = []
    for w in words:
        if not _WORD.match(w) or w in _SKIP:
            break
        out.append(w)
    if from_end:
        out = out[::-1]
    name = " ".join(out)
    return name if len(name.replace(" ", "")) >= 3 else None


def pretty(name: str) -> str:
    """'FC BARCELONA' -> 'FC Barcelona', 'REAL MADRID' -> 'Real Madrid', 'TOT' -> 'TOT'."""
    return " ".join(w if len(w) <= 3 else w.capitalize() for w in name.split())


def read_image(img: Image.Image) -> Banner | None:
    """`img` is the BOX area of the screen."""
    g = np.asarray(img.convert("L"))
    W = round(img.width / (BOX[2] - BOX[0]))
    H = round(img.height / (BOX[3] - BOX[1]))
    band = _band(g, H, W)
    if band is None:
        return None
    x0, y0, x1, y1 = band
    strip = img.crop((x0, y0, x1 + 1, y1 + 1))
    mid = strip.width // 2
    left = _name(ocr.read_text(strip.crop((0, 0, mid, strip.height)), scale=2), from_end=False)
    right = _name(ocr.read_text(strip.crop((mid, 0, strip.width, strip.height)), scale=2), from_end=True)
    if not left or not right or left == right:
        return None
    return Banner(pretty(left), pretty(right))


def read(grab: Callable, size: tuple[int, int]) -> Banner | None:
    w, h = size
    box = (int(w * BOX[0]), int(h * BOX[1]), int(w * BOX[2]), int(h * BOX[3]))
    return read_image(grab(box))
