"""Getting pixels for a page: render it exactly as a PDF viewer draws it.

Every page, whatever it is made of (one scan image, layered "MRC" scans from
the Internet Archive, text, vectors, masks, rotations), is rasterised by
MuPDF. What you see in a viewer is what the editor gets.
"""

from __future__ import annotations

import numpy as np
import pymupdf as fitz

PRINT_PPI = 300.0          # resolution for edited pages in the exported PDF
PROXY_LONG_SIDE = 1000     # preview resolution (long edge, px)


def pixmap_to_array(pix: fitz.Pixmap) -> np.ndarray:
    if pix.alpha:
        pix = fitz.Pixmap(pix, 0)
    if pix.colorspace and pix.colorspace.n not in (1, 3):  # CMYK, Lab, ...
        pix = fitz.Pixmap(fitz.csRGB, pix)
    arr = np.frombuffer(pix.samples_mv, np.uint8).reshape(pix.height, pix.width, pix.n)
    arr = arr[..., 0] if pix.n == 1 else arr
    return arr.copy()


def render(page: fitz.Page, ppi: float) -> np.ndarray:
    """RGB rendering of the page at `ppi` (pixels per inch of the printed page)."""
    z = ppi / 72.0
    pix = page.get_pixmap(matrix=fitz.Matrix(z, z), alpha=False, colorspace=fitz.csRGB)
    return pixmap_to_array(pix)


def page_pixels(page: fitz.Page, ppi: float = PRINT_PPI, max_side: int | None = None) -> tuple[np.ndarray, float]:
    """Render a page; `max_side` caps the long edge (previews). Returns (image, actual ppi)."""
    if max_side:
        long_pt = max(page.rect.width, page.rect.height)
        ppi = min(ppi, max_side / (long_pt / 72.0))
    img = render(page, ppi)
    actual = img.shape[1] / (page.rect.width / 72.0)
    return img, actual


def proxy(page: fitz.Page, long_side: int = PROXY_LONG_SIDE) -> tuple[np.ndarray, float]:
    return page_pixels(page, PRINT_PPI, long_side)


def extract_image(doc: fitz.Document, xref: int) -> np.ndarray:
    """Decode one embedded image (used by compression to re-encode images)."""
    pix = fitz.Pixmap(doc, xref)
    if pix.n - pix.alpha == 1 and pix.colorspace is None:  # stencil / 1-bit without colorspace
        pix = fitz.Pixmap(fitz.csGRAY, pix)
    return pixmap_to_array(pix)
