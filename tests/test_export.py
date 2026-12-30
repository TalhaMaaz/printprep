"""End-to-end: crop, rebuild, compress, export, CLI."""

import threading

import numpy as np
import pymupdf as fitz
import pytest

from printprep.cli import main as cli_main
from printprep.cli import parse_pages
from printprep.engine import presets
from printprep.engine.compress import compress
from printprep.engine.crop import fit_to_page
from printprep.engine.export import Cancelled, export
from printprep.engine.impose import Imposition
from printprep.engine.project import PageState, new_project, sha256_file
from printprep.engine.recipe import Crop, Recipe

from .conftest import render


def project_for(path, **kw):
    n = len(fitz.open(path))
    p = new_project(path, n)
    for k, v in kw.items():
        setattr(p, k, v)
    return p


# ---------------------------------------------------------------- crop

def test_digital_crop_is_lossless_cropbox(samples, tmp_path):
    p = project_for(samples["digital"])
    p.book.crop = Crop(x=0.1, y=0.1, w=0.5, h=0.5)
    p.compression.preset = "none"
    out = tmp_path / "c.pdf"
    export(p, out, workers=1)
    d = fitz.open(out)
    src = fitz.open(samples["digital"])[0].rect
    assert abs(d[0].rect.width - src.width * 0.5) < 1
    assert len(d[0].get_images()) == 0      # still vector, not rasterised
    assert d[0].get_text().strip()        # text still there


# a square drawn on a 588.2 x 612.2 page; same numbers as web/src/lib/edits.test.ts
SQUARE = dict(x=0.1, y=0.2, w=0.6, h=0.6 * 588.2 / 612.2, ratio=1)


@pytest.mark.parametrize("size, expect", [
    ((588.2, 612.2), (0.1, 0.2, 0.6, 0.5764782750735054)),
    ((566.2, 582.8), (0.10165968687519927, 0.1983965066320475, 0.5966806262496015, 0.5796852618094104)),
    ((420, 595), (0.049997666503321936, 0.24117866683321518, 0.7000046669933562, 0.494120941407075)),
    ((842, 595), (0.1528050812603041, 0.13842716849671233, 0.49438983747939186, 0.6996239380800807)),
])
def test_crop_shape_fits_each_page_size(size, expect):
    c = fit_to_page(Crop(**SQUARE), *size)
    assert (c.x, c.y, c.w, c.h) == pytest.approx(expect, abs=1e-9)
    assert c.w * size[0] / (c.h * size[1]) == pytest.approx(1, abs=1e-6)
    free = Crop(x=0.1, y=0.1, w=0.5, h=0.5)
    assert fit_to_page(free, *size) is free


def test_square_crop_stays_square_on_mixed_page_sizes(tmp_path):
    sizes = [(588.2, 612.2), (566.2, 582.8), (420, 595), (842, 595)]
    src = tmp_path / "mixed-sizes.pdf"
    d = fitz.open()
    for w, h in sizes:
        d.new_page(width=w, height=h).insert_text((40, 60), "x")
    d.save(src)
    p = project_for(src)
    p.book.crop = Crop(**SQUARE)
    p.compression.preset = "none"
    out = tmp_path / "sq.pdf"
    export(p, out, workers=1)
    for page in fitz.open(out):
        assert page.rect.width / page.rect.height == pytest.approx(1, abs=0.01)


def test_plain_crop_on_scan_is_lossless_cropbox(samples, tmp_path):
    p = project_for(samples["scanned"])
    p.pages = {0: PageState(crop=Crop(x=0, y=0, w=0.5, h=0.25))}
    p.excluded = [1, 2, 3, 4, 5]
    p.compression.preset = "none"
    out = tmp_path / "c.pdf"
    export(p, out, workers=1)
    d = fitz.open(out)
    assert abs(d[0].rect.width - 420 * 0.5) < 1 and abs(d[0].rect.height - 595 * 0.25) < 1
    assert d[0].get_image_info()[0]["width"] == 1166  # original image untouched


def test_edited_page_is_rendered_at_print_resolution(samples, tmp_path):
    p = project_for(samples["scanned"])
    p.pages = {0: PageState(override={"print": {"whiten_background": 50}},
                            crop=Crop(x=0, y=0, w=0.5, h=0.25))}
    p.excluded = [1, 2, 3, 4, 5]
    p.compression.preset = "none"
    out = tmp_path / "c.pdf"
    export(p, out, workers=1)
    d = fitz.open(out)
    info = d[0].get_image_info()[0]
    ppi = info["width"] / (d[0].rect.width / 72)
    assert abs(ppi - 300) < 3
    assert abs(d[0].rect.width - 420 * 0.5) < 1


# ---------------------------------------------------------------- export

def test_original_never_modified(samples, tmp_path):
    before = sha256_file(samples["mixed"])
    p = project_for(samples["mixed"])
    p.book.recipe = Recipe.model_validate(presets.get("faint-pages")["recipe"])
    p.imposition = Imposition(mode="booklet")
    export(p, tmp_path / "o.pdf", workers=1)
    assert sha256_file(samples["mixed"]) == before


def test_refuses_to_overwrite_source(samples):
    p = project_for(samples["digital"])
    with pytest.raises(ValueError):
        export(p, samples["digital"])


def test_selection_excludes_pages(samples, tmp_path):
    p = project_for(samples["digital"])
    p.excluded = [0, 2]
    p.compression.preset = "none"
    res = export(p, tmp_path / "o.pdf", workers=1)
    d = fitz.open(res.path)
    assert len(d) == 3
    assert "Worksheet 2" in d[0].get_text() and "Worksheet 4" in d[1].get_text()


def test_untouched_digital_pages_keep_text(samples, tmp_path):
    p = project_for(samples["mixed"])
    p.compression.preset = "balanced"
    res = export(p, tmp_path / "o.pdf", workers=1)
    d = fitz.open(res.path)
    assert "Worksheet 2" in d[1].get_text()


def test_per_page_override_only_affects_that_page(samples, tmp_path):
    p = project_for(samples["scanned"])
    p.excluded = [2, 3, 4, 5]
    p.pages = {1: PageState(override={"print": {"whiten_background": 100}})}
    p.compression.preset = "none"
    out = tmp_path / "o.pdf"
    export(p, out, workers=1)
    a, b = render(out, 0), render(out, 1)
    assert np.median(b) > np.median(a) + 20


def test_booklet_export_mixed(samples, tmp_path):
    p = project_for(samples["mixed"])  # 7 pages -> 8 -> 2 sheets
    p.imposition = Imposition(mode="booklet")
    res = export(p, tmp_path / "b.pdf", workers=1)
    assert res.pages_out == 4 and res.sheets == 2


def test_parallel_matches_serial(samples, tmp_path):
    p = project_for(samples["mixed"])
    p.book.recipe = Recipe.model_validate(presets.get("faint-pages")["recipe"])
    p.compression.preset = "none"
    a = export(p, tmp_path / "s.pdf", workers=1)
    b = export(p, tmp_path / "p.pdf", workers=2)
    assert a.pages_out == b.pages_out
    for i in range(a.pages_out):
        assert np.abs(render(a.path, i).astype(int) - render(b.path, i).astype(int)).max() <= 1


def test_cancel(samples, tmp_path):
    ev = threading.Event()
    ev.set()
    p = project_for(samples["scanned"])
    p.book.recipe = Recipe.model_validate({"print": {"whiten_background": 50}})
    with pytest.raises(Cancelled):
        export(p, tmp_path / "x.pdf", workers=1, cancel=ev)
    assert not (tmp_path / "x.pdf").exists()


# ---------------------------------------------------------------- compression

def test_compression_shrinks_and_preserves_pages(samples, tmp_path):
    p = project_for(samples["scanned"])
    p.book.recipe = Recipe.model_validate(presets.get("faint-pages")["recipe"])
    p.compression.preset = "none"
    unc = tmp_path / "u.pdf"
    export(p, unc, workers=1)
    for preset in ("small", "balanced", "high"):
        out = tmp_path / f"{preset}.pdf"
        rep = compress(unc, out, preset)
        assert rep.after < rep.before, preset
        assert len(fitz.open(out)) == len(fitz.open(unc))


def test_bw_uses_g4_with_correct_polarity(samples, tmp_path):
    p = project_for(samples["scanned"])
    p.book.recipe = Recipe.model_validate(presets.get("clean-bw")["recipe"])
    out = tmp_path / "bw.pdf"
    res = export(p, out, workers=1)
    d = fitz.open(out)
    assert d[0].get_images(full=True)[0][8] in ("CCITTFaxDecode", "JBIG2Decode")
    img = render(out, 0)
    assert (img > 200).mean() > 0.9   # mostly white paper, not inverted
    assert res.size_final < res.size_original / 5


def test_dpi_downsample(samples, tmp_path):
    p = project_for(samples["scanned"])
    p.book.recipe = Recipe.model_validate({"print": {"whiten_background": 50}})
    p.compression.preset = "small"
    p.compression.dpi = 100
    out = tmp_path / "d.pdf"
    export(p, out, workers=1)
    info = fitz.open(out)[0].get_image_info()[0]
    ppi = info["width"] / ((info["bbox"][2] - info["bbox"][0]) / 72)
    assert ppi < 105


# ---------------------------------------------------------------- CLI

def test_parse_pages():
    assert parse_pages("1-3,7,10-", 12) == [0, 1, 2, 6, 9, 10, 11]
    assert parse_pages(None, 3) == [0, 1, 2]
    with pytest.raises(ValueError):
        parse_pages("50-60", 10)


def test_cli_end_to_end(samples, tmp_path, capsys):
    out = tmp_path / "cli.pdf"
    rc = cli_main([str(samples["mixed"]), "--preset", "clean-bw", "--pages", "1-6", "--booklet",
                   "--compress", "balanced", "-o", str(out), "--workers", "1"])
    assert rc == 0 and out.exists()
    assert len(fitz.open(out)) == 4  # 6 pages -> padded 8 -> 2 sheets -> 4 sides


def test_booklet_trim_survives_export_and_compression(samples, tmp_path):
    p = project_for(samples["mixed"])
    p.imposition = Imposition(mode="booklet", trim={"top": 0.1, "bottom": 0.1})
    p.compression.preset = "balanced"
    res = export(p, tmp_path / "t.pdf", workers=1)
    d = fitz.open(res.path)
    full_h = 595.28  # A4 landscape height
    assert all(abs(pg.rect.height - full_h * 0.8) < 1 for pg in d)
