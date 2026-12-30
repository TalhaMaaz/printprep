"""Global tone: every slider in the Light section (plus white balance and
auto-levels) is folded into ONE 256-entry per-channel LUT, applied with a single
cv2.LUT call. This is what keeps slider drags cheap.

All curves operate on x in [0, 1] (gamma-encoded sRGB values).
"""

from __future__ import annotations

import cv2
import numpy as np

from ..recipe import Color, Light

X = np.linspace(0.0, 1.0, 256, dtype=np.float64)


def _smoothstep(e0: float, e1: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def tone_curve(light: Light, levels: tuple[float, float] = (0.0, 1.0)) -> np.ndarray:
    """Return the 256-entry luminance curve for the Light section."""
    x = X.copy()

    # 0. auto-levels stretch (from auto-enhance)
    lo, hi = levels
    if (lo, hi) != (0.0, 1.0):
        x = np.clip((x - lo) / max(hi - lo, 1e-3), 0, 1)

    # 1. exposure: gain in linear light, ±100 => ±2 stops
    if light.exposure:
        lin = x ** 2.2 * 2.0 ** (light.exposure / 50.0)
        x = np.clip(lin, 0, 1) ** (1 / 2.2)

    # 2. shadows / highlights / brilliance (global part).
    #    Bump functions vanish at 0 and 1, so true black/white stay put.
    bump = x * (1 - x)
    w_sh = 1 - _smoothstep(0.0, 0.65, x)
    w_hi = _smoothstep(0.35, 1.0, x)
    b = light.brilliance / 100.0
    sh = light.shadows / 100.0 + 0.6 * b
    hl = light.highlights / 100.0 - 0.4 * b
    x = x + 1.2 * sh * w_sh * bump + 1.2 * hl * w_hi * bump

    # 3. brightness: midtone gamma, endpoints fixed
    if light.brightness:
        x = np.clip(x, 0, 1) ** (2.0 ** (-light.brightness / 100.0))

    # 4. contrast: blend toward smoothstep (S-curve) or toward mid-gray
    k = light.contrast / 100.0
    if k > 0:
        s = x * x * (3 - 2 * x)
        x = x + k * (np.clip(s, 0, 1) - x)
    elif k < 0:
        x = x + (-k) * 0.5 * (0.5 - x)

    # 5. black point: + crushes darks to black (great for faint print), - lifts them
    bp = light.black_point / 100.0
    if bp > 0:
        b0 = 0.5 * bp
        x = (x - b0) / (1 - b0)
    elif bp < 0:
        b0 = -0.15 * bp
        x = b0 + x * (1 - b0)

    x = np.clip(x, 0, 1)
    return np.maximum.accumulate(x)  # guarantee monotonic


def wb_gains(color: Color, auto_gains: np.ndarray | None = None) -> np.ndarray:
    """Per-channel (R, G, B) gains for warmth/tint (+ auto white balance)."""
    g = np.ones(3)
    if auto_gains is not None:
        g = g * auto_gains
    w = color.warmth / 100.0
    t = color.tint / 100.0
    g = g * np.array([1 + 0.12 * w, 1 - 0.10 * t, 1 - 0.12 * w])
    return g


def build_lut(light: Light, color: Color, levels=(0.0, 1.0), auto_gains=None) -> np.ndarray:
    """256x1x3 uint8 LUT (RGB channel order): white balance then tone curve."""
    curve = tone_curve(light, levels)
    gains = wb_gains(color, auto_gains)
    lut = np.empty((256, 1, 3), np.uint8)
    for c in range(3):
        xin = np.clip(X * gains[c], 0, 1)
        lut[:, 0, c] = np.round(np.interp(xin, X, curve) * 255).astype(np.uint8)
    return lut


def is_identity_lut(lut: np.ndarray) -> bool:
    return bool(np.array_equal(lut[:, 0, 0], np.arange(256)) and
                np.array_equal(lut[:, 0, 1], np.arange(256)) and
                np.array_equal(lut[:, 0, 2], np.arange(256)))


def apply_lut(img: np.ndarray, lut: np.ndarray) -> np.ndarray:
    if img.ndim == 2:
        return cv2.LUT(img, lut[:, 0, 1].copy())  # green-channel curve for gray
    return cv2.LUT(img, lut)


# ---------------------------------------------------------------- auto-enhance

def _stats_view(img: np.ndarray) -> np.ndarray:
    """Downsample to a fixed size so stats are identical for preview and export."""
    h, w = img.shape[:2]
    s = 400 / max(h, w)
    if s < 1:
        img = cv2.resize(img, (max(1, int(w * s)), max(1, int(h * s))), interpolation=cv2.INTER_AREA)
    return img


def auto_params(img: np.ndarray) -> tuple[tuple[float, float], np.ndarray]:
    """Auto-levels (black/white percentiles) + paper-based white balance gains."""
    v = _stats_view(img)
    gray = v if v.ndim == 2 else cv2.cvtColor(v, cv2.COLOR_RGB2GRAY)
    lo = float(np.percentile(gray, 0.5)) / 255
    hi = float(np.percentile(gray, 99.0)) / 255
    lo = min(lo, 0.25)
    hi = max(hi, lo + 0.3)
    gains = np.ones(3)
    if v.ndim == 3:
        bright = gray >= np.percentile(gray, 85)
        paper = v[bright].reshape(-1, 3).astype(np.float64).mean(axis=0)
        if paper.min() > 40:
            gains = paper.mean() / paper
            gains = np.clip(gains, 0.8, 1.25)
    return (lo, hi), gains
