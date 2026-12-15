"""The MATCH RESULTS screen FC 26 shows when a match is over.

    MATCH RESULTS
    Classic Match
    [crest]   6-2   [crest]

It only appears at the real end (after extra time and penalties too), so it's
the surest full-time signal, and its score is the final one. Checked only while
the scoreboard is hidden during a match, or shortly after one ended: the title
OCR is ~10 ms; the score is read only when the title matches.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Callable

import numpy as np
from PIL import Image, ImageDraw, ImageFont

from . import ocr
from .layouts import GAP, TEXT_H, _components, _DIGIT_FIX, _respace

TITLE = (0.30, 0.04, 0.70, 0.17)       # "MATCH RESULTS" (fractions of the screen)
SCORE = (0.36, 0.39, 0.64, 0.59)       # the big "6-2"
_TITLE_RE = re.compile(r"MATCH\s*RESULT", re.I)


@dataclass(frozen=True)
class Final:
    """The MATCH RESULTS screen is showing; `score` is (home, away) if it read."""
    score: tuple[int, int] | None


def _box(f, size):
    w, h = size
    return (round(f[0] * w), round(f[1] * h), round(f[2] * w), round(f[3] * h))


def is_results(title_img: Image.Image) -> bool:
    return bool(_TITLE_RE.search(ocr.read_text(title_img, scale=1)))


def read_score(img: Image.Image) -> tuple[int, int] | None:
    """`img` is the SCORE area. Splits the big white digits at the dash and OCRs
    "6 2" as a clean line (Windows OCR can't read the huge digits directly)."""
    g = img.convert("L")
    k = 120 / g.height                     # digits ~70 px tall after this
    g = g.resize((max(1, round(g.width * k)), 120), Image.Resampling.LANCZOS)
    a = np.asarray(g, dtype=np.uint8)
    comps = [c for c in _components(a > 200) if c[4] >= 30]
    if not comps:
        return None
    tall_h = max(c[2] - c[0] + 1 for c in comps)
    digits = [c for c in comps if c[2] - c[0] + 1 >= 0.7 * tall_h]
    dashes = [c for c in comps if c[2] - c[0] + 1 < 0.4 * tall_h and (c[3] - c[1]) > 1.5 * (c[2] - c[0])
              and digits and min(d[0] for d in digits) < (c[0] + c[2]) / 2 < max(d[2] for d in digits)]
    if tall_h < 30 or not dashes or len(digits) < 2:
        return None
    dash_x = (dashes[0][1] + dashes[0][3]) / 2
    left = [d for d in digits if d[3] < dash_x]
    right = [d for d in digits if d[1] > dash_x]
    return digit_pair(left, right, a.shape)


_CTX_FONT = None


def _ctx_font():
    global _CTX_FONT
    if _CTX_FONT is None:
        for name in ("arialbd.ttf", "segoeuib.ttf", "arial.ttf", "DejaVuSans-Bold.ttf"):
            try:
                _CTX_FONT = ImageFont.truetype(name, TEXT_H)
                break
            except OSError:
                continue
        else:
            _CTX_FONT = ImageFont.load_default()
    return _CTX_FONT


def _with_context(line: Image.Image) -> Image.Image:
    """Windows OCR returns nothing for a line of lone digits ("1 4"), but reads them
    fine next to words: "HOM 1 4 AWY". Add those words around the digits."""
    font = _ctx_font()
    def word(txt):
        im = Image.new("L", (int(font.getlength(txt)) + GAP, line.height), 255)
        ImageDraw.Draw(im).text((GAP // 2, line.height // 2 - TEXT_H // 2 - 6), txt, font=font, fill=0)
        return im
    a, b = word("HOM"), word("AWY")
    out = Image.new("L", (a.width + line.width + b.width, line.height), 255)
    out.paste(a, (0, 0))
    out.paste(line, (a.width, 0))
    out.paste(b, (a.width + line.width, 0))
    return out


def digit_pair(left: list, right: list, shape: tuple[int, int]) -> tuple[int, int] | None:
    """OCR two numbers from their digit blobs (1-2 per side) as a clean line.
    Also used for the goal banner's score."""
    if not (1 <= len(left) <= 2 and 1 <= len(right) <= 2):
        return None
    parts = []
    for side in (left, right):
        crop = Image.fromarray(_respace(side, shape))
        parts.append(crop.resize((max(1, round(crop.width * TEXT_H / crop.height)), TEXT_H)))
    line = Image.new("L", (sum(p.width for p in parts) + GAP * 3, TEXT_H * 2), 255)
    x = GAP
    for p in parts:
        line.paste(p, (x, TEXT_H // 2))
        x += p.width + GAP
    # Windows OCR often returns nothing for a short line of lone digits; a 3x
    # upscale usually works, and the gap may be lost ("62"): the digit count per
    # side is known from the blobs, so split by the counts.
    n_left, n_right = len(left), len(right)
    m = None
    framed = _with_context(line)
    for scale, img in ((1, framed), (2, framed), (3, line), (4, line), (2, line)):
        words = [w for w in ocr.read_text(img, scale=scale).split() if w.upper() not in ("HOM", "AWY")]
        text = "".join(words)
        if re.fullmatch(r"[0-9OoDQIlL|SZsBG]+", text or "-") and len(text) == n_left + n_right:
            m = (text[:n_left], text[n_left:])
            break
    if not m:
        return None
    try:
        hg, ag = (int(v.translate(_DIGIT_FIX)) for v in m)
    except ValueError:
        return None
    return (hg, ag) if hg <= 30 and ag <= 30 else None


def read_image(screen: Image.Image) -> Final | None:
    """Whole screen -> the final score if this is the MATCH RESULTS screen."""
    if not is_results(screen.crop(_box(TITLE, screen.size))):
        return None
    return Final(read_score(screen.crop(_box(SCORE, screen.size))))


def read(grab: Callable, size: tuple[int, int]) -> Final | None:
    if not is_results(grab(_box(TITLE, size))):
        return None
    return Final(read_score(grab(_box(SCORE, size))))
