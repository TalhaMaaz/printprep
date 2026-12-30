"""The edit pipeline: a pure function (image, recipe, crop, ppi) -> image.

Used by both preview (on ~1000px proxies) and export (full resolution), so
what you see is what you print.

Order is fixed:
  Stage A (expensive, cacheable): straighten/deskew -> crop -> despeckle -> denoise
  Stage B (cheap):  auto-enhance -> whiten background -> tone+WB LUT ->
                    saturation/vibrance -> brilliance (local) -> definition ->
                    sharpen -> line darken -> grayscale -> threshold -> vignette
"""

from __future__ import annotations

from collections import OrderedDict
from threading import Lock

import numpy as np

from .ops import color as colorops
from .ops import detail, geometry, printops, tone
from .recipe import Crop, DeskewAngle, Recipe, hash_dict


class LRU:
    """Tiny thread-safe LRU used for stage-A results and skew estimates."""

    def __init__(self, maxsize: int = 64):
        self.maxsize = maxsize
        self._d: OrderedDict = OrderedDict()
        self._lock = Lock()

    def get(self, k):
        with self._lock:
            if k in self._d:
                self._d.move_to_end(k)
                return self._d[k]
            return None

    def put(self, k, v):
        with self._lock:
            self._d[k] = v
            self._d.move_to_end(k)
            while len(self._d) > self.maxsize:
                self._d.popitem(last=False)


def _stage_a_params(recipe: Recipe, crop: Crop | None) -> dict:
    p = recipe.print
    return {
        "deskew": p.deskew if isinstance(p.deskew, str) else p.deskew.model_dump(),
        "crop": crop.model_dump() if crop else None,
        "despeckle": p.despeckle,
        "nr": recipe.detail.noise_reduction,
    }


def skew_angle(img: np.ndarray, recipe: Recipe, cache: LRU | None = None, key: str | None = None) -> float:
    d = recipe.print.deskew
    if isinstance(d, DeskewAngle):
        return d.angle
    if d == "auto":
        ck = (key, "skew")
        if cache is not None and key is not None:
            hit = cache.get(ck)
            if hit is not None:
                return hit
        a = geometry.estimate_skew(img)
        if cache is not None and key is not None:
            cache.put(ck, a)
        return a
    return 0.0


def stage_a(img: np.ndarray, recipe: Recipe, ppi: float, crop: Crop | None = None,
            cache: LRU | None = None, key: str | None = None) -> np.ndarray:
    params = _stage_a_params(recipe, crop)
    ck = (key, hash_dict(params)) if key is not None else None
    if cache is not None and ck is not None:
        hit = cache.get(ck)
        if hit is not None:
            return hit

    out = img
    angle = skew_angle(img, recipe, cache, key) + (crop.angle if crop else 0.0)
    if abs(angle) > 1e-3:
        out = geometry.rotate(out, angle, geometry.fill_value(out))
    if crop is not None and not crop.is_identity():
        out = geometry.crop_fraction(out, crop)
    out = printops.despeckle(out, recipe.print.despeckle, ppi)
    out = detail.denoise(out, recipe.detail.noise_reduction, ppi)

    if cache is not None and ck is not None:
        cache.put(ck, out)
    return out


def stage_b(img: np.ndarray, recipe: Recipe, ppi: float) -> np.ndarray:
    out = img
    levels, gains = (0.0, 1.0), None
    if recipe.auto_enhance:
        levels, gains = tone.auto_params(out)

    out = printops.whiten_background(out, recipe.print.whiten_background, ppi)

    lut = tone.build_lut(recipe.light, recipe.color, levels, gains)
    if not tone.is_identity_lut(lut):
        out = tone.apply_lut(out, lut)

    out = colorops.saturation_vibrance(out, recipe.color)
    out = detail.clahe_local(out, recipe.light.brilliance / 100.0)
    out = detail.definition(out, recipe.detail.definition, ppi)
    out = detail.sharpen(out, recipe.detail.sharpness, ppi)
    out = printops.line_darken(out, recipe.print.line_darken, ppi)

    if recipe.color.grayscale or recipe.print.threshold.enabled:
        out = colorops.to_gray(out)
    if recipe.print.threshold.enabled:
        t = recipe.print.threshold
        out = printops.threshold(out, t.block, t.offset, ppi)
    else:
        out = detail.vignette(out, recipe.detail.vignette)
    return out


def apply(img: np.ndarray, recipe: Recipe, ppi: float, crop: Crop | None = None,
          cache: LRU | None = None, key: str | None = None) -> np.ndarray:
    """Apply a recipe to an RGB (H,W,3) or gray (H,W) uint8 image.

    Returns uint8 RGB, or 2-D gray when grayscale/threshold is on.
    `ppi` is the image's pixels-per-inch relative to the printed page; all
    spatial radii are scaled by it.
    """
    if recipe.is_identity() and (crop is None or crop.is_identity()):
        return img
    a = stage_a(img, recipe, ppi, crop, cache, key)
    return stage_b(a, recipe, ppi)
