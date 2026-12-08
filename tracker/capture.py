"""Grab parts of the primary screen.

Uses mss (a plain Windows screen copy, no hooks into the game). The game must
run in *borderless windowed* mode, or the capture may come back black.
mss objects are per-thread: create the Grabber in the thread that uses it.
"""
from __future__ import annotations

import mss
from PIL import Image

Region = tuple[int, int, int, int]  # left, top, right, bottom (pixels on the primary screen)


class Grabber:
    def __init__(self):
        self._sct = getattr(mss, "MSS", None) and mss.MSS() or mss.mss()
        mon = self._sct.monitors[1]                  # primary monitor
        self._origin = (mon["left"], mon["top"])
        self.size: tuple[int, int] = (mon["width"], mon["height"])

    def grab(self, region: Region | None = None) -> Image.Image:
        l, t, r, b = region or (0, 0, *self.size)
        ox, oy = self._origin
        shot = self._sct.grab({"left": ox + l, "top": oy + t, "width": r - l, "height": b - t})
        return Image.frombytes("RGB", shot.size, shot.bgra, "raw", "BGRX")
