"""Measure field boxes for a NEW scoreboard layout (a competition not yet in
tracker/layouts.py). Not needed for Premier League, Champions League or La Liga.

    python -m tools.calibrate shot.png        # a full-screen screenshot of the new layout
    python -m tools.calibrate                 # live: 5s countdown, then screenshot

Drag a box around ONE field (a team code, one score, or the clock). The console
prints the box in 1920x1080 coordinates (paste it into LAYOUTS) and what the
cleaned field reads as. Esc = quit.
"""
from __future__ import annotations

import sys
import time
import tkinter as tk

from PIL import Image, ImageTk

from tracker import ocr
from tracker.layouts import REF_H, REF_W, clean_field


def get_screenshot(argv: list[str]) -> Image.Image:
    if len(argv) > 1:
        return Image.open(argv[1]).convert("RGB")
    from tracker.capture import Grabber
    for i in range(5, 0, -1):
        print(f"Switch to the game (mid-match, scoreboard visible)... {i}")
        time.sleep(1)
    img = Grabber().grab()
    if img.convert("L").getextrema()[1] < 10:
        sys.exit("Screen capture came back black. Set the game to borderless windowed mode.")
    return img


def main(argv: list[str]) -> None:
    shot = get_screenshot(argv)
    root = tk.Tk()
    # Show the top-left 40% x 30% of the screen (where scoreboards live), enlarged.
    region = shot.crop((0, 0, int(shot.width * 0.4), int(shot.height * 0.3)))
    k = min(root.winfo_screenwidth() * 0.9 / region.width, root.winfo_screenheight() * 0.8 / region.height)
    view = region.resize((int(region.width * k), int(region.height * k)))
    photo = ImageTk.PhotoImage(view)
    canvas = tk.Canvas(root, width=view.width, height=view.height, cursor="cross")
    canvas.pack()
    canvas.create_image(0, 0, anchor="nw", image=photo)
    root.title("Drag a box around one field (team / score / clock). Esc = quit")
    state = {"start": None, "rect": None}

    def down(e):
        state["start"] = (e.x, e.y)
        if state["rect"]:
            canvas.delete(state["rect"])
        state["rect"] = canvas.create_rectangle(e.x, e.y, e.x, e.y, outline="magenta", width=2)

    def move(e):
        x0, y0 = state["start"]
        canvas.coords(state["rect"], x0, y0, e.x, e.y)

    def up(e):
        x0, y0 = state["start"]
        l, r = sorted((x0, e.x))
        t, b = sorted((y0, e.y))
        box = (int(l / k), int(t / k), int(r / k), int(b / k))      # screen pixels
        if box[2] - box[0] < 6 or box[3] - box[1] < 6:
            return
        sx, sy = REF_W / shot.width, REF_H / shot.height
        ref = tuple(round(v * s) for v, s in zip(box, (sx, sy, sx, sy)))
        crop = shot.crop(box)
        results = []
        for kind in ("team", "score", "clock"):
            f = clean_field(crop, kind)
            results.append(f"{kind}={ocr.read_text(f, scale=1) if f else '(empty)'!r}")
        print(f"box (1920x1080) = {ref}   reads as: {', '.join(results)}")
        root.title(f"{ref}   {', '.join(results)}")

    canvas.bind("<ButtonPress-1>", down)
    canvas.bind("<B1-Motion>", move)
    canvas.bind("<ButtonRelease-1>", up)
    root.bind("<Escape>", lambda _e: root.destroy())
    root.mainloop()


if __name__ == "__main__":
    main(sys.argv)
