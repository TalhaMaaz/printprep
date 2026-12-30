"""Turn selected source pages (+ recipes/crops) into the output PDF.

One rule per page:
* not edited  -> copy the original page untouched (a crop just sets the
                 CropBox, which is lossless).
* edited      -> render the page like a viewer (300 ppi), run the pipeline,
                 embed the result losslessly (PNG). Compression happens later.

`process_page` is a top-level function so it can run in a spawn-based process
pool (portable to Windows).
"""

from __future__ import annotations

import io
from dataclasses import dataclass

import cv2
import mozjpeg_lossless_optimization as mozopt
import numpy as np
import pymupdf as fitz
from PIL import Image

from . import pipeline, source
from .crop import apply_cropbox, fit_to_page, merge_crop
from .recipe import Crop, Recipe, merge


@dataclass
class PageJob:
    index: int
    recipe: dict        # merged recipe (book + override)
    crop: dict | None   # merged crop
    ppi: float = 300.0  # render resolution for edited pages
    jpeg_quality: int | None = None  # set when compressing: encode once, here, in parallel


@dataclass
class PageOut:
    index: int
    mode: str                      # "copy" | "image"
    crop: dict | None = None       # copy mode: CropBox
    data: bytes | None = None      # image mode: encoded page image
    size: tuple[float, float] | None = None  # image mode: output page size (pt)


def needs_pixels(recipe: Recipe, crop: Crop | None) -> bool:
    """Pixels are only needed for real edits; a plain crop is a lossless CropBox."""
    return not recipe.is_identity() or (crop is not None and abs(crop.angle) > 1e-3)


def is_bilevel(img: np.ndarray) -> bool:
    return img.ndim == 2 and not np.any((img != 0) & (img != 255))


def encode_image(img: np.ndarray, jpeg_quality: int | None = None) -> bytes:
    """PNG (lossless; 1-bit for pure B&W) or, when compressing, final-quality JPEG."""
    if jpeg_quality and not is_bilevel(img):
        buf = io.BytesIO()
        Image.fromarray(img).save(buf, "JPEG", quality=jpeg_quality, optimize=True)
        try:
            return mozopt.optimize(buf.getvalue())
        except Exception:
            return buf.getvalue()
    if is_bilevel(img):
        buf = io.BytesIO()
        Image.fromarray(img).convert("1").save(buf, "PNG", optimize=False)
        return buf.getvalue()
    if img.ndim == 3:
        img = cv2.cvtColor(img, cv2.COLOR_RGB2BGR)
    ok, enc = cv2.imencode(".png", img, [cv2.IMWRITE_PNG_COMPRESSION, 3])
    assert ok
    return enc.tobytes()


_DOCS: dict[str, fitz.Document] = {}


def _open(path: str) -> fitz.Document:
    d = _DOCS.get(path)
    if d is None:
        d = _DOCS[path] = fitz.open(path)
    return d


def process_page(src_path: str, job: PageJob) -> PageOut:
    recipe = Recipe.model_validate(job.recipe)
    crop = Crop.model_validate(job.crop) if job.crop else None
    if not needs_pixels(recipe, crop):
        return PageOut(job.index, "copy", crop=job.crop)

    page = _open(src_path)[job.index]
    img, ppi = source.page_pixels(page, job.ppi)
    out = pipeline.apply(img, recipe, ppi, crop)
    w, h = page.rect.width, page.rect.height
    if crop is not None:
        w, h = w * crop.w, h * crop.h
    return PageOut(job.index, "image", data=encode_image(out, job.jpeg_quality), size=(w, h))


def assemble(src: fitz.Document, outs: list[PageOut]) -> fitz.Document:
    """Build the output document in order from per-page results."""
    out = fitz.open()
    for po in outs:
        if po.mode == "copy":
            out.insert_pdf(src, from_page=po.index, to_page=po.index)
            if po.crop:
                apply_cropbox(out[-1], Crop.model_validate(po.crop))
        else:
            page = out.new_page(width=po.size[0], height=po.size[1])
            page.insert_image(page.rect, stream=po.data)
    return out


def jobs_for(selected: list[int], book_recipe: Recipe, overrides: dict[int, dict],
             book_crop: Crop | None, page_crops: dict[int, Crop],
             ppi: float = 300.0, jpeg_quality: int | None = None,
             page_sizes: list[tuple[float, float]] | None = None) -> list[PageJob]:
    """page_sizes: displayed page sizes, so crops with a fixed shape fit each page."""
    jobs = []
    for i in selected:
        r = merge(book_recipe, overrides.get(i))
        c = merge_crop(book_crop, page_crops.get(i))
        if c is not None and page_sizes is not None and i < len(page_sizes):
            c = fit_to_page(c, *page_sizes[i])
        # pure B&W output stays crisp at 300 ppi (it compresses to tiny G4 anyway)
        page_ppi = 300.0 if r.print.threshold.enabled else ppi
        jobs.append(PageJob(i, r.to_dict(), c.model_dump() if c else None, page_ppi, jpeg_quality))
    return jobs
