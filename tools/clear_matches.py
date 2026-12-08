"""Delete matches from THIS PC's database (data/matches.db), e.g. test games.

    python -m tools.clear_matches --all                         # everything
    python -m tools.clear_matches --before 2026-12-10           # sessions before that date
    python -m tools.clear_matches --from 2026-12-01 --to 2026-12-08   # a range (inclusive)
    add --yes to skip the "are you sure" question

Dates are session dates (an evening's games, the day starts at 06:00).
A backup copy of the database is made first (data/matches-backup-<time>.db).

Do this BEFORE connecting Supabase, or local test matches get uploaded. Matches
already online are deleted from the standings page (the Delete data tab); this
tool only cleans the PC, which also feeds the popup's pre-filled
names and the tray's "Today's matches".
"""
from __future__ import annotations

import argparse
import shutil
import sqlite3
import sys
from datetime import date, datetime, timedelta

from tracker.store import DB_PATH, describe


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--all", action="store_true", help="delete every match")
    ap.add_argument("--before", type=date.fromisoformat, help="delete sessions before this date")
    ap.add_argument("--from", dest="start", type=date.fromisoformat, help="first session date to delete")
    ap.add_argument("--to", dest="end", type=date.fromisoformat, help="last session date to delete")
    ap.add_argument("--yes", action="store_true", help="don't ask for confirmation")
    a = ap.parse_args(argv)

    if not (a.all or a.before or a.start or a.end):
        ap.error("say what to delete: --all, --before DATE, or --from DATE --to DATE")
    lo = a.start.isoformat() if a.start else "0000-00-00"
    hi = a.end.isoformat() if a.end else "9999-99-99"
    if a.before:
        hi = min(hi, (a.before - timedelta(days=1)).isoformat())

    if not DB_PATH.exists():
        print("No database yet: nothing to delete.")
        return 0
    db = sqlite3.connect(DB_PATH)
    db.row_factory = sqlite3.Row
    rows = db.execute("SELECT * FROM matches WHERE session_date BETWEEN ? AND ? ORDER BY played_at",
                      (lo, hi)).fetchall()
    if not rows:
        print("No matches in that period.")
        return 0
    for r in rows:
        print(f"  {r['played_at']}  {describe(r)}" + ("   [undone]" if r["deleted"] else ""))
    print(f"\n{len(rows)} match{'es' if len(rows) != 1 else ''} will be deleted from this PC.")
    if not a.yes and input("Type yes to delete them: ").strip().lower() != "yes":
        print("Nothing deleted.")
        return 1

    backup = DB_PATH.with_name(f"matches-backup-{datetime.now():%Y%m%d-%H%M%S}.db")
    db.close()
    shutil.copy2(DB_PATH, backup)
    db = sqlite3.connect(DB_PATH)
    with db:
        n = db.execute("DELETE FROM matches WHERE session_date BETWEEN ? AND ?", (lo, hi)).rowcount
    db.close()
    print(f"Deleted {n}. Backup of the old database: {backup}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
