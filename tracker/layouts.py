"""Scoreboard layouts and the field-by-field reader.

FC 26 draws a different scoreboard per competition (Premier League, Champions
League, La Liga, ...): fields sit in different places, some have no team codes,
and the PL lion logo sits between the scores. Reading the whole corner at once
gives garbage, so each layout lists where its fields are. We crop each field,
clean it (fix light/dark polarity, strip edge clutter, trim, equalise text
height), paste the fields side by side into one clean line like
"BRE 0 1 CHE 41:29" and OCR that once (~10 ms).

Coordinates are for a 1920x1080 screen and are scaled to the real size.
To support another competition, add an entry (tools/calibrate.py helps
measure boxes).
"""
from __future__ import annotations

import re

import numpy as np
from PIL import Image, ImageFilter
from scipy import ndimage

from . import ocr
from .scoreboard import Reading, _DIGIT_FIX, _LETTER_FIX

REF_W, REF_H = 1920, 1080
TEXT_H = 40          # every field is scaled so its text is this tall
GAP = 36             # white gap between fields in the composite line

Box = tuple[int, int, int, int]

# Field names: home / away (team codes, optional), hs / as (goals), clock.
LAYOUTS: dict[str, dict[str, Box]] = {
    "premier_league": {"home": (98, 82, 228, 126), "hs": (230, 78, 268, 128),
                       "as": (310, 78, 378, 128), "away": (380, 82, 484, 126),
                       "clock": (222, 127, 348, 153)},
    "champions_league": {"home": (296, 64, 404, 108), "hs": (408, 64, 462, 108),
                         "as": (462, 64, 520, 108), "away": (526, 64, 636, 108),
                         "clock": (146, 64, 276, 108)},
    # Generic Kick Off / Classic Match board (cross-league games): FC badge, then
    # TOT [crest] 1 / BVB [crest] 0 stacked, clock in a black bar underneath.
    "kickoff": {"home": (160, 62, 222, 84), "hs": (254, 62, 290, 84),
                "away": (160, 85, 222, 106), "as": (254, 85, 290, 106),
                "clock": (160, 112, 250, 134)},
    # La Liga shows club badges, not team codes: teams come from the player popup.
    "la_liga": {"hs": (218, 54, 268, 100), "as": (218, 104, 268, 150),
                "clock": (84, 104, 164, 150)},
    # ...and in added time the clock shrinks into the top band, "+3" in a black strip below.
    "la_liga_added_time": {"hs": (218, 54, 268, 100), "as": (218, 104, 268, 150),
                           "clock": (84, 104, 164, 128)},
}
ORDER = ("home", "hs", "as", "away", "clock")
THIN_STEPS = (40, 30, 55)   # retries when blurry digits don't read (see _candidates)
NO_TEAM = "?"
# Every layout's boxes fit inside this top-left part of the screen (fractions of
# width/height), so the live app only grabs this corner each second.
CORNER = (0.45, 0.20)


def _scale(box: Box, size: tuple[int, int]) -> Box:
    sx, sy = size[0] / REF_W, size[1] / REF_H
    l, t, r, b = box
    return (round(l * sx), round(t * sy), round(r * sx), round(b * sy))


def _otsu(a: np.ndarray) -> int:
    hist = np.bincount(a.ravel(), minlength=256).astype(float)
    total = a.size
    sum_all = np.dot(np.arange(256), hist)
    w0 = sum0 = 0.0
    best_t, best_var = 128, -1.0
    for t in range(256):
        w0 += hist[t]
        if w0 == 0 or w0 == total:
            continue
        sum0 += t * hist[t]
        m0, m1 = sum0 / w0, (sum_all - sum0) / (total - w0)
        var = w0 * (total - w0) * (m0 - m1) ** 2
        if var > best_var:
            best_t, best_var = t, var
    return best_t


_EIGHT = np.ones((3, 3), dtype=bool)


def _components(ink: np.ndarray) -> list[tuple[int, int, int, int, int, list]]:
    """Connected ink blobs (8-connected): (top, left, bottom, right, area, pixels)."""
    labels, n = ndimage.label(ink, structure=_EIGHT)
    out = []
    for i, sl in enumerate(ndimage.find_objects(labels), start=1):
        if sl is None:
            continue
        ys, xs = np.nonzero(labels[sl] == i)
        ys = ys + sl[0].start
        xs = xs + sl[1].start
        out.append((sl[0].start, sl[1].start, sl[0].stop - 1, sl[1].stop - 1, len(ys),
                    list(zip(ys.tolist(), xs.tolist()))))
    return out


def _text_blobs(ink: np.ndarray) -> list:
    """Keep the blobs that look like one line of characters."""
    h, w = ink.shape
    comps = [c for c in _components(ink)
             if c[0] > 0 and c[1] > 0 and c[2] < h - 1 and c[3] < w - 1]  # not touching edge
    if not comps:
        return []
    heights = [c[2] - c[0] + 1 for c in comps]
    tall_h = max(heights)
    if tall_h < h * 0.3:
        return []
    tall = [c for c, hh in zip(comps, heights) if hh >= 0.6 * tall_h]
    band_t = min(c[0] for c in tall) - 2
    band_b = max(c[2] for c in tall) + 2
    min_area = 0.02 * max(c[4] for c in tall)
    keep = []
    for c in comps:
        ch, cw = c[2] - c[0] + 1, c[3] - c[1] + 1
        fill = c[4] / (ch * cw)
        if c[0] < band_t or c[2] > band_b or c[4] < min_area:
            continue                      # outside the text band (logo bits) or a speck
        if ch >= 0.6 * tall_h and (fill > 0.9 and cw < 0.12 * ch or fill > 0.75 and cw > 1.6 * ch):
            continue                      # thin separator bar or solid plate, not a character
                                          # (a bold "B" is ~square and dense: keep it)
        keep.append(c)
    return keep


def _open(ink: np.ndarray) -> np.ndarray:
    """Erode then dilate (3x3): erases thin lines such as the PL lion's outline."""
    p = np.pad(ink, 1)
    h, w = ink.shape
    shifts = [p[dy:dy + h, dx:dx + w] for dy in range(3) for dx in range(3)]
    er = np.logical_and.reduce(shifts)
    p = np.pad(er, 1)
    return np.logical_or.reduce([p[dy:dy + h, dx:dx + w] for dy in range(3) for dx in range(3)])


# Expected number of full-height characters per field kind.
EXPECTED = {"team": (2, 4), "score": (1, 2), "clock": (4, 5)}


def _n_chars(blobs: list) -> int:
    if not blobs:
        return 0
    tall_h = max(c[2] - c[0] + 1 for c in blobs)
    return sum(1 for c in blobs if c[2] - c[0] + 1 >= 0.6 * tall_h)


def _candidates(a: np.ndarray, thin: int = 0):
    """Ways to binarise a field: (plain ones), then (thin-line-erased fallbacks).
    `thin` moves the threshold this far towards the text colour: blurry video fills
    in the holes of bold digits ("0" -> blob) at the usual threshold."""
    t = _otsu(a)
    light, dark = a > t + thin, a <= t - thin
    hi = a >= max(t, 200)                 # only near-white text (white digits on light grey)
    return [light, dark, hi], [_open(light), _open(hi), _open(dark)]


def _pick(cands: list[np.ndarray], lo: int, hi: int) -> tuple[list, tuple]:
    """Choose the binarisation that looks most like the expected text.

    1. character count within the expected range;
    2. full text height (within 10% of the tallest option): the hole inside a
       "0" is shorter than the "0", so it can't win;
    3. most ink: an intact "0" beats one that broke into "( )", "13" beats "1".
    """
    options = []
    for ink in cands:
        cand = _text_blobs(ink)
        n = _n_chars(cand)
        if not cand or n > hi:
            continue
        height = max(c[2] for c in cand) - min(c[0] for c in cand)
        area = sum(c[4] for c in cand)
        options.append((lo <= n, height, area, cand))
    if not options:
        return [], (0, 0)
    in_range = any(o[0] for o in options)
    options = [o for o in options if o[0] == in_range]
    tallest = max(o[1] for o in options)
    best = max((o for o in options if o[1] >= 0.9 * tallest), key=lambda o: o[2])
    return best[3], (int(in_range), best[1])


def _split_wide(blobs: list, ratio: float = 1.05) -> list:
    """Digits are narrower than tall: cut a too-wide blob (two touching digits,
    like "86" in the PL clock) at its thinnest column."""
    out = []
    for c in blobs:
        t, l, b, r, area, pix = c
        h, w = b - t + 1, r - l + 1
        if w <= ratio * h:
            out.append(c)
            continue
        cols = np.zeros(w, dtype=int)
        for _, x in pix:
            cols[x - l] += 1
        lo, hi = int(w * 0.3), int(w * 0.7)
        cut = l + lo + int(np.argmin(cols[lo:hi + 1]))
        for side in ([p for p in pix if p[1] < cut], [p for p in pix if p[1] >= cut]):
            if side:
                ys, xs = zip(*side)
                out.append((min(ys), min(xs), max(ys), max(xs), len(side), side))
    return out


def _respace(blobs: list, shape: tuple[int, int]) -> np.ndarray:
    """Redraw the characters with even gaps: OCR misreads tightly packed bold digits."""
    groups: list[list] = []
    for c in sorted(blobs, key=lambda c: c[1]):
        if groups and c[1] <= max(g[3] for g in groups[-1]):   # overlaps in x (colon dots, accents)
            groups[-1].append(c)
        else:
            groups.append([c])
    t = min(c[0] for c in blobs)
    b = max(c[2] for c in blobs) + 1
    gap = max(2, (b - t) // 4)
    widths = [max(c[3] for c in g) - min(c[1] for c in g) + 1 for g in groups]
    out = np.full((b - t, sum(widths) + gap * (len(groups) - 1)), 255, dtype=np.uint8)
    x = 0
    for g, w in zip(groups, widths):
        l = min(c[1] for c in g)
        for *_, pix in g:
            ys, xs = zip(*pix)
            out[[y - t for y in ys], [xx - l + x for xx in xs]] = 0
        x += w + gap
    return out


def clean_field(img: Image.Image, kind: str = "team", thin: int = 0) -> Image.Image | None:
    """Crop of one field -> black text on white, trimmed, TEXT_H tall. None if empty."""
    g = img.convert("L")
    target = 96 if thin else 48
    if g.height < target:                 # binarise small text only after a smooth upscale
        k = target / g.height
        g = g.resize((round(g.width * k), target), Image.Resampling.LANCZOS)
    a = np.asarray(g, dtype=np.uint8)
    lo, hi = EXPECTED[kind]
    plain, opened = _candidates(a, thin)
    blobs, best = _pick(plain, lo, hi)
    if best[0] == 0:                      # nothing plausible: try erasing thin lines (PL lion)
        blobs2, best2 = _pick(opened, lo, hi)
        if best2 > best:
            blobs = blobs2
    if not blobs:
        return None
    if kind != "team":
        # a bold single score "0" is ~1.2x as wide as tall; clock digits touch ("86")
        blobs = _split_wide(blobs, 1.35 if kind == "score" else 1.25)
    crop = Image.fromarray(_respace(blobs, a.shape))
    nw = max(1, round(crop.width * TEXT_H / crop.height))
    return crop.resize((nw, TEXT_H), Image.Resampling.LANCZOS)


def compose(frame: Image.Image, layout: dict[str, Box],
            cache: dict | None = None,
            screen_size: tuple[int, int] | None = None,
            thin: int = 0) -> Image.Image | None:
    """Build the clean one-line scoreboard. `cache` (any dict, kept between calls)
    skips re-cleaning fields whose pixels haven't changed: team codes and scores
    stay the same for minutes, so usually only the clock is processed.

    `frame` may be just the top-left corner of the screen (it must start at 0,0);
    pass the real `screen_size` then, since boxes scale with the full screen.
    `thin` (see _candidates) applies to the score and clock digits only."""
    size = screen_size or frame.size
    parts = []
    for name in ORDER:
        if name not in layout:
            continue
        kind = "team" if name in ("home", "away") else "score" if name in ("hs", "as") else "clock"
        crop = frame.crop(_scale(layout[name], size))
        cut = thin if kind != "team" else 0
        if cache is not None:
            key = (id(layout), name, cut)
            g = np.asarray(crop.convert("L"), dtype=np.int16)
            hit = cache.get(key)
            if hit is not None and hit[0].shape == g.shape and np.abs(hit[0] - g).mean() < 4:
                f = hit[1]
            else:
                f = clean_field(crop, kind, cut)
                cache[key] = (g, f)
        else:
            f = clean_field(crop, kind, cut)
        if f is None:
            return None                       # a field is blank: no scoreboard here
        parts.append(f)
    width = sum(p.width for p in parts) + GAP * (len(parts) + 1)
    line = Image.new("L", (width, TEXT_H * 2), 255)
    x = GAP
    for p in parts:
        line.paste(p, (x, TEXT_H // 2))
        x += p.width + GAP
    return line


_NUM = r"([0-9OoDQIlL|SZzaBsG]{1,2})"            # heavy fonts read "2" as "a"
_CLOCK = r"([0-9OoDQIilL|SsZzaG]{1,3})\s*(?:\W?[:.;,]|t)\s*([0-9OoDQIilL|SsZzaG]{2})"   # "93:os" = 93:05, "aa:oa" = 22:02
_TEAM = r"([A-Za-z0-9]{2,4})"


def _head_ok(text: str, has_teams: bool) -> bool:
    """Is this line worth a second try? With team codes: the codes read (the digits
    may not: a blurry "2" reads as "a"). Without: the two scores read."""
    text = " ".join(text.split())
    head = rf"^{_TEAM}\s+\S+\s+\S+\s+{_TEAM}\s" if has_teams else rf"^{_NUM}\s+{_NUM}\s"
    return re.match(head, text + " ") is not None


def parse_clock_only(text: str) -> Reading | None:
    """The clock at the end of a line whose other fields didn't read ("1 0 aeR 18:17").
    Score -1 = unknown (the score comes from the goal banner)."""
    text = " ".join(text.split())
    text = re.sub(r"(?<= )([0-9OoIlS|za]{2})[8B]([0-9OoIlS|za]{2})$", r"\1:\2", text)
    m = re.search(rf"(?:^|\s){_CLOCK}$", text)
    if not m or len(text.split()) < 3:
        return None
    try:
        mins, secs = int(m.group(1).translate(_DIGIT_FIX)), int(m.group(2).translate(_DIGIT_FIX))
    except ValueError:
        return None
    if secs >= 60 or mins > 130:
        return None
    return Reading(NO_TEAM, NO_TEAM, -1, -1, mins + secs / 60.0)


def parse_line(text: str, has_teams: bool) -> Reading | None:
    """Parse the composite line. Fields are in a known order, so this is strict.

    If only the clock is unreadable, the reading still comes back with
    minute=None: the match tracker uses it for the score but not for timing.
    """
    text = " ".join(text.split())
    head = rf"^{_TEAM}\s+{_NUM}\s+{_NUM}\s+{_TEAM}" if has_teams else rf"^{_NUM}\s+{_NUM}"
    text = re.sub(r"(?<= )([0-9OoIlS|za]{2})[8B]([0-9OoIlS|za]{2})$", r"\1:\2", text)   # colon read as 8: 27831
    m = re.match(head + rf"\s+{_CLOCK}$", text)
    if m:
        g = list(m.groups())
    elif has_teams and (m := re.match(rf"^{_NUM}\s+{_NUM}\s+{_TEAM}\s+{_CLOCK}$", text)):
        # Home code not read (heavy fonts like the international board drop "ARG"),
        # but score and clock are: still a reading. Codes don't name the teams (Match
        # Preview does) and don't decide anything mid-match.
        g = [NO_TEAM] + list(m.groups())
    elif has_teams and (m := re.match(rf"^{_TEAM}\s+{_NUM}\s+{_NUM}\s+{_CLOCK}$", text)):
        g = list(m.groups()[:3]) + [NO_TEAM] + list(m.groups()[3:])          # away code not read
    else:
        m = re.match(head + r"(?:\s+\S+)?$", text) if has_teams else None
        if not m:                          # without team codes a lone pair of digits is too weak
            return None
        g = list(m.groups()) + [None, None]
    if has_teams:
        home, hs, as_, away, mm, ss = g
        home = home if home == NO_TEAM else home.upper().translate(_LETTER_FIX)
        away = away if away == NO_TEAM else away.upper().translate(_LETTER_FIX)
        if home == away == NO_TEAM or not all(c == NO_TEAM or c.isalpha() for c in (home, away)):
            return None                                  # (same code twice = a mirror match: fine)
    else:
        hs, as_, mm, ss = g
        home = away = NO_TEAM
    try:
        hg, ag = int(hs.translate(_DIGIT_FIX)), int(as_.translate(_DIGIT_FIX))
    except ValueError:
        return None
    if hg > 30 or ag > 30:
        return None
    minute = None
    if mm is not None:
        try:
            mins, secs = int(mm.translate(_DIGIT_FIX)), int(ss.translate(_DIGIT_FIX))
            if secs < 60 and mins <= 130:
                minute = mins + secs / 60.0
        except ValueError:
            pass
    return Reading(home, away, hg, ag, minute)


class ScoreboardReader:
    """Tries the layout that worked last time first, then the others."""

    def __init__(self, layouts: dict[str, dict[str, Box]] | None = None):
        self.layouts = layouts or LAYOUTS
        self.last: str | None = None
        self._cache: dict = {}

    def read(self, frame: Image.Image,
             screen_size: tuple[int, int] | None = None) -> tuple[Reading | None, str | None]:
        names = sorted(self.layouts, key=lambda n: n != self.last)
        texts: dict[str, str] = {}
        for name in names:
            layout = self.layouts[name]
            line = compose(frame, layout, self._cache, screen_size)
            if line is None:
                continue
            has_teams = "home" in layout
            text = ocr.read_text(line, scale=1)
            texts[name] = text
            r = parse_line(text, has_teams)
            if (r is None or r.minute is None) and _head_ok(text, has_teams):
                # Looks like this board but the digits didn't read: blurry video fills
                # the holes of bold digits, so retry with thinner cuts of the score and
                # clock. Costs up to 3 extra OCRs, only on such frames.
                for d in THIN_STEPS:
                    thin = compose(frame, layout, self._cache, screen_size, thin=d)
                    r2 = parse_line(ocr.read_text(thin, scale=1), has_teams) if thin else None
                    if r2 and r2.minute is not None:
                        r = r2
                        break
            if (r is None or r.minute is None) and re.search(rf"(?:^|\s){_NUM}\s+{_NUM}(?:\s|$)", text):
                # Very heavy letters (international board: "ARG 1 0 GER" read as
                # "1 0 aeR"): thinning the whole line's strokes once reads most of them.
                r2 = parse_line(ocr.read_text(line.filter(ImageFilter.MaxFilter(3)), scale=1), has_teams)
                if r2 and (r is None or r2.minute is not None):
                    r = r2
            if r:
                self.last = name
                return r, name
        # Only the clock is needed now (the banner is the score): on the board that
        # was read last, a line that ends in a clean clock still gives the minute.
        if self.last in texts:
            r = parse_clock_only(texts[self.last])
            if r is not None:
                return r, self.last
        return None, None
