"""Spatial detail ops. Every radius is expressed at 300 ppi and scaled by the
actual ppi, so a 1000px preview looks like the 300 DPI export."""

from __future__ import annotations

from functools import lru_cache

import cv2
import numpy as np


def _scale(ppi: float) -> float:
    return ppi / 300.0


def _luma_op(img: np.ndarray, fn) -> np.ndarray:
    """Apply fn to luminance only (keeps colours from shifting)."""
    if img.ndim == 2:
        return fn(img)
    lab = cv2.cvtColor(img, cv2.COLOR_RGB2LAB)
    lab[..., 0] = fn(lab[..., 0])
    return cv2.cvtColor(lab, cv2.COLOR_LAB2RGB)


def unsharp(img: np.ndarray, sigma: float, amount: float) -> np.ndarray:
    if amount <= 0:
        return img

    def fn(ch: np.ndarray) -> np.ndarray:
        blur = cv2.GaussianBlur(ch, (0, 0), max(sigma, 0.3))
        return cv2.addWeighted(ch, 1 + amount, blur, -amount, 0)

    return _luma_op(img, fn)


def sharpen(img: np.ndarray, amount: float, ppi: float) -> np.ndarray:
    """Sharpness 0..100: fine-radius unsharp mask."""
    return unsharp(img, 1.0 * _scale(ppi), amount / 100.0 * 1.5)


def definition(img: np.ndarray, amount: float, ppi: float) -> np.ndarray:
    """Definition 0..100: large-radius unsharp mask = midtone local contrast."""
    return unsharp(img, 20.0 * _scale(ppi), amount / 100.0 * 0.6)


def clahe_local(img: np.ndarray, strength: float) -> np.ndarray:
    """Brilliance local component. CLAHE with a fixed tile GRID (not tile size),
    so the result is resolution independent. strength in [-1, 1]."""
    if strength <= 0:
        return img
    clahe = cv2.createCLAHE(clipLimit=1.0 + 2.0 * strength, tileGridSize=(8, 8))

    def fn(ch: np.ndarray) -> np.ndarray:
        eq = clahe.apply(ch)
        return cv2.addWeighted(ch, 1 - 0.5 * strength, eq, 0.5 * strength, 0)

    return _luma_op(img, fn)


def denoise(img: np.ndarray, amount: float, ppi: float) -> np.ndarray:
    """Noise reduction 0..100: edge-preserving bilateral filter."""
    if amount <= 0:
        return img
    s = amount / 100.0
    sigma_space = max(1.0, 3.0 * _scale(ppi))
    d = int(max(3, round(sigma_space * 2)) | 1)
    return cv2.bilateralFilter(img, d, 10 + 50 * s, sigma_space)


def vignette(img: np.ndarray, amount: float) -> np.ndarray:
    """Vignette -100..100: + darkens corners, - lightens them."""
    if not amount:
        return img
    h, w = img.shape[:2]
    # keep factor (x255) as uint8: 255 at centre .. 255*(1-0.6k) at corners
    keep = cv2.convertScaleAbs(_radial(h, w), alpha=-255 * 0.6 * abs(amount) / 100.0, beta=255)
    if img.ndim == 3:
        keep = cv2.merge([keep, keep, keep])
    if amount > 0:   # darken corners
        return cv2.multiply(img, keep, scale=1 / 255.0)
    inv = cv2.bitwise_not(img)  # lighten corners toward white
    return cv2.bitwise_not(cv2.multiply(inv, keep, scale=1 / 255.0))


@lru_cache(maxsize=8)
def _radial(h: int, w: int) -> np.ndarray:
    yy = (np.linspace(-1, 1, h, dtype=np.float32) ** 2)[:, None]
    xx = (np.linspace(-1, 1, w, dtype=np.float32) ** 2)[None, :]
    r2 = np.clip((xx + yy) / 2.0, 0, 1)
    r2.setflags(write=False)
    return r2
