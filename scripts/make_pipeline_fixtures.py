"""Reference outputs of the Python edit pipeline, for the in-browser port.

web/src/engine/pipeline.parity.test.ts runs the TypeScript pipeline on the same
inputs and checks it matches. Re-run after changing the Python pipeline:

    .venv/bin/python scripts/make_pipeline_fixtures.py
"""
import gzip
import json
from pathlib import Path

import numpy as np
import pymupdf as fitz

from printprep.engine import pipeline, presets
from printprep.engine.recipe import Crop, merge
from printprep.samples import make_samples

OUT = Path(__file__).resolve().parents[1] / "web" / "src" / "engine" / "fixtures"
LONG = 520  # small, but large enough for every op to do real work


def render(pdf: Path, page: int):
    with fitz.open(pdf) as d:
        p = d[page]
        s = LONG / max(p.rect.width, p.rect.height)
        pix = p.get_pixmap(matrix=fitz.Matrix(s, s), colorspace=fitz.csRGB, alpha=False)
        img = np.frombuffer(pix.samples, np.uint8).reshape(pix.h, pix.w, 3).copy()
        return img, pix.w / (p.rect.width / 72.0)


def save(name: str, img: np.ndarray) -> dict:
    (OUT / f"{name}.raw.gz").write_bytes(gzip.compress(np.ascontiguousarray(img).tobytes(), 9))
    return {"file": f"{name}.raw.gz", "shape": list(img.shape)}


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    for f in OUT.glob("*"):
        f.unlink()
    samples = make_samples(Path(__file__).resolve().parents[1] / "samples")
    inputs = {"scan": render(samples["scanned"], 0), "mixed": render(samples["mixed"], 1)}
    builtin = {p["slug"]: p["recipe"] for p in presets.list_presets() if p["builtin"]}
    cases = [
        ("exposure", "mixed", {"light": {"exposure": 40}}, None),
        ("exposure_neg", "mixed", {"light": {"exposure": -60}}, None),
        ("contrast_bp", "scan", {"light": {"contrast": 60, "black_point": 35}}, None),
        ("contrast_neg", "mixed", {"light": {"contrast": -50, "black_point": -40}}, None),
        ("shadows_hl", "mixed", {"light": {"shadows": -30, "highlights": 30, "brightness": 20}}, None),
        ("brilliance", "scan", {"light": {"brilliance": 60}}, None),
        ("warmth_tint", "mixed", {"color": {"warmth": 50, "tint": -30}}, None),
        ("saturation", "mixed", {"color": {"saturation": 50, "vibrance": 40}}, None),
        ("desaturate", "mixed", {"color": {"saturation": -70}}, None),
        ("grayscale", "mixed", {"color": {"grayscale": True}}, None),
        ("sharpness", "scan", {"detail": {"sharpness": 60}}, None),
        ("definition", "scan", {"detail": {"definition": 70}}, None),
        ("denoise", "scan", {"detail": {"noise_reduction": 50}}, None),
        ("vignette", "mixed", {"detail": {"vignette": 60}}, None),
        ("vignette_neg", "mixed", {"detail": {"vignette": -50}}, None),
        ("whiten", "scan", {"print": {"whiten_background": 80}}, None),
        ("line_darken", "scan", {"print": {"line_darken": 70}}, None),
        ("despeckle", "scan", {"print": {"despeckle": 80}}, None),
        ("threshold", "scan", {"print": {"threshold": {"enabled": True, "block": 31, "offset": 10}}}, None),
        ("auto", "scan", {"auto_enhance": True}, None),
        ("deskew", "scan", {"print": {"deskew": "auto"}}, None),
        ("crop", "mixed", {}, {"x": 0.1, "y": 0.05, "w": 0.8, "h": 0.85, "angle": 2.0}),
        ("preset_faint", "scan", builtin["faint-pages"], None),
        ("preset_cleanbw", "scan", builtin["clean-bw"], None),
        ("preset_color", "mixed", builtin["color-worksheet"], None),
        ("preset_coloring", "scan", builtin["coloring-tracing"], None),
    ]
    meta = {"inputs": {}, "cases": []}
    for k, (img, ppi) in inputs.items():
        meta["inputs"][k] = {**save(f"in_{k}", img), "ppi": ppi}
    for name, inp, recipe, crop in cases:
        img, ppi = inputs[inp]
        r = merge(None, recipe)
        c = Crop.model_validate(crop) if crop else None
        out = pipeline.apply(img, r, ppi, c)
        meta["cases"].append({"name": name, "input": inp, "recipe": r.to_dict(), "crop": crop, **save(f"out_{name}", out)})
    (OUT / "pipeline.json").write_text(json.dumps(meta, indent=1))
    total = sum(f.stat().st_size for f in OUT.iterdir())
    print(f"{len(cases)} cases, {total / 1e6:.1f} MB in {OUT}")


if __name__ == "__main__":
    main()
