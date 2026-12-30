import cv2
import numpy as np
import pymupdf as fitz
import pytest

from printprep.engine import pipeline, presets, source
from printprep.engine.ops import tone
from printprep.engine.recipe import Crop, Light, Recipe


@pytest.fixture(scope="module")
def scan(samples):
    page = fitz.open(samples["scanned"])[0]
    full, fppi = source.page_pixels(page)
    prox, pppi = source.proxy(page)
    return {"full": full, "fppi": fppi, "proxy": prox, "pppi": pppi}


def _r(d):
    return Recipe.model_validate(d)


def test_identity_returns_input_unchanged(scan):
    img = scan["proxy"]
    assert pipeline.apply(img, Recipe(), scan["pppi"]) is img


def test_deterministic(scan):
    r = presets.get("faint-pages")["recipe"]
    a = pipeline.apply(scan["proxy"], _r(r), scan["pppi"])
    b = pipeline.apply(scan["proxy"], _r(r), scan["pppi"])
    assert np.array_equal(a, b)


@pytest.mark.parametrize("seed", range(20))
def test_tone_lut_monotonic_and_bounded(seed):
    rng = np.random.default_rng(seed)
    vals = {k: float(rng.uniform(-100, 100)) for k in Light.model_fields}
    curve = tone.tone_curve(Light(**vals))
    assert np.all(np.diff(curve) >= 0)
    assert curve.min() >= 0 and curve.max() <= 1


def test_exposure_brightens_and_black_point_darkens():
    mid = np.full((10, 10, 3), 128, np.uint8)
    up = pipeline.apply(mid, _r({"light": {"exposure": 50}}), 100)
    dn = pipeline.apply(mid, _r({"light": {"black_point": 50}}), 100)
    assert up.mean() > 150 and dn.mean() < 110


def test_whiten_background_makes_paper_white(scan):
    out = pipeline.apply(scan["proxy"], _r({"print": {"whiten_background": 100}}), scan["pppi"])
    paper_before = np.median(scan["proxy"])
    paper_after = np.median(out)
    assert paper_before < 215
    assert paper_after >= 250


def test_line_darken_darkens_ink(scan):
    base = _r({"print": {"whiten_background": 80}})
    dark = _r({"print": {"whiten_background": 80, "line_darken": 80}})
    a = pipeline.apply(scan["proxy"], base, scan["pppi"])
    b = pipeline.apply(scan["proxy"], dark, scan["pppi"])
    assert (b < 128).mean() > 2 * (a < 128).mean() + 0.005


def test_threshold_is_bilevel_gray(scan):
    out = pipeline.apply(scan["proxy"], _r({"print": {"threshold": {"enabled": True}}}), scan["pppi"])
    assert out.ndim == 2
    assert set(np.unique(out).tolist()) <= {0, 255}


def test_grayscale_returns_2d(scan):
    out = pipeline.apply(scan["proxy"], _r({"color": {"grayscale": True}}), scan["pppi"])
    assert out.ndim == 2


def test_auto_deskew_recovers_skew(scan):
    # samples are rotated +1.5 deg; correction is -1.5
    a = pipeline.skew_angle(scan["proxy"], _r({"print": {"deskew": "auto"}}))
    assert abs(a - (-1.5)) < 0.3


def test_crop_and_straighten_dimensions(scan):
    out = pipeline.apply(scan["proxy"], Recipe(), scan["pppi"], Crop(x=0.1, y=0.2, w=0.5, h=0.5, angle=2))
    h, w = scan["proxy"].shape[:2]
    assert abs(out.shape[0] - h * 0.5) <= 1 and abs(out.shape[1] - w * 0.5) <= 1


def test_every_control_runs(scan):
    r = _r({
        "auto_enhance": True,
        "light": {k: 30 for k in Light.model_fields},
        "color": {"saturation": 20, "vibrance": 30, "warmth": -20, "tint": 10},
        "detail": {"sharpness": 50, "definition": 50, "noise_reduction": 50, "vignette": 40},
        "print": {"whiten_background": 50, "line_darken": 50, "despeckle": 50, "deskew": "auto"},
    })
    out = pipeline.apply(scan["proxy"], r, scan["pppi"])
    assert out.dtype == np.uint8 and out.shape == scan["proxy"].shape


@pytest.mark.parametrize("slug", ["faint-pages", "clean-bw", "color-worksheet", "coloring-tracing"])
def test_preview_matches_export(scan, slug):
    """Same function at proxy and full resolution => visually the same result."""
    r = _r(presets.get(slug)["recipe"])
    a = pipeline.apply(scan["proxy"], r, scan["pppi"])
    b = pipeline.apply(scan["full"], r, scan["fppi"])
    b = cv2.resize(b, (a.shape[1], a.shape[0]), interpolation=cv2.INTER_AREA)
    diff = np.abs(a.astype(int) - b.astype(int))
    assert diff.mean() < 3.0, f"{slug}: mean abs diff {diff.mean():.2f}"
    assert abs(float(a.mean()) - float(b.mean())) < 2.0


def test_stage_a_cache_hit(scan):
    cache = pipeline.LRU()
    r1 = _r({"print": {"deskew": "auto", "despeckle": 40}, "light": {"exposure": 10}})
    r2 = _r({"print": {"deskew": "auto", "despeckle": 40}, "light": {"exposure": 60}})
    a1 = pipeline.stage_a(scan["proxy"], r1, scan["pppi"], cache=cache, key="p0")
    a2 = pipeline.stage_a(scan["proxy"], r2, scan["pppi"], cache=cache, key="p0")
    assert a1 is a2  # tone change does not invalidate stage A
