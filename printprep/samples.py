"""Synthetic test PDFs: scanned-style, digital, and mixed.

Run:  printprep samples [outdir]
"""

from __future__ import annotations

from pathlib import Path

import cv2
import pymupdf as fitz
import numpy as np

A5 = fitz.paper_rect("a5")  # 419.5 x 595.3 pt


def _scan_image(page_no: int, dpi: int = 200, seed: int = 0) -> np.ndarray:
    """Render a 'bad scan': gray paper, faint text, faint line art, skew, noise."""
    rng = np.random.default_rng(seed + page_no)
    w = int(A5.width / 72 * dpi)
    h = int(A5.height / 72 * dpi)
    img = np.full((h, w, 3), 205, np.uint8)
    # uneven paper: slow gradient + warm cast
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    grad = 18 * (xx / w) - 10 * (yy / h)
    img = np.clip(img.astype(np.float32) + grad[..., None], 0, 255)
    img[..., 0] -= 12  # less blue -> yellowish paper (BGR)
    img = img.astype(np.uint8)

    ink = (150, 150, 150)
    font = cv2.FONT_HERSHEY_SIMPLEX
    cv2.putText(img, f"Page {page_no}", (int(w * 0.1), int(h * 0.1)), font, 2.2, ink, 4, cv2.LINE_AA)
    for i in range(8):
        y = int(h * (0.18 + i * 0.045))
        cv2.putText(img, "The quick brown fox jumps over the lazy dog.", (int(w * 0.1), y),
                    font, 0.9, ink, 2, cv2.LINE_AA)
    # coloring-book line art: thin faint outlines
    cx, cy = w // 2, int(h * 0.72)
    cv2.circle(img, (cx, cy), int(w * 0.2), (165, 165, 165), 2, cv2.LINE_AA)
    cv2.rectangle(img, (int(w * 0.15), int(h * 0.55)), (int(w * 0.4), int(h * 0.68)), (165, 165, 165), 2)
    # tracing dashes
    for x in range(int(w * 0.1), int(w * 0.9), 30):
        cv2.line(img, (x, int(h * 0.92)), (x + 14, int(h * 0.92)), (170, 170, 170), 2)

    # skew 1.5 deg
    m = cv2.getRotationMatrix2D((w / 2, h / 2), 1.5, 1.0)
    img = cv2.warpAffine(img, m, (w, h), borderValue=(200, 200, 200))
    # noise + specks + blur
    img = np.clip(img.astype(np.int16) + rng.normal(0, 6, img.shape), 0, 255).astype(np.uint8)
    for _ in range(300):
        x, y = int(rng.integers(0, w)), int(rng.integers(0, h))
        cv2.circle(img, (x, y), 1, (120, 120, 120), -1)
    img = cv2.GaussianBlur(img, (3, 3), 0.8)
    return cv2.cvtColor(img, cv2.COLOR_BGR2RGB)


def _add_scanned_page(doc: fitz.Document, page_no: int) -> None:
    rgb = _scan_image(page_no)
    ok, jpg = cv2.imencode(".jpg", cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 85])
    assert ok
    page = doc.new_page(width=A5.width, height=A5.height)
    page.insert_image(page.rect, stream=jpg.tobytes())


def _add_digital_page(doc: fitz.Document, page_no: int) -> None:
    page = doc.new_page(width=A5.width, height=A5.height)
    page.insert_text((40, 60), f"Worksheet {page_no}", fontsize=22, fontname="helv", color=(0.1, 0.1, 0.5))
    y = 95
    for i in range(10):
        page.insert_text((40, y), f"{i + 1}. Trace the letters and colour the shapes below.",
                         fontsize=10, fontname="helv", color=(0.35, 0.35, 0.35))
        y += 16
    shape = page.new_shape()
    shape.draw_circle((130, 400), 60)
    shape.finish(color=(0.6, 0.6, 0.6), fill=(1, 0.95, 0.7), width=1.2)
    shape.draw_rect(fitz.Rect(230, 340, 380, 460))
    shape.finish(color=(0.5, 0.5, 0.5), fill=(0.8, 0.9, 1.0), width=1.2, dashes="[4 3] 0")
    shape.draw_line((40, 520), (380, 520))
    shape.finish(color=(0.7, 0.7, 0.7), width=0.8, dashes="[6 4] 0")
    shape.commit()


def make_samples(outdir: Path | str) -> dict[str, Path]:
    outdir = Path(outdir)
    outdir.mkdir(parents=True, exist_ok=True)
    paths = {}

    doc = fitz.open()
    for i in range(1, 7):
        _add_scanned_page(doc, i)
    paths["scanned"] = outdir / "scanned.pdf"
    doc.save(paths["scanned"], garbage=3, deflate=True)

    doc = fitz.open()
    for i in range(1, 6):
        _add_digital_page(doc, i)
    paths["digital"] = outdir / "digital.pdf"
    doc.save(paths["digital"], garbage=3, deflate=True)

    # mixed: 7 pages (odd -> exercises booklet padding), includes a blank page
    doc = fitz.open()
    _add_scanned_page(doc, 1)
    _add_digital_page(doc, 2)
    _add_scanned_page(doc, 3)
    doc.new_page(width=A5.width, height=A5.height)  # blank page 4
    _add_digital_page(doc, 5)
    _add_scanned_page(doc, 6)
    _add_digital_page(doc, 7)
    paths["mixed"] = outdir / "mixed.pdf"
    doc.save(paths["mixed"], garbage=3, deflate=True)
    return paths


if __name__ == "__main__":  # pragma: no cover
    import sys

    print(make_samples(sys.argv[1] if len(sys.argv) > 1 else "samples"))
