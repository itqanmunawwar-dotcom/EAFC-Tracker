"""The names offered in the "Who's <team>?" dropdowns.

= the names in config.yaml + the shared player list in Supabase (added from the
standings page). The Supabase list is cached in data/players.json, so the
dropdowns still work offline and right after a restart.

Players renamed on the page (player_renames, cached in data/renames.json) are
renamed here too, including names that come from config.yaml.
"""
from __future__ import annotations

import json
import logging
import threading
from pathlib import Path

from .store import DB_PATH

log = logging.getLogger("tracker")
CACHE = DB_PATH.parent / "players.json"


def config_names(cfg: dict) -> list[str]:
    return [p if isinstance(p, str) else p["name"] for p in cfg.get("players") or []]


def merge(*lists: list[str]) -> list[str]:
    """Keep the first spelling of each name (case-insensitive), in order."""
    seen, out = set(), []
    for names in lists:
        for n in names:
            n = " ".join(str(n).split())
            if n and n.lower() not in seen:
                seen.add(n.lower())
                out.append(n)
    return out


class Roster:
    def __init__(self, cfg: dict, cache: Path = CACHE):
        self.cfg, self.cache = cfg, cache
        self._lock = threading.Lock()
        self._remote: list[str] = []
        self._renames: list[tuple[str, str]] = []
        try:
            self._remote = json.loads(cache.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            pass
        try:
            self._renames = [tuple(r) for r in json.loads(self._renames_file.read_text(encoding="utf-8"))]
        except (OSError, ValueError, TypeError):
            pass

    @property
    def _renames_file(self) -> Path:
        return self.cache.with_name("renames.json")

    def renamed(self, name: str) -> str:
        """The current name for `name`, following every rename in order."""
        with self._lock:
            renames = list(self._renames)
        for old, new in renames:
            if name.lower() == old.lower():
                name = new
        return name

    def names(self) -> list[str]:
        with self._lock:
            remote = sorted(self._remote, key=str.lower)
        return merge([self.renamed(n) for n in config_names(self.cfg)], remote)

    def set_renames(self, renames: list[tuple[str, str]]) -> bool:
        """The rename history from Supabase (oldest first). True if it changed."""
        renames = [(str(a), str(b)) for a, b in renames]
        with self._lock:
            if renames == self._renames:
                return False
            new = renames[len(self._renames):] if renames[:len(self._renames)] == self._renames else renames
            self._renames = renames
        try:
            self._renames_file.parent.mkdir(parents=True, exist_ok=True)
            self._renames_file.write_text(json.dumps(renames), encoding="utf-8")
        except OSError:
            pass
        for old, nw in new:
            log.info("player renamed online: %s -> %s", old, nw)
        return True

    def update(self, remote: list[str]) -> bool:
        """New list from Supabase. Returns True if it changed."""
        remote = merge(remote)
        with self._lock:
            if remote == self._remote:
                return False
            added = [n for n in remote if n.lower() not in {r.lower() for r in self._remote}]
            self._remote = remote
        try:
            self.cache.parent.mkdir(parents=True, exist_ok=True)
            self.cache.write_text(json.dumps(remote), encoding="utf-8")
        except OSError:
            pass
        if added:
            log.info("players added online: %s", ", ".join(added))
        return True
