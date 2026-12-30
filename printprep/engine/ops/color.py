"""Saturation, vibrance, grayscale.

Chroma is scaled in CIELAB (a*, b* around neutral), which keeps lightness
fixed - closer to how Photos behaves than RGB-space saturation - and is fast:
an 8-bit Lab round trip plus a few single-channel float ops.
"""

from __future__ import annotations

import cv2
import numpy as np

from ..recipe import Color


def saturation_vibrance(img: np.ndarray, color: Color) -> np.ndarray:
    if img.ndim == 2 or (not color.saturation and not color.vibrance):
        return img
    lab = cv2.cvtColor(img, cv2.COLOR_RGB2LAB)
    L, a, b = cv2.split(lab)
    a = a.astype(np.float32) - 128.0
    b = b.astype(np.float32) - 128.0
    factor: float | np.ndarray = 1.0 + color.saturation / 100.0
    if color.vibrance:
        chroma = cv2.magnitude(a, b)                       # 0 .. ~130
        muted = 1.0 - np.minimum(chroma * (1 / 60.0), 1.0)  # 1 = gray, 0 = vivid
        factor = factor + (color.vibrance / 100.0) * muted
    a = cv2.multiply(a, factor) if not np.isscalar(factor) else a * factor
    b = cv2.multiply(b, factor) if not np.isscalar(factor) else b * factor
    a = np.clip(a + 128.0, 0, 255).astype(np.uint8)
    b = np.clip(b + 128.0, 0, 255).astype(np.uint8)
    return cv2.cvtColor(cv2.merge([L, a, b]), cv2.COLOR_LAB2RGB)


def to_gray(img: np.ndarray) -> np.ndarray:
    if img.ndim == 2:
        return img
    return cv2.cvtColor(img, cv2.COLOR_RGB2GRAY)
