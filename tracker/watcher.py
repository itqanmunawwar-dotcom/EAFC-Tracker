"""Is the game running? (psutil process list, checked every few seconds.)"""
from __future__ import annotations

import psutil


def game_running(process_names: list[str]) -> bool:
    wanted = {n.lower() for n in process_names}
    for p in psutil.process_iter(["name"]):
        name = (p.info.get("name") or "").lower()
        if name in wanted:
            return True
    return False


def lower_own_priority() -> None:
    """Run below normal priority so the game always gets the CPU first."""
    try:
        psutil.Process().nice(psutil.BELOW_NORMAL_PRIORITY_CLASS)
    except Exception:
        pass
