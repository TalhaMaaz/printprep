"""Recipe model: a JSON-serialisable bag of edit parameters.

A recipe is applied by `pipeline.apply`. Book-level recipes are layered with
sparse per-page overrides via `merge`.
"""

from __future__ import annotations

import copy
import hashlib
import json
from typing import Any, Literal, Union

from pydantic import BaseModel, ConfigDict, Field

SCHEMA_VERSION = 1


class _M(BaseModel):
    model_config = ConfigDict(extra="ignore")


class Light(_M):
    exposure: float = Field(0, ge=-100, le=100)
    brilliance: float = Field(0, ge=-100, le=100)
    highlights: float = Field(0, ge=-100, le=100)
    shadows: float = Field(0, ge=-100, le=100)
    contrast: float = Field(0, ge=-100, le=100)
    brightness: float = Field(0, ge=-100, le=100)
    black_point: float = Field(0, ge=-100, le=100)


class Color(_M):
    saturation: float = Field(0, ge=-100, le=100)
    vibrance: float = Field(0, ge=-100, le=100)
    warmth: float = Field(0, ge=-100, le=100)
    tint: float = Field(0, ge=-100, le=100)
    grayscale: bool = False


class Detail(_M):
    sharpness: float = Field(0, ge=0, le=100)
    definition: float = Field(0, ge=0, le=100)
    noise_reduction: float = Field(0, ge=0, le=100)
    vignette: float = Field(0, ge=-100, le=100)


class DeskewAngle(_M):
    angle: float = Field(0, ge=-45, le=45)


class Threshold(_M):
    enabled: bool = False
    block: int = Field(31, ge=3, le=255)  # neighbourhood size in px @ 300 ppi
    offset: float = Field(10, ge=-50, le=50)


class PrintOps(_M):
    whiten_background: float = Field(0, ge=0, le=100)
    line_darken: float = Field(0, ge=0, le=100)
    despeckle: float = Field(0, ge=0, le=100)
    deskew: Union[Literal["off", "auto"], DeskewAngle] = "off"
    threshold: Threshold = Threshold()


class Recipe(_M):
    schema_: int = Field(SCHEMA_VERSION, alias="schema")
    auto_enhance: bool = False
    light: Light = Light()
    color: Color = Color()
    detail: Detail = Detail()
    print: PrintOps = PrintOps()

    model_config = ConfigDict(extra="ignore", populate_by_name=True)

    # ---- helpers -------------------------------------------------------
    def to_dict(self) -> dict[str, Any]:
        return self.model_dump(by_alias=True, mode="json")

    def is_identity(self) -> bool:
        """True when applying this recipe would not change any pixel."""
        return self.to_dict() == Recipe().to_dict()

    def stable_hash(self) -> str:
        return hash_dict(self.to_dict())


class Crop(_M):
    """Crop rectangle as fractions of the (unrotated) page, plus straighten angle."""

    x: float = Field(0, ge=0, le=1)
    y: float = Field(0, ge=0, le=1)
    w: float = Field(1, gt=0, le=1)
    h: float = Field(1, gt=0, le=1)
    angle: float = Field(0, ge=-45, le=45)
    # shape chosen with an aspect button (paper width / height); pages of other sizes get
    # the same shape via crop.fit_to_page. None = a free crop.
    ratio: float | None = Field(None, gt=0)

    def is_identity(self) -> bool:
        return (
            self.x == 0 and self.y == 0 and self.w == 1 and self.h == 1 and self.angle == 0
        )


def hash_dict(d: Any) -> str:
    return hashlib.sha1(json.dumps(d, sort_keys=True).encode()).hexdigest()[:16]


def deep_merge(base: dict, override: dict | None) -> dict:
    """Return base with override layered on top (override wins, recursively)."""
    out = copy.deepcopy(base)
    if not override:
        return out
    for k, v in override.items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = deep_merge(out[k], v)
        else:
            out[k] = copy.deepcopy(v)
    return out


def merge(book: Recipe | dict | None, override: dict | None) -> Recipe:
    base = book.to_dict() if isinstance(book, Recipe) else (book or Recipe().to_dict())
    return Recipe.model_validate(deep_merge(base, override))


def diff(base: Recipe, edited: Recipe) -> dict:
    """Sparse override dict containing only fields that differ from base."""

    def _diff(a: dict, b: dict) -> dict:
        out = {}
        for k, bv in b.items():
            av = a.get(k)
            if isinstance(av, dict) and isinstance(bv, dict):
                sub = _diff(av, bv)
                if sub:
                    out[k] = sub
            elif av != bv:
                out[k] = bv
        return out

    return _diff(base.to_dict(), edited.to_dict())


def needs_pixels(recipe: Recipe) -> bool:
    return not recipe.is_identity()
