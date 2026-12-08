"""Read which two teams were picked, from any menu screen that shows them.

  Select Teams   "Classic Match | Select Teams"   HOME team name left, AWAY right
  Match Preview  "Kick Off | Match Preview ..."   + "Start Match" button; team names
                                                  under the crests

Several screens are read because a Match Preview can be on screen for less
than a second. Each check is a few small OCR crops (~10 ms each); boxes are
fractions of the screen size.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Callable

from PIL import Image

from . import ocr

Box = tuple[float, float, float, float]

HEADER_BOX: Box = (0.04, 0.03, 0.45, 0.12)
SELECT_TEAM_BOXES: tuple[Box, Box] = ((0.15, 0.31, 0.40, 0.375), (0.60, 0.31, 0.86, 0.375))
PREVIEW_BUTTON_BOX: Box = (0.42, 0.22, 0.58, 0.31)
PREVIEW_TEAM_BOXES: tuple[Box, Box] = ((0.12, 0.545, 0.45, 0.60), (0.55, 0.545, 0.88, 0.60))

_NOT_TEAMS = {"MENS TEAMS", "WOMENS TEAMS", "RANDOMISE", "RANDOMIZE", "READY"}

Grab = Callable[[tuple[int, int, int, int]], Image.Image]


@dataclass(frozen=True)
class MenuTeams:
    screen: str            # "select_teams" or "match_preview"
    home_team: str         # full names, e.g. "Spurs", "Borussia Dortmund"
    away_team: str

    @property
    def pair(self) -> tuple[str, str]:
        return (self.home_team, self.away_team)


def _px(box: Box, size: tuple[int, int]) -> tuple[int, int, int, int]:
    w, h = size
    l, t, r, b = box
    return (int(l * w), int(t * h), int(r * w), int(b * h))


def _read(grab: Grab, box: Box, size: tuple[int, int]) -> str:
    return ocr.read_text(grab(_px(box, size)), scale=2).strip()


def _plain(s: str) -> str:
    """Upper case without accents: Atlético -> ATLETICO, München -> MUNCHEN."""
    import unicodedata
    return "".join(c for c in unicodedata.normalize("NFKD", s) if not unicodedata.combining(c)).upper()


def _norm(s: str) -> str:
    return re.sub(r"[^A-Z0-9]", "", _plain(s))


def clean_team(text: str) -> str | None:
    t = re.sub(r"^[^A-Za-z0-9]+|[^A-Za-z0-9.)]+$", "", " ".join(text.split()))
    if len(re.sub(r"[^A-Za-z]", "", t)) < 3 or _norm(t) in {_norm(x) for x in _NOT_TEAMS}:
        return None
    return t


def read_menu(grab: Grab, size: tuple[int, int]) -> MenuTeams | None:
    """One header OCR; a few more only if it's a team screen. None otherwise."""
    header = _read(grab, HEADER_BOX, size).lower()
    if "select teams" in header:
        teams = [clean_team(_read(grab, b, size)) for b in SELECT_TEAM_BOXES]
        if all(teams):
            return MenuTeams("select_teams", teams[0], teams[1])
        return None
    if "match preview" in header and "start match" in _read(grab, PREVIEW_BUTTON_BOX, size).lower():
        teams = [clean_team(_read(grab, b, size)) for b in PREVIEW_TEAM_BOXES]
        if all(teams):
            return MenuTeams("match_preview", teams[0], teams[1])
    return None


def read_menu_image(img: Image.Image) -> MenuTeams | None:
    """Convenience for full screenshots."""
    return read_menu(lambda box: img.crop(box), img.size)


# ------------------------------------------------- scoreboard code <-> name ---
