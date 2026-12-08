"""Check this PC can run the tracker:  python -m tools.check_setup

Run by setup.bat. Checks the things that differ between PCs: config.yaml,
Windows OCR (needs an OCR language such as English), screen capture, and
the connection to Supabase. Prints no keys. Exit code 1 if something is wrong.
"""
from __future__ import annotations

import json
import sys
import urllib.error
import urllib.request

from PIL import Image, ImageDraw, ImageFont

OK, BAD, WARN = "  OK  ", " FAIL ", " WARN "
problems = 0


def report(status: str, text: str) -> None:
    global problems
    if status == BAD:
        problems += 1
    print(f"[{status}] {text}")


def check_config() -> dict:
    from tracker import config
    if not config.CONFIG_PATH.exists():
        report(BAD, "config.yaml missing: copy config.example.yaml to config.yaml and fill it in")
        return {}
    try:
        cfg = config.load()
    except Exception as e:
        report(BAD, f"config.yaml can't be read (check the indentation): {e}")
        return {}
    players = [p if isinstance(p, str) else p.get("name") for p in cfg.get("players") or []]
    report(OK if len(players) >= 2 else WARN, f"config.yaml: {len(players)} players")
    return cfg


def check_ocr() -> None:
    try:
        from tracker import ocr
        img = Image.new("RGB", (520, 90), "white")
        try:
            font = ImageFont.truetype("arial.ttf", 56)
        except OSError:
            font = ImageFont.load_default()
        ImageDraw.Draw(img).text((14, 12), "TOT 2 1 BVB", fill="black", font=font)
        text = ocr.read_text(img, scale=1)
    except Exception as e:
        report(BAD, f"Windows OCR not working: {e}. Add English in Settings > Time & language > Language.")
        return
    if "TOT" in text and "BVB" in text:
        report(OK, "Windows OCR reads text")
    else:
        report(BAD, f"Windows OCR read {text!r} instead of 'TOT 2 1 BVB'")


def check_capture() -> None:
    try:
        from tracker.capture import Grabber
        g = Grabber()
        shot = g.grab()
    except Exception as e:
        report(BAD, f"screen capture failed: {e}")
        return
    report(OK, f"screen capture works ({g.size[0]}x{g.size[1]})")
    if g.size[0] * 9 != g.size[1] * 16:
        report(WARN, "screen isn't 16:9: scoreboard positions are measured for 16:9 screens")
    if shot.convert("L").getextrema()[1] < 10:
        report(WARN, "the screenshot is all black (fine if the screen is off or locked)")


def check_supabase(cfg: dict) -> None:
    sb = cfg.get("supabase") or {}
    url = str(sb.get("url") or "").strip().rstrip("/").removesuffix("/rest/v1").rstrip("/")
    key = str(sb.get("key") or "").strip()
    if not url and not key:
        report(WARN, "no supabase section in config.yaml: matches stay on this PC (no online standings)")
        return
    if not url or not key or "<" in url + key:
        report(BAD, "supabase url or key missing in config.yaml")
        return
    if key.startswith("sb_publishable_"):
        report(BAD, "config.yaml has the PUBLISHABLE key: the tracker needs the SECRET key (sb_secret_...)")
        return
    headers = {"apikey": key}
    if key.startswith("eyJ"):
        headers["Authorization"] = "Bearer " + key
    try:
        req = urllib.request.Request(url + "/rest/v1/matches?select=id&limit=1", headers=headers)
        with urllib.request.urlopen(req, timeout=15) as r:
            json.loads(r.read() or b"[]")
        report(OK, "Supabase reachable with the secret key")
    except urllib.error.HTTPError as e:
        hint = " (run supabase/schema.sql in the SQL Editor)" if e.code in (401, 403, 404) else ""
        report(BAD, f"Supabase answered {e.code}{hint}")
    except Exception as e:
        report(WARN, f"Supabase not reachable right now ({e}); matches upload once it is")


def main() -> int:
    cfg = check_config()
    check_ocr()
    check_capture()
    if cfg:
        check_supabase(cfg)
    print("All good." if not problems else f"{problems} problem(s) to fix (see FAIL above).")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
