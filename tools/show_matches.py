"""Print what's in the local database.

    python -m tools.show_matches            # last 20 matches
    python -m tools.show_matches --all      # everything, including undone (deleted) rows
"""
import sqlite3
import sys

from tracker.store import DB_PATH, describe

if not DB_PATH.exists():
    sys.exit(f"No database yet ({DB_PATH}). It is created when the tracker first runs.")
db = sqlite3.connect(DB_PATH)
db.row_factory = sqlite3.Row
show_all = "--all" in sys.argv
rows = db.execute("SELECT * FROM matches " + ("" if show_all else "WHERE deleted=0 ")
                  + "ORDER BY played_at DESC " + ("" if show_all else "LIMIT 20")).fetchall()
if not rows:
    print("No matches saved yet.")
for r in reversed(rows):
    flags = [f for f, on in (("UNDONE", r["deleted"]),
                             ("not synced", not r["synced"])) if on]
    print(f"{r['played_at']}  {describe(r)}" + (f"   [{', '.join(flags)}]" if flags else ""))
