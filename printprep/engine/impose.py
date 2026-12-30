"""Imposition: normal 2-up and saddle-stitch booklet.

The ordering and layout functions are pure and JSON-friendly; the API returns
`layout()` so the UI's sheet preview uses exactly the same math as export.
"""

from __future__ import annotations

import math
from typing import Literal

import pymupdf as fitz
from pydantic import BaseModel, ConfigDict, Field

MM = 72.0 / 25.4
PAPERS = {"A4": (595.28, 841.89), "Letter": (612.0, 792.0), "A3": (841.89, 1190.55)}


class Trim(BaseModel):
    """Cut off the sheet's edges (fractions of the sheet's height/width).
    Applied to every sheet; mirrored on back sides that the printer rotates."""
    model_config = ConfigDict(extra="ignore")

    top: float = Field(0, ge=0, le=0.45)
    bottom: float = Field(0, ge=0, le=0.45)
    left: float = Field(0, ge=0, le=0.45)
    right: float = Field(0, ge=0, le=0.45)

    def is_zero(self) -> bool:
        return not (self.top or self.bottom or self.left or self.right)


class Imposition(BaseModel):
    model_config = ConfigDict(extra="ignore")

    mode: Literal["none", "2up", "booklet"] = "none"
    paper: Literal["A4", "Letter", "A3", "custom"] = "A4"
    custom_w_mm: float = Field(210, gt=10)
    custom_h_mm: float = Field(297, gt=10)
    orientation: Literal["landscape", "portrait"] = "landscape"
    duplex: Literal["short", "long"] = "short"   # printer flip edge
    outer_mm: float = Field(5, ge=0, le=50)
    gutter_mm: float = Field(8, ge=0, le=50)
    fit: Literal["scale", "original"] = "scale"
    crop_marks: bool = False
    # where padding blanks go in a booklet. "auto": before the back cover if the
    # book's last page is printed, otherwise at the end (see resolve_blanks)
    blanks: Literal["auto", "end", "before_last"] = "auto"
    trim: Trim = Field(default_factory=Trim)

    def sheet_size(self) -> tuple[float, float]:
        if self.paper == "custom":
            w, h = self.custom_w_mm * MM, self.custom_h_mm * MM
        else:
            w, h = PAPERS[self.paper]
        lo, hi = sorted((w, h))
        return (hi, lo) if self.orientation == "landscape" else (lo, hi)


Side = tuple[int | None, int | None]  # (first slot, second slot), 0-based page indices


def resolve_blanks(blanks: str, selected: list[int], n_pages: int) -> str:
    """'auto' -> 'before_last' when the book's last page (its back cover) is
    being printed, so it stays on the outside; otherwise 'end'."""
    if blanks != "auto":
        return blanks
    return "before_last" if selected and selected[-1] == n_pages - 1 else "end"


def reading_order(n: int, blanks: str = "end") -> list[int | None]:
    """Pages of the folded booklet in reading order (None = added blank).
    "end": blanks after the last page. "before_last": blanks just before the
    last page, so a back cover stays on the outside of the booklet."""
    total = math.ceil(n / 4) * 4 if n > 0 else 0
    pad = total - n
    if blanks == "before_last" and pad and n >= 2:
        return [*range(n - 1), *([None] * pad), n - 1]
    return [*range(n), *([None] * pad)]


def booklet_sides(n: int, blanks: str = "end") -> list[Side]:
    """Saddle-stitch order. Returns sides in print order:
    sheet0 front, sheet0 back, sheet1 front, ...  Padding blanks are None.

    n=8 -> [7|0] [1|6] [5|2] [3|4]   (i.e. pages [8|1] [2|7] [6|3] [4|5])
    """
    if n <= 0:
        return []
    seq = reading_order(n, blanks)
    total = len(seq)

    def p(i: int) -> int | None:
        return seq[i]

    sides: list[Side] = []
    for s in range(total // 4):
        sides.append((p(total - 1 - 2 * s), p(2 * s)))         # front
        sides.append((p(2 * s + 1), p(total - 2 - 2 * s)))     # back
    return sides


def twoup_sides(n: int) -> list[Side]:
    return [(i, i + 1 if i + 1 < n else None) for i in range(0, n, 2)]


def padded_count(n: int) -> int:
    return math.ceil(n / 4) * 4 if n else 0


def _slots(s: Imposition) -> list[fitz.Rect]:
    W, H = s.sheet_size()
    o, g = s.outer_mm * MM, s.gutter_mm * MM
    if s.orientation == "landscape":
        return [fitz.Rect(o, o, W / 2 - g / 2, H - o), fitz.Rect(W / 2 + g / 2, o, W - o, H - o)]
    return [fitz.Rect(o, o, W - o, H / 2 - g / 2), fitz.Rect(o, H / 2 + g / 2, W - o, H - o)]


def _place(slot: fitz.Rect, pw: float, ph: float, s: Imposition, which: int) -> fitz.Rect:
    scale = min(slot.width / pw, slot.height / ph) if s.fit == "scale" else 1.0
    w, h = pw * scale, ph * scale
    booklet = s.mode == "booklet"
    if s.orientation == "landscape":
        y0 = slot.y0 + (slot.height - h) / 2
        if booklet:  # hug the spine so the fold is consistent
            x0 = slot.x1 - w if which == 0 else slot.x0
        else:
            x0 = slot.x0 + (slot.width - w) / 2
        return fitz.Rect(x0, y0, x0 + w, y0 + h)
    x0 = slot.x0 + (slot.width - w) / 2
    if booklet:
        y0 = slot.y1 - h if which == 0 else slot.y0
    else:
        y0 = slot.y0 + (slot.height - h) / 2
    return fitz.Rect(x0, y0, x0 + w, y0 + h)


def layout(page_sizes: list[tuple[float, float]], s: Imposition) -> dict:
    """Full sheet layout as plain data.

    {"sheet": [W, H], "sides": [{"sheet": k, "side": "front"|"back",
      "slots": [{"page": i|None, "rect": [x0,y0,x1,y1], "rotate": 0|180}]}]}
    """
    n = len(page_sizes)
    W, H = s.sheet_size()
    if s.mode == "none":
        return {"sheet": None, "sides": [], "pages": n, "padded": n}
    sides = booklet_sides(n, s.blanks) if s.mode == "booklet" else twoup_sides(n)
    slots = _slots(s)
    out = []
    for k, side in enumerate(sides):
        is_back = s.mode == "booklet" and k % 2 == 1
        flip = is_back and s.duplex == "long"
        entries = []
        for which, pidx in enumerate(side):
            slot = slots[which]
            if pidx is None:
                r = slot
            else:
                pw, ph = page_sizes[pidx]
                r = _place(slot, pw, ph, s, which)
            rot = 0
            if flip:  # rotate the whole side 180 deg about the sheet centre
                r = fitz.Rect(W - r.x1, H - r.y1, W - r.x0, H - r.y0)
                rot = 180
            entries.append({"page": pidx, "rect": [r.x0, r.y0, r.x1, r.y1], "rotate": rot})
        out.append({"sheet": k // 2 if s.mode == "booklet" else k,
                    "side": ("back" if is_back else "front"), "slots": entries,
                    "crop": _trim_rect(s.trim, W, H, flip)})
    return {"sheet": [W, H], "sides": out, "pages": n,
            "padded": padded_count(n) if s.mode == "booklet" else n + (n % 2)}


def _trim_rect(t: Trim, W: float, H: float, flipped: bool) -> list[float] | None:
    """Visible part of a sheet after trimming, or None. A side the printer
    rotates 180 deg gets the mirrored cut so both faces line up on paper."""
    if t.is_zero():
        return None
    top, bottom, left, right = (t.bottom, t.top, t.right, t.left) if flipped else (t.top, t.bottom, t.left, t.right)
    return [left * W, top * H, W - right * W, H - bottom * H]


def _crop_marks(page: fitz.Page, r: fitz.Rect, length: float = 10, gap: float = 3) -> None:
    sh = page.new_shape()
    for x, dx in ((r.x0, -1), (r.x1, 1)):
        for y, dy in ((r.y0, -1), (r.y1, 1)):
            sh.draw_line((x + dx * gap, y), (x + dx * (gap + length), y))
            sh.draw_line((x, y + dy * gap), (x, y + dy * (gap + length)))
    sh.finish(color=(0, 0, 0), width=0.3)
    sh.commit()


def impose(doc: fitz.Document, s: Imposition) -> fitz.Document:
    if s.mode == "none" or len(doc) == 0:
        return doc
    sizes = [(p.rect.width, p.rect.height) for p in doc]
    lay = layout(sizes, s)
    W, H = lay["sheet"]
    out = fitz.open()
    for side in lay["sides"]:
        page = out.new_page(width=W, height=H)
        for slot in side["slots"]:
            if slot["page"] is None:
                continue
            r = fitz.Rect(slot["rect"])
            page.show_pdf_page(r, doc, slot["page"], rotate=slot["rotate"], keep_proportion=True)
            if s.crop_marks:
                _crop_marks(page, r)
        if side["crop"]:
            page.set_cropbox(fitz.Rect(side["crop"]))  # lossless trim
    return out
