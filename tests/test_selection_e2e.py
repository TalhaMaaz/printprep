"""End-to-end: page selection -> exported booklet -> fold it -> does it read right?

Builds a book whose pages say "P1".."Pn", exports booklets for many selections,
reads the labels back out of the printed sheets (left/right half, undoing the
180-degree rotation of long-edge backs), folds the sheets in code and checks
the reading order: the selected pages in order, blanks only where chosen.
"""

import random
import re

import pymupdf as fitz
import pytest

from printprep.engine.export import export
from printprep.engine.impose import Imposition
from printprep.engine.project import new_project


@pytest.fixture(scope="module")
def labelled(tmp_path_factory):
    def make(n: int):
        path = tmp_path_factory.mktemp("book") / f"book{n}.pdf"
        doc = fitz.open()
        for i in range(1, n + 1):
            pg = doc.new_page(width=420, height=595)
            pg.insert_text((150, 300), f"P{i}", fontsize=48)
        doc.save(path)
        return path
    return make


def read_booklet(pdf_path, long_edge: bool = False) -> list[str | None]:
    """Fold the exported sheets back into reading order. With long-edge duplex
    the backs are printed upside down, so their halves are swapped on the PDF."""
    d = fitz.open(pdf_path)
    sides = []
    for k, page in enumerate(d):
        W = page.rect.width
        slot = [None, None]
        for w in page.get_text("words"):
            if not re.fullmatch(r"P(\d+)", w[4]):
                continue
            right = (w[0] + w[2]) / 2 > W / 2
            if long_edge and k % 2 == 1:
                right = not right
            slot[1 if right else 0] = w[4]
        sides.append(slot)
    total = len(sides) * 2
    order: list[str | None] = [None] * total
    for k, (a, b) in enumerate(sides):
        s = k // 2
        if k % 2 == 0:  # front: [total-1-2s | 2s]
            order[total - 1 - 2 * s], order[2 * s] = a, b
        else:           # back:  [2s+1 | total-2-2s]
            order[2 * s + 1], order[total - 2 - 2 * s] = a, b
    return order


def expected(selected_1based: list[int], blanks: str) -> list[str | None]:
    labels = [f"P{i}" for i in selected_1based]
    n = len(labels)
    pad = (-n) % 4
    if blanks == "before_last" and pad and n >= 2:
        return labels[:-1] + [None] * pad + [labels[-1]]
    return labels + [None] * pad


def run(path, n, excluded, blanks="end", duplex="short", tmp=None):
    p = new_project(path, n)
    p.excluded = sorted(excluded)
    p.imposition = Imposition(mode="booklet", blanks=blanks, duplex=duplex)
    p.compression.preset = "none"
    out = tmp / f"o_{blanks}_{duplex}_{'-'.join(map(str, sorted(excluded))) or 'all'}.pdf"
    export(p, out, workers=1)
    return read_booklet(out)


CASES = [
    (24, set()),                      # whole book
    (24, {21, 22, 23}),               # drop the last three (0-based)
    (24, {16, 17}),                   # drop a pair in the middle
    (24, {8}),                        # drop one page in the middle
    (24, {0}),                        # drop the front cover
    (24, {1, 2, 22}),                 # inside-cover pages and one near the end
    (7, set()), (5, {2}), (9, {0, 8}),
]


@pytest.mark.parametrize("n,excluded", CASES)
@pytest.mark.parametrize("blanks", ["end", "before_last"])
def test_booklet_reads_in_order(labelled, tmp_path, n, excluded, blanks):
    if blanks == "before_last" and not (-(n - len(excluded))) % 4:
        pytest.skip("no padding -> both modes identical")
    path = labelled(n)
    sel = [i + 1 for i in range(n) if i not in excluded]
    assert run(path, n, excluded, blanks, "short", tmp_path) == expected(sel, blanks)


def test_long_edge_backs_still_read_in_order(labelled, tmp_path):
    n, ex = 24, {3, 9, 10}
    path = labelled(n)
    sel = [i + 1 for i in range(n) if i not in ex]
    for blanks in ("end", "before_last"):
        out = tmp_path / f"long_{blanks}.pdf"
        p = new_project(path, n)
        p.excluded = sorted(ex)
        p.imposition = Imposition(mode="booklet", duplex="long", blanks=blanks)
        p.compression.preset = "none"
        export(p, out, workers=1)
        assert read_booklet(out, long_edge=True) == expected(sel, blanks)


def test_random_selections(labelled, tmp_path):
    rng = random.Random(7)
    path = labelled(16)
    for _ in range(12):
        ex = {i for i in range(16) if rng.random() < 0.3}
        if len(ex) == 16:
            continue
        sel = [i + 1 for i in range(16) if i not in ex]
        for blanks in ("end", "before_last"):
            assert run(path, 16, ex, blanks, "short", tmp_path) == expected(sel, blanks), (sorted(ex), blanks)


@pytest.mark.parametrize("excluded,want", [
    ({16, 17}, "before_last"),        # back cover kept -> blanks before it
    ({21, 22, 23}, "end"),            # back cover dropped -> blanks at the end
    ({8}, "before_last"),
])
def test_auto_blanks_keeps_back_cover_outside(labelled, tmp_path, excluded, want):
    n = 24
    path = labelled(n)
    sel = [i + 1 for i in range(n) if i not in excluded]
    p = new_project(path, n)
    p.excluded = sorted(excluded)
    p.imposition = Imposition(mode="booklet")  # default = auto
    p.compression.preset = "none"
    out = tmp_path / f"auto_{len(excluded)}.pdf"
    export(p, out, workers=1)
    got = read_booklet(out)
    assert got == expected(sel, want)
    if want == "before_last":
        assert got[-1] == "P24"  # back cover is the outside back of the booklet
