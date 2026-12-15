"""The goal banner: after every goal FC 26 shows a big white bar low on the
screen, e.g. "FC BARCELONA [crest] 2 LALIGA 1 [crest] REAL MADRID",
"TOT [crest] 3 [FC] 0 [crest] BVB" or "ENG [crest] 0 [ball] 1 [crest] MEX".

Two uses: its team names are the fallback when no menu was seen before kickoff
(e.g. the La Liga scoreboard shows badges, not codes), and its score registers
the goal (the scoreboard is hidden while it shows). Names come from the outer
thirds of the bar; the score digits are cut out and read like the MATCH RESULTS
score (results.digit_pair), since Windows OCR misses lone digits.

Cost: a cheap brightness check of the area (~2 ms); OCR (~40 ms) only when a
banner-shaped white bar is there. The engine only looks while a match is
missing its team names.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Callable

import numpy as np
from PIL import Image

from . import ocr

BOX = (0.20, 0.76, 0.80, 0.94)          # where banners appear (fractions of the screen)
_WORD = re.compile(r"^[A-Z][A-Z&'.-]+$")  # one word of a team name: capitals only
_CREST = re.compile(r"^(?:[A-Z]\.){2,}$|^[A-Z]\.[A-Z]{1,3}\.?$")   # crest lettering read as a word: "L.F.C.", "L.EC."
_SKIP = {"LALIGA", "LIVE"}              # competition logos printed in the middle


@dataclass(frozen=True)
class Banner:
    home: str | None                   # team names (None if unreadable)
    away: str | None
    score: tuple[int, int] | None      # (home, away) goals shown on the banner
    pen: bool = field(default=False, compare=False)   # scorer card says "(P)": a penalty goal
    scorer: str | None = field(default=None, compare=False)   # scorer's name from the card ("SALAH")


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
    words = [w for w in text.split() if not _CREST.match(w.upper())]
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


def _near_logo(digits: list, W: int, tall: int) -> list:
    """Keep the digits that sit in a tight chain beside the middle logo. A crest that
    lands in the score zone (the scorer photo can push it there) is far from them."""
    cx = lambda c: (c[1] + c[3]) / 2
    out = []
    for side, rev in (([c for c in digits if cx(c) < W / 2], True),
                      ([c for c in digits if cx(c) >= W / 2], False)):
        chain = []
        for c in sorted(side, key=cx, reverse=rev):          # nearest the middle first
            if chain and abs(cx(c) - cx(chain[-1])) > 1.5 * tall:
                break
            chain.append(c)
        out += chain
    return out


def read_score(strip: Image.Image) -> tuple[int, int] | None:
    """The two goal counts: dark digits on white either side of the middle logo.
    Lone digits don't OCR, so the line is rebuilt like the scoreboard's, with the
    team-name letters around them ("TOT 3 0 BVB"), crests and logos left out."""
    from .layouts import GAP, TEXT_H, _components, _DIGIT_FIX, _respace
    g = strip.convert("L")
    k = 120 / g.height
    g = g.resize((max(1, round(g.width * k)), 120), Image.Resampling.LANCZOS)
    a = np.asarray(g, dtype=np.uint8)
    H, W = a.shape
    digits, letters = [], []
    for c in _components(a < 90):
        t, l, b, r, area = c[:5]
        h, w, cx = b - t + 1, r - l + 1, (l + r) / 2
        if t == 0 or b == H - 1 or area < 50 or not 0.2 * h <= w <= 1.3 * h:
            continue                         # crest backgrounds, separators, specks
        if 0.30 * W < cx < 0.70 * W and not 0.45 * W < cx < 0.55 * W and h >= 0.3 * H:
            digits.append(c)                 # score area, not the middle logo
        elif (cx < 0.21 * W or cx > 0.79 * W) and 0.18 * H <= h <= 0.45 * H:
            letters.append(c)                # team name letters (crests sit further in)
    if not digits:
        return None
    digits = _near_logo(digits, W, 0.5 * H)           # a crest in the score zone is not a digit
    if not digits:
        return None
    tall = max(c[2] - c[0] + 1 for c in digits)
    digits = [c for c in digits if c[2] - c[0] + 1 >= 0.8 * tall]
    if letters:                              # the name line: letters of similar height only
        lh = max(c[2] - c[0] + 1 for c in letters)
        letters = [c for c in letters if c[2] - c[0] + 1 >= 0.7 * lh]
    groups = [[c for c in letters if (c[1] + c[3]) / 2 < W / 2],
              [c for c in digits if (c[1] + c[3]) / 2 < W / 2],
              [c for c in digits if (c[1] + c[3]) / 2 > W / 2],
              [c for c in letters if (c[1] + c[3]) / 2 > W / 2]]
    n_left, n_right = len(groups[1]), len(groups[2])
    if not (1 <= n_left <= 2 and 1 <= n_right <= 2):
        return None
    parts = []
    for grp in groups:
        if not grp:
            continue
        crop = Image.fromarray(_respace(grp, a.shape))
        parts.append(crop.resize((max(1, round(crop.width * TEXT_H / crop.height)), TEXT_H)))
    line = Image.new("L", (sum(p.width for p in parts) + GAP * (len(parts) + 1), TEXT_H * 2), 255)
    x = GAP
    for p in parts:
        line.paste(p, (x, TEXT_H // 2))
        x += p.width + GAP
    num = r"[0-9OoDQIlL|SZsBG]"
    for scale in (1, 2, 3):
        words = ocr.read_text(line, scale=scale).split()
        nums = [w for w in words if re.fullmatch(num + "{1,2}", w)]
        if len(nums) < 2:                    # gap lost: "30" -> split by the digit counts
            whole = [w for w in words if re.fullmatch(num + "{%d}" % (n_left + n_right), w)]
            if whole:
                nums = [whole[0][:n_left], whole[0][n_left:]]
        if len(nums) >= 2:
            pair = nums[-2:] if not groups[3] else nums[:2]
            if (len(pair[0]), len(pair[1])) != (n_left, n_right):
                continue
            try:
                hg, ag = (int(v.translate(_DIGIT_FIX)) for v in pair)
            except ValueError:
                continue
            if hg <= 30 and ag <= 30:
                return hg, ag
    return None


def _side_name(part: Image.Image, from_end: bool) -> str | None:
    for scale in (1, 2):
        name = _name(ocr.read_text(part, scale=scale), from_end)
        if name:
            return name
    return None


def find(img: Image.Image) -> Image.Image | None:
    """`img` is the BOX area of the screen -> the banner's white bar, or None."""
    g = np.asarray(img.convert("L"))
    W = round(img.width / (BOX[2] - BOX[0]))
    H = round(img.height / (BOX[3] - BOX[1]))
    band = _band(g, H, W)
    if band is None:
        return None
    x0, y0, x1, y1 = band
    return img.crop((x0, y0, x1 + 1, y1 + 1))


def read_names(strip: Image.Image) -> tuple[str, str] | None:
    w = strip.width
    left = _side_name(strip.crop((0, 0, int(w * 0.36), strip.height)), from_end=False)
    right = _side_name(strip.crop((int(w * 0.64), 0, w, strip.height)), from_end=True)
    return (pretty(left), pretty(right)) if left and right else None


def read_image(img: Image.Image, names: bool = True) -> Banner | None:
    """`img` is the BOX area of the screen. `names=False` skips the name OCR
    (only the score is wanted)."""
    strip = find(img)
    if strip is None:
        return None
    nm = read_names(strip) if names else None
    score = read_score(strip)
    if nm is None and score is None:
        return None
    return Banner(nm[0] if nm else None, nm[1] if nm else None, score)


# -- Premier League broadcast banner ------------------------------------------
# In Premier League matches the goal banner is not a white bar: it is two coloured
# bars (each team's colour) with the club crests outside, the white score either
# side of the purple lion, and the scorer in a small card underneath:
#     [crest]  Man Utd   1 [lion] 3   Liverpool  [crest]
# Boxes in 1920x1080 pixels.
PL_BOX = (800, 805, 1130, 928)        # lion + both scores
PL_LION = (915, 815, 1010, 920)       # the purple lion, always centred
PL_MIN_LION = 0.10                    # share of purple pixels in PL_LION that says "banner"


def read_pl_image(img: Image.Image, scale: float) -> Banner | None:
    """`img` is PL_BOX of the screen (scale = screen width / 1920) -> the banner's
    score, or None when the PL goal banner is not showing."""
    from .layouts import _components
    from .results import digit_pair
    a = np.asarray(img.convert("RGB")).astype(int)
    ox, oy = PL_BOX[0] * scale, PL_BOX[1] * scale
    l, t, r, b = (round(PL_LION[0] * scale - ox), round(PL_LION[1] * scale - oy),
                  round(PL_LION[2] * scale - ox), round(PL_LION[3] * scale - oy))
    lion = a[t:b, l:r]
    R, G, B = lion[..., 0], lion[..., 1], lion[..., 2]
    purple = (R > 35) & (R < 125) & (G < 50) & (B > 55) & (B < 155) & (B > R)
    if purple.mean() < PL_MIN_LION:
        return None
    white = a.min(axis=2) > 225
    comps = [c for c in _components(white) if c[4] > 150 * scale * scale]
    if not comps:
        return None
    tall = [c for c in comps if 0.6 * (b - t) * 0.9 <= c[2] - c[0] + 1 <= (b - t)
            and c[3] - c[1] + 1 <= 0.9 * (b - t)]
    cx = lambda c: (c[1] + c[3]) / 2
    left = sorted((c for c in tall if cx(c) < l), key=cx)[-2:]
    right = sorted((c for c in tall if cx(c) > r), key=cx)[:2]
    if not left or not right:
        return None
    score = digit_pair(left, right, white.shape)
    return Banner(None, None, score) if score else None


PL_NAMES = ((440, 845, 860, 910), (1070, 845, 1500, 910))   # home / away name on the bars


def _pl_name(img: Image.Image) -> str | None:
    """White name on a coloured bar -> black on white, then OCR."""
    m = np.asarray(img.convert("RGB")).min(axis=2) > 225
    clean = Image.fromarray(np.where(m, 0, 255).astype("uint8"))
    for scale in (1, 2):
        txt = ocr.read_text(clean, scale=scale).strip()
        if len(txt.replace(" ", "")) >= 3:
            return txt
    return None


PL_CARD = (500, 905, 1450, 965)          # the scorer card under the bar: "SALAH (P) 51'"
_PEN = re.compile(r"\(\s*P\s*\)|\(P", re.I)


_CARD_NAME = re.compile(r"^\s*([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'.\- ]*?)\s*(?:\(|\d)")


def _pl_card(img: Image.Image) -> tuple[bool, str | None]:
    """The scorer card reads "SALAH (P) 51'": (is it a penalty, the scorer's name)."""
    pen, name = False, None
    for scale in (1, 2):
        text = ocr.read_text(img, scale=scale)
        pen = pen or _PEN.search(text) is not None
        m = _CARD_NAME.match(text)
        if m and len(m.group(1).strip()) >= 3 and name is None:
            name = m.group(1).strip().title()
    return pen, name


def read_pl(grab: Callable, size: tuple[int, int], names: bool = False) -> Banner | None:
    w, h = size
    sx = w / 1920
    box = tuple(round(v * sx) for v in PL_BOX)
    b = read_pl_image(grab(box), sx)
    if b is None:
        return None
    pen, scorer = _pl_card(grab(tuple(round(v * sx) for v in PL_CARD)))
    home = away = None
    if names:
        home, away = (_pl_name(grab(tuple(round(v * sx) for v in nb))) for nb in PL_NAMES)
        if not (home and away):
            home = away = None
    return Banner(home, away, b.score, pen, scorer)


def read(grab: Callable, size: tuple[int, int], names: bool = True) -> Banner | None:
    w, h = size
    box = (int(w * BOX[0]), int(h * BOX[1]), int(w * BOX[2]), int(h * BOX[3]))
    return read_image(grab(box), names) or read_pl(grab, size, names)
