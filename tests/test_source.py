"""Pages are rendered like a PDF viewer draws them, whatever they are made of."""

import io

import numpy as np
import pymupdf as fitz
from PIL import Image

from printprep.engine import source


def _png(arr) -> bytes:
    b = io.BytesIO()
    Image.fromarray(arr).save(b, "PNG")
    return b.getvalue()


def layered_pdf(path):
    """Internet-Archive-style "MRC" page: a soft background image plus a
    foreground image whose mask carries the crisp ink. Showing only one
    layer is the bug this guards against."""
    w, h = 400, 500
    bg = np.full((h, w, 3), 200, np.uint8)            # pale, washed-out layer
    fg = np.zeros((h, w, 3), np.uint8)                # black ink...
    mask = np.zeros((h, w), np.uint8)
    mask[400:440, 50:350] = 255                       # ...only where the mask says
    doc = fitz.open()
    page = doc.new_page(width=w * 72 / 100, height=h * 72 / 100)
    page.insert_image(page.rect, stream=_png(bg))
    page.insert_image(page.rect, stream=_png(fg), mask=_png(mask))
    doc.save(path)
    return path


def test_layered_scan_renders_all_layers(tmp_path):
    page = fitz.open(layered_pdf(tmp_path / "mrc.pdf"))[0]
    assert len(page.get_images()) == 2
    img, ppi = source.page_pixels(page, ppi=100)
    assert abs(ppi - 100) < 1
    assert img[420, 200].mean() < 30     # foreground ink present
    assert img[100, 200].mean() > 180    # background present


def test_proxy_caps_long_side(samples):
    for page in fitz.open(samples["mixed"]):
        img, _ = source.proxy(page)
        assert max(img.shape[:2]) <= 1001


def test_rotated_page_renders_as_displayed(tmp_path, samples):
    doc = fitz.open(samples["digital"])
    doc[0].set_rotation(90)
    img, _ = source.page_pixels(doc[0], ppi=72)
    assert img.shape[1] > img.shape[0]  # portrait page shown landscape
