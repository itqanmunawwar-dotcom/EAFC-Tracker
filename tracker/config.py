"""Load and save config.yaml (players, scoreboard region, tuning)."""
from __future__ import annotations

from pathlib import Path

import yaml

CONFIG_PATH = Path(__file__).resolve().parent.parent / "config.yaml"

DEFAULTS = {
    "players": ["Player 1", "Player 2"],   # names offered in the "Who's <team>?" dropdowns
    "game_process": "FC26.exe",
    "min_minute_to_count": 10,
}


def load(path: Path = CONFIG_PATH) -> dict:
    cfg = dict(DEFAULTS)
    if path.exists():
        cfg.update(yaml.safe_load(path.read_text(encoding="utf-8")) or {})
    return cfg


def save(cfg: dict, path: Path = CONFIG_PATH) -> None:
    path.write_text(yaml.safe_dump(cfg, sort_keys=False), encoding="utf-8")
