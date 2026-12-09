"""Turn raw OCR text from the scoreboard crop into a structured reading.

The FC 26 in-match scoreboard looks roughly like:  ARS 2 - 1 CHE  63:12
OCR output is noisy (letters read as digits and vice versa, dashes lost,
clock on its own line), so parsing is deliberately forgiving.
"""
from __future__ import annotations

import re
from dataclasses import dataclass

# Characters OCR commonly confuses, mapped to what they must be in a digit slot.
_DIGIT_FIX = str.maketrans({"O": "0", "o": "0", "D": "0", "Q": "0", "I": "1", "l": "1",
                            "|": "1", "i": "1", "L": "1", "Z": "2", "z": "2", "a": "2", "S": "5", "s": "5",
                            "B": "8", "G": "6", "g": "9", "T": "7"})
# ...and in a team-code slot (team codes are letters only).
_LETTER_FIX = str.maketrans({"0": "O", "1": "I", "5": "S", "8": "B", "2": "Z", "6": "G"})

_CLOCK_RE = re.compile(r"(?<![\w:])([0-9OoIlS|]{1,3})\s*[:.;]\s*([0-9OoIlS|]{2})(?![\w])")
_SCORE_RE = re.compile(
    r"(?<![A-Za-z])(?P<home>[A-Z]{2,4})\s*(?P<hg>[0-9OoDQIlL|SZsBG]{1,2})\s*[-–—~=_]?\s*"
    r"(?P<ag>[0-9OoDQIlL|SZsBG]{1,2})\s*(?P<away>[A-Z]{3,4})(?![A-Za-z])"
)


@dataclass(frozen=True)
class Reading:
    home: str          # team code shown on the left (home side)
    away: str          # team code shown on the right (away side)
    home_goals: int
    away_goals: int
    minute: float | None  # match clock in minutes (63:12 -> 63.2); None if unreadable

    @property
    def score(self) -> tuple[int, int]:
        return (self.home_goals, self.away_goals)


def _parse_clock(text: str) -> tuple[float | None, str]:
    """Find the match clock and return (minutes, text with the clock removed)."""
    for m in _CLOCK_RE.finditer(text):
        try:
            mins = int(m.group(1).translate(_DIGIT_FIX))
            secs = int(m.group(2).translate(_DIGIT_FIX))
        except ValueError:
            continue
        if secs < 60 and mins <= 130:
            return mins + secs / 60.0, text[: m.start()] + " " + text[m.end():]
    return None, text


def parse(text: str) -> Reading | None:
    """Parse OCR text. Returns None unless teams, score and clock are all found."""
    if not text:
        return None
    flat = " ".join(text.split())
    minute, rest = _parse_clock(flat)
    if minute is None:
        return None
    # Original casing first (keeps lowercase l/o as digit look-alikes), then
    # upper-cased in case OCR returned lowercase team codes.
    m = _SCORE_RE.search(rest) or _SCORE_RE.search(rest.upper())
    if not m:
        return None
    home = m.group("home").upper().translate(_LETTER_FIX)
    away = m.group("away").upper().translate(_LETTER_FIX)
    if not (home.isalpha() and away.isalpha()):          # same code twice = a mirror match
        return None
    try:
        hg = int(m.group("hg").translate(_DIGIT_FIX))
        ag = int(m.group("ag").translate(_DIGIT_FIX))
    except ValueError:
        return None
    if hg > 30 or ag > 30:
        return None
    return Reading(home, away, hg, ag, minute)
