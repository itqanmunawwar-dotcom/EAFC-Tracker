"""The penalty shootout scoreboard.

During a shootout FC 26 swaps the match scoreboard for a purple board in the
top-left corner, two rows with no clock:

    LIV 11  ● ● ● ● ●  ● ●
    ARS 10  ● ● ● ● ●  ● ●

The number is that side's shootout goals. The full-time screen afterwards only
says "(PENS)" with the match score, so the last board read is the result.

The board is found by its colour (it may sit a few pixels off), then each code
and number is cleaned and OCR'd like the match scoreboard (layouts.py). The
engine only looks for it once a level match has reached 90', and only OCRs when
a purple board of the right size is there.
"""
from __future__ import annotations

import re
from dataclasses import dataclass

import numpy as np
from PIL import Image

from . import ocr
from .layouts import REF_W, _LETTER_FIX, _DIGIT_FIX, compose

# Inside the board, in 1920x1080 pixels from its top-left corner.
CODE_X = (5, 88)
NUM_X = (96, 162)
MIN_W, MIN_H = 330, 65        # board size at 1920x1080
MAX_H = 115


@dataclass(frozen=True)
class Pens:
    home: str
    away: str
    home_pens: int
    away_pens: int


def _board(corner: Image.Image) -> tuple[int, int, int, int] | None:
    """(left, top, right, bottom) of the purple board in the corner image, or None."""
    a = np.asarray(corner.convert("RGB"), dtype=np.int16)
    r, g, b = a[..., 0], a[..., 1], a[..., 2]
    purple = (b > r + 40) & (b > g + 60)
    rows = np.nonzero(purple.mean(1) > 0.17)[0]     # ~150 px of the 864 px corner
    if len(rows) == 0:
        return None
    # longest run of purple rows (the thin line between the two rows is a small gap)
    runs, start = [], rows[0]
    for p, q in zip(rows, rows[1:]):
        if q > p + 8:
            runs.append((start, p))
            start = q
    runs.append((start, rows[-1]))
    top, bottom = max(runs, key=lambda t: t[1] - t[0])
    cols = np.nonzero(purple[top:bottom + 1].mean(0) > 0.5)[0]
    if len(cols) == 0:
        return None
    return int(cols[0]), int(top), int(cols[-1]), int(bottom)


_LINE = re.compile(r"^([A-Za-z0-9]{2,4})\s+([0-9OoDQIlL|SZsBG]{1,2})\s+"
                   r"([0-9OoDQIlL|SZsBG]{1,2})\s+([A-Za-z0-9]{2,4})$")


def read_image(corner: Image.Image, screen_w: int) -> Pens | None:
    """`corner` is the top-left part of the screen, starting at (0, 0)."""
    box = _board(corner)
    if box is None:
        return None
    k = screen_w / REF_W
    left, top, right, bottom = box
    w, h = (right - left) / k, (bottom - top) / k
    if w < MIN_W or not MIN_H <= h <= MAX_H:
        return None
    mid = (top + bottom) // 2

    def at(x: tuple[int, int], y0: int, y1: int):
        return (left + x[0] * k, y0, left + x[1] * k, y1)

    pad = round(4 * k)
    layout = {"home": at(CODE_X, top + pad, mid), "hs": at(NUM_X, top + pad, mid),
              "away": at(CODE_X, mid, bottom - pad), "as": at(NUM_X, mid, bottom - pad)}
    layout = {n: tuple(round(v) for v in b) for n, b in layout.items()}
    line = compose(corner, layout, screen_size=(REF_W, 1080))   # boxes already in pixels
    if line is None:
        return None
    m = _LINE.match(" ".join(ocr.read_text(line, scale=1).split()))
    if not m:
        return None
    home, hs, as_, away = m.groups()
    home, away = home.upper().translate(_LETTER_FIX), away.upper().translate(_LETTER_FIX)
    if not (home.isalpha() and away.isalpha()):          # same code twice = a mirror match
        return None
    try:
        hp, ap = int(hs.translate(_DIGIT_FIX)), int(as_.translate(_DIGIT_FIX))
    except ValueError:
        return None
    if hp > 30 or ap > 30:
        return None
    return Pens(home, away, hp, ap)
