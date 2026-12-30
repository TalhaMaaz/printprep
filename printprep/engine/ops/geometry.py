"""Deskew detection and rotate + crop."""

from __future__ import annotations

import cv2
import numpy as np

from ..recipe import Crop


def _ink_mask(img: np.ndarray, long_side: int = 1000) -> np.ndarray:
    g = img if img.ndim == 2 else cv2.cvtColor(img, cv2.COLOR_RGB2GRAY)
    h, w = g.shape
    s = long_side / max(h, w)
    if s < 1:
        g = cv2.resize(g, (int(w * s), int(h * s)), interpolation=cv2.INTER_AREA)
    g = cv2.GaussianBlur(g, (3, 3), 0)
    # local threshold copes with faint ink on gray paper
    m = cv2.adaptiveThreshold(g, 255, cv2.ADAPTIVE_THRESH_MEAN_C, cv2.THRESH_BINARY_INV, 25, 12)
    # ignore borders (scanner edges)
    bh, bw = int(m.shape[0] * 0.04), int(m.shape[1] * 0.04)
    m[:bh] = 0
    m[-bh:] = 0
    m[:, :bw] = 0
    m[:, -bw:] = 0
    return m


def _profile_score(mask: np.ndarray, angle: float) -> float:
    h, w = mask.shape
    m = cv2.getRotationMatrix2D((w / 2, h / 2), angle, 1.0)
    r = cv2.warpAffine(mask, m, (w, h), flags=cv2.INTER_NEAREST)
    prof = r.sum(axis=1, dtype=np.float64)
    return float(np.var(prof))


def estimate_skew(img: np.ndarray, max_angle: float = 5.0) -> float:
    """Return the rotation (degrees, cv2 convention: + = counter-clockwise)
    that makes text lines horizontal. Projection-profile search, coarse->fine.
    Always computed on a fixed-size view, so preview and export agree."""
    mask = _ink_mask(img)
    if mask.mean() < 0.5:  # essentially no ink
        return 0.0
    coarse = np.arange(-max_angle, max_angle + 1e-6, 0.5)
    best = max(coarse, key=lambda a: _profile_score(mask, a))
    fine = np.arange(best - 0.5, best + 0.5 + 1e-6, 0.05)
    best = max(fine, key=lambda a: _profile_score(mask, a))
    return float(round(best, 2))


def rotate(img: np.ndarray, angle: float, fill: int | tuple = 255) -> np.ndarray:
    """Rotate about the centre keeping the same canvas size (straighten)."""
    if abs(angle) < 1e-3:
        return img
    h, w = img.shape[:2]
    m = cv2.getRotationMatrix2D((w / 2, h / 2), angle, 1.0)
    if img.ndim == 2:
        border = fill if isinstance(fill, int) else int(np.mean(fill))
    else:
        border = (fill,) * 3 if isinstance(fill, int) else fill
    return cv2.warpAffine(img, m, (w, h), flags=cv2.INTER_CUBIC,
                          borderMode=cv2.BORDER_CONSTANT, borderValue=border)


def crop_fraction(img: np.ndarray, crop: Crop) -> np.ndarray:
    h, w = img.shape[:2]
    x0 = int(round(crop.x * w))
    y0 = int(round(crop.y * h))
    x1 = min(w, int(round((crop.x + crop.w) * w)))
    y1 = min(h, int(round((crop.y + crop.h) * h)))
    if x1 - x0 < 2 or y1 - y0 < 2:
        return img
    return img[y0:y1, x0:x1]


def fill_value(img: np.ndarray) -> int | tuple[int, int, int]:
    """Border fill for rotation: the paper colour (per channel), estimated as
    the median of the brightest 20% of pixels."""
    v = img[::8, ::8]
    g = v if v.ndim == 2 else v.mean(axis=2)
    bright = g >= np.percentile(g, 80)
    if img.ndim == 2:
        return int(np.median(v[bright]))
    return tuple(int(c) for c in np.median(v[bright], axis=0))
