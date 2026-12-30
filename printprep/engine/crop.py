"""Crop helpers. Crops are fractions of the displayed page.

Digital pages: lossless CropBox. Scanned pages: pixel crop (in pipeline)."""

from __future__ import annotations

import math

import pymupdf as fitz

from .recipe import Crop


def crop_rect_display(page_w: float, page_h: float, crop: Crop) -> fitz.Rect:
    return fitz.Rect(crop.x * page_w, crop.y * page_h,
                     (crop.x + crop.w) * page_w, (crop.y + crop.h) * page_h)


def apply_cropbox(page: fitz.Page, crop: Crop) -> None:
    """Set a CropBox on a (digital) page from a fractional crop. No rasterising."""
    if crop.is_identity():
        return
    r = crop_rect_display(page.rect.width, page.rect.height, crop)
    # displayed coords -> unrotated page coords
    r = (r * page.derotation_matrix).normalize()
    mb = page.mediabox
    # set_cropbox wants coordinates relative to the mediabox top-left
    r = fitz.Rect(r.x0 + mb.x0, r.y0 + mb.y0, r.x1 + mb.x0, r.y1 + mb.y0) & mb
    page.set_cropbox(r)


def fit_to_page(crop: Crop | None, page_w: float, page_h: float) -> Crop | None:
    """The crop as it applies to a page of this size. A crop drawn with an aspect button
    keeps its shape on every page: on a page of a different size the box is reshaped around
    the same centre, keeping its area, and kept on the page. Unchanged on the page it was
    drawn on. Same as web/src/lib/crop.ts::fitCropToPage."""
    if crop is None or not crop.ratio or page_w <= 0 or page_h <= 0:
        return crop
    fr = crop.ratio / (page_w / page_h)
    if abs(crop.w / crop.h / fr - 1) < 1e-3:
        return crop
    w = math.sqrt(crop.w * crop.h * fr)
    h = w / fr
    s = min(1.0, 1 / w, 1 / h)
    w, h = w * s, h * s
    cx, cy = crop.x + crop.w / 2, crop.y + crop.h / 2
    x = min(1 - w, max(0.0, cx - w / 2))
    y = min(1 - h, max(0.0, cy - h / 2))
    return crop.model_copy(update={"x": max(0.0, x), "y": max(0.0, y), "w": min(1.0, w), "h": min(1.0, h)})


def merge_crop(book: Crop | None, page: Crop | None) -> Crop | None:
    """A page crop replaces the book crop entirely (crops don't compose)."""
    c = page if page is not None else book
    return None if c is None or c.is_identity() else c
