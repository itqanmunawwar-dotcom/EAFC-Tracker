"""The penalty kick view.

For a penalty FC 26 cuts to a head-on camera behind the kicker: the whole goal
(two white posts and a crossbar) is centred in the upper middle of the screen and
a small white oval, the penalty spot, sits below it in the middle. Open play never
shows the goal like this, so posts + crossbar + spot together mean "a penalty is
being taken".

This only says a penalty happened. Whether it scored comes from the goal banner
that follows (engine.py): a banner within a few seconds = scored, none = missed
or saved. Cheap: a small crop and some numpy, no OCR.

Coordinates are for a 1920x1080 screen and are scaled to the real size.
"""
from __future__ import annotations

from typing import Callable

import numpy as np
from PIL import Image

REF_W = 1920
BOX = (520, 280, 1400, 800)          # the crop we look at (1920x1080 pixels)
WHITE = 200                          # white paint: the darkest channel is above this
POST_Y = (320, 500)                  # rows where the posts show
POST_GAP = (600, 780)                # distance between the posts
CENTRE = (900, 1020)                 # the goal's middle sits here
BAR_Y = (290, 325)                   # rows where the crossbar shows
SPOT_Y = (690, 800)                  # rows where the penalty spot shows
SPOT_W = (20, 70)
SPOT_H = (4, 18)


def _clusters(idx: np.ndarray) -> list[tuple[int, int]]:
    out, start, prev = [], None, None
    for i in idx.tolist():
        if start is None:
            start = prev = i
        elif i <= prev + 2:
            prev = i
        else:
            out.append((start, prev))
            start = prev = i
    if start is not None:
        out.append((start, prev))
    return out


def is_penalty_view(img: Image.Image, scale: float) -> bool:
    """`img` is BOX of the screen at `scale` (= screen width / 1920)."""
    ox, oy = BOX[0] * scale, BOX[1] * scale
    white = np.asarray(img.convert("RGB")).min(axis=2) > WHITE

    def X(v):                                  # reference px -> crop px
        return round(v * scale - ox)

    def Y(v):
        return round(v * scale - oy)

    # two posts: tall, thin white columns
    posts = white[Y(POST_Y[0]):Y(POST_Y[1])].mean(axis=0)
    cols = [c for c in _clusters(np.nonzero(posts > 0.6)[0]) if c[1] - c[0] <= 12 * scale]
    left = right = None
    for a in cols:
        for b in cols:
            gap = ((b[0] + b[1]) / 2 - (a[0] + a[1]) / 2) / scale
            mid = ((a[0] + a[1] + b[0] + b[1]) / 4 + ox) / scale
            if POST_GAP[0] <= gap <= POST_GAP[1] and CENTRE[0] <= mid <= CENTRE[1]:
                left, right = a, b
    if left is None:
        return False
    # crossbar: a white row joining the posts
    inner = white[Y(BAR_Y[0]):Y(BAR_Y[1]), left[1] + 2:right[0] - 1]
    if inner.size == 0 or not (inner.mean(axis=1) > 0.9).any():
        return False
    # penalty spot: one small white oval below the goal, in the middle
    sub = white[Y(SPOT_Y[0]):Y(SPOT_Y[1]), X(CENTRE[0]):X(CENTRE[1])]
    ys, xs = np.nonzero(sub)
    if len(ys) < 20:
        return False
    w, h = (xs.max() - xs.min() + 1) / scale, (ys.max() - ys.min() + 1) / scale
    return SPOT_W[0] <= w <= SPOT_W[1] and SPOT_H[0] <= h <= SPOT_H[1]


def read(grab: Callable, size: tuple[int, int]) -> bool:
    sx = size[0] / REF_W
    box = tuple(round(v * sx) for v in BOX)
    return is_penalty_view(grab(box), sx)
