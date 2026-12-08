"""Text recognition with Windows' built-in OCR engine (Windows.Media.Ocr).

Nothing extra to install on the gaming PC beyond the small `winrt-*` Python
packages; the OCR engine itself ships with Windows 10/11. A ~300x40 crop
takes a few milliseconds.
"""
from __future__ import annotations

import asyncio

from PIL import Image, ImageOps
from winrt.windows.graphics.imaging import BitmapAlphaMode, BitmapPixelFormat, SoftwareBitmap
from winrt.windows.media.ocr import OcrEngine
from winrt.windows.storage.streams import DataWriter

_engine: OcrEngine | None = None


def _get_engine() -> OcrEngine:
    global _engine
    if _engine is None:
        _engine = OcrEngine.try_create_from_user_profile_languages()
        if _engine is None:
            raise RuntimeError("Windows OCR is unavailable: add an OCR-capable language "
                               "(e.g. English) in Windows Settings > Language.")
    return _engine


def preprocess(img: Image.Image, scale: int = 3) -> Image.Image:
    """Grayscale, stretch contrast and upscale: small HUD text OCRs much better."""
    g = ImageOps.autocontrast(img.convert("L"))
    return g.resize((g.width * scale, g.height * scale), Image.Resampling.LANCZOS)


async def _recognize(img: Image.Image) -> str:
    bgra = img.convert("RGBA")
    r, g, b, a = bgra.split()
    data = Image.merge("RGBA", (b, g, r, a)).tobytes()
    writer = DataWriter()
    writer.write_bytes(data)
    bmp = SoftwareBitmap.create_copy_from_buffer(
        writer.detach_buffer(), BitmapPixelFormat.BGRA8, img.width, img.height,
        BitmapAlphaMode.PREMULTIPLIED)
    result = await _get_engine().recognize_async(bmp)
    return " ".join(line.text for line in result.lines)


def read_text(img: Image.Image, scale: int = 3) -> str:
    """OCR a scoreboard crop and return all text on one line."""
    return asyncio.run(_recognize(preprocess(img, scale)))


async def _recognize_lines(img: Image.Image):
    bgra = img.convert("RGBA")
    r, g, b, a = bgra.split()
    writer = DataWriter()
    writer.write_bytes(Image.merge("RGBA", (b, g, r, a)).tobytes())
    bmp = SoftwareBitmap.create_copy_from_buffer(
        writer.detach_buffer(), BitmapPixelFormat.BGRA8, img.width, img.height,
        BitmapAlphaMode.PREMULTIPLIED)
    result = await _get_engine().recognize_async(bmp)
    out = []
    for line in result.lines:
        rects = [w.bounding_rect for w in line.words]
        x0 = min(r.x for r in rects); y0 = min(r.y for r in rects)
        x1 = max(r.x + r.width for r in rects); y1 = max(r.y + r.height for r in rects)
        out.append((line.text, x0, y0, x1, y1))
    return out


def read_lines(img: Image.Image) -> list[tuple[str, float, float, float, float]]:
    """OCR a whole screen: [(text, left, top, right, bottom)] per line, in image pixels."""
    from PIL import ImageOps
    return asyncio.run(_recognize_lines(ImageOps.autocontrast(img.convert("L"))))
