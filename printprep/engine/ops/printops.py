"""Print-specific ops: background whitening, line darkening, despeckle,
adaptive B&W threshold. Radii are defined at 300 ppi and scaled by ppi."""

from __future__ import annotations

import cv2
import numpy as np


def _odd(n: float, lo: int = 3) -> int:
    n = max(lo, int(round(n)))
    return n if n % 2 else n + 1


def _gray(img: np.ndarray) -> np.ndarray:
    return img if img.ndim == 2 else cv2.cvtColor(img, cv2.COLOR_RGB2GRAY)


def estimate_background(img: np.ndarray, ppi: float) -> np.ndarray:
    """Paper colour estimate: remove ink with a max-filter (ink is darker than
    paper), smooth, at reduced resolution for speed. Same shape as img."""
    h, w = img.shape[:2]
    # work at ~50 ppi -> same result regardless of input resolution
    s = min(1.0, 50.0 / ppi)
    small = cv2.resize(img, (max(1, int(w * s)), max(1, int(h * s))), interpolation=cv2.INTER_AREA)
    k = _odd(50.0 * 0.12)  # ~0.12 inch window at 50 ppi
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))
    bg = cv2.dilate(small, kernel)
    bg = cv2.medianBlur(bg, _odd(k * 1.5))
    bg = cv2.GaussianBlur(bg, (0, 0), k)
    return cv2.resize(bg, (w, h), interpolation=cv2.INTER_LINEAR)


def whiten_background(img: np.ndarray, amount: float, ppi: float) -> np.ndarray:
    """Divide by the estimated paper colour (flattens gray/yellow/uneven paper to
    white), then softly clip near-white to pure white. amount 0..100."""
    if amount <= 0:
        return img
    s = amount / 100.0
    bg = estimate_background(img, ppi)
    norm = cv2.divide(img, np.maximum(bg, 1), scale=255)  # saturating uint8
    out = cv2.addWeighted(img, 1 - s, norm, s, 0)
    # white-point push: near-white paper (residual noise/texture) -> pure white
    wp = 255.0 - 25.0 * s
    return cv2.convertScaleAbs(out, alpha=255.0 / wp)


def _ink_weight_lut(s: float) -> np.ndarray:
    """gray value -> multiplier (x255). Anything clearly darker than (whitened)
    paper counts as ink; solid ink is pulled toward black."""
    g = np.arange(256, dtype=np.float64) / 255.0
    ink = np.clip((0.97 - g) / 0.17, 0, 1)
    ink = ink * ink * (3 - 2 * ink)
    return np.round((1.0 - 0.9 * s * ink) * 255).astype(np.uint8)


def line_darken(img: np.ndarray, amount: float, ppi: float) -> np.ndarray:
    """Darken and thicken faint lines/text. amount 0..100.

    1) ink pixels are pulled toward black (weight from a 256-entry LUT),
    2) a min-filter thickens strokes (radius up to ~0.25 mm)."""
    if amount <= 0:
        return img
    s = amount / 100.0
    w = cv2.LUT(_gray(img), _ink_weight_lut(s))
    if img.ndim == 3:
        w = cv2.merge([w, w, w])
    f = cv2.multiply(img, w, scale=1 / 255.0)

    # thicken: min-filter of radius r (0.25 mm at full strength). r is
    # fractional; blend the two nearest integer radii so the result scales
    # smoothly with resolution (preview == export).
    r = 3.0 * s * ppi / 300.0
    if r > 0.05:
        # pre-smooth so the min-filter grows strokes, not noise pixels
        sm = cv2.GaussianBlur(f, (0, 0), max(0.5, 1.0 * ppi / 300.0))
        r0 = int(np.floor(r))
        t = r - r0
        e0 = f if r0 == 0 else _erode(sm, r0)
        e1 = _erode(sm, r0 + 1)
        thick = cv2.addWeighted(e0, 1 - t, e1, t, 0)
        a = min(1.0, s * 1.2)
        f = cv2.addWeighted(f, 1 - a, thick, a, 0)
    return f


def _erode(f: np.ndarray, r: int) -> np.ndarray:
    k = 2 * r + 1
    return cv2.erode(f, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k)))


def despeckle(img: np.ndarray, amount: float, ppi: float) -> np.ndarray:
    """Remove isolated dark specks smaller than ~0.6 mm (scaled by amount)."""
    if amount <= 0:
        return img
    s = amount / 100.0
    g = _gray(img)
    # paper estimate that ignores thin lines (a small median would sit on a
    # 1-2 px line and fragment it into "specks")
    bg = estimate_background(g, ppi)
    # downsampling averages a speck with the paper around it, diluting its
    # contrast; lower the detection threshold at low ppi so a 1000px preview
    # finds the same specks as the full-resolution export
    thr = 25.0 * float(np.clip(ppi / 300.0, 0.35, 1.0))
    mask = (g.astype(np.float32) < bg.astype(np.float32) - thr).astype(np.uint8)
    n, labels, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=8)
    if n <= 1:
        return img
    diam_px = 1.0 * s / 25.4 * ppi  # specks up to 1 mm across at full strength
    # + ~0.75 px: resampling/scan blur spreads every speck by about a pixel
    # regardless of resolution, which matters most at preview size
    max_area = np.pi * (diam_px / 2 + 0.75) ** 2
    small = np.zeros(n, bool)
    small[1:] = stats[1:, cv2.CC_STAT_AREA] <= max_area
    if not small.any():
        return img
    # Size alone can't tell a speck from the dot on an i / a full stop. Context
    # can: dots sit right next to letter strokes, dust floats alone. Small
    # marks within ~0.8 mm of a real stroke are kept as ink.
    big = (mask.astype(bool) & ~small[labels]).astype(np.uint8)
    reach = _odd(2 * 0.8 / 25.4 * ppi + 1)
    near = cv2.dilate(big, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (reach, reach))).astype(bool)
    near_ids = np.unique(labels[near & small[labels]])
    small[near_ids] = False
    small[0] = False
    speck = small[labels]
    if not speck.any():
        return img
    # grow past the speck's soft fringe (blur/JPEG halo), else line_darken
    # would re-darken the leftover ring
    g_k = _odd(5 * ppi / 300.0)
    grown = cv2.dilate(speck.astype(np.uint8),
                       cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (g_k, g_k))).astype(bool)
    # ...but never eat into any remaining ink
    keep = (mask.astype(bool) & ~speck).astype(np.uint8)
    keep = cv2.dilate(keep, np.ones((3, 3), np.uint8)).astype(bool)
    speck = grown & ~keep
    clean = cv2.medianBlur(img, _odd(11 * ppi / 300.0))  # local paper colour
    out = img.copy()
    out[speck] = clean[speck]
    return out


def threshold(img: np.ndarray, block: int, offset: float, ppi: float) -> np.ndarray:
    """Adaptive (local mean) B&W threshold. Returns a 2-D uint8 of {0, 255}."""
    g = _gray(img)
    b = _odd(block * ppi / 300.0)
    return cv2.adaptiveThreshold(g, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
                                 cv2.THRESH_BINARY, b, offset)
