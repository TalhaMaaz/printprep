import pymupdf as fitz
import pytest

from printprep.engine.impose import MM, Imposition, booklet_sides, impose, layout, twoup_sides


def one_based(sides):
    return [tuple(None if p is None else p + 1 for p in s) for s in sides]


def test_booklet_4():
    assert one_based(booklet_sides(4)) == [(4, 1), (2, 3)]


def test_booklet_8():
    assert one_based(booklet_sides(8)) == [(8, 1), (2, 7), (6, 3), (4, 5)]


def test_booklet_12():
    assert one_based(booklet_sides(12)) == [(12, 1), (2, 11), (10, 3), (4, 9), (8, 5), (6, 7)]


def test_booklet_5_padded_to_8():
    # pages 6,7,8 are blank padding
    assert one_based(booklet_sides(5)) == [(None, 1), (2, None), (None, 3), (4, 5)]


@pytest.mark.parametrize("n", range(1, 41))
def test_booklet_every_page_once_and_pairs_sum(n):
    sides = booklet_sides(n)
    total = len(sides) * 2
    assert total % 4 == 0 and total >= n
    pages = [p for s in sides for p in s if p is not None]
    assert sorted(pages) == list(range(n))
    # the two pages on any side always sum to total-1 (classic invariant)
    for a, b in sides:
        if a is not None and b is not None:
            assert a + b == total - 1


def test_twoup():
    assert one_based(twoup_sides(5)) == [(1, 2), (3, 4), (5, None)]


def test_layout_margins_and_spine():
    s = Imposition(mode="booklet", paper="A4", outer_mm=10, gutter_mm=20)
    lay = layout([(420, 595)] * 4, s)
    W, H = lay["sheet"]
    assert W > H  # landscape
    left, right = lay["sides"][0]["slots"]
    # pages hug the spine: left page's right edge at W/2 - gutter/2
    assert abs(left["rect"][2] - (W / 2 - 10 * MM)) < 0.01
    assert abs(right["rect"][0] - (W / 2 + 10 * MM)) < 0.01
    for slot in (left, right):
        x0, y0, x1, y1 = slot["rect"]
        assert x0 >= 10 * MM - 0.01 and x1 <= W - 10 * MM + 0.01
        assert y0 >= 10 * MM - 0.01 and y1 <= H - 10 * MM + 0.01


def test_long_edge_duplex_rotates_backs():
    s = Imposition(mode="booklet", duplex="long")
    lay = layout([(420, 595)] * 8, s)
    assert [sl["rotate"] for side in lay["sides"] for sl in side["slots"]] == [0, 0, 180, 180, 0, 0, 180, 180]
    # and short-edge (default) never rotates
    lay = layout([(420, 595)] * 8, Imposition(mode="booklet"))
    assert all(sl["rotate"] == 0 for side in lay["sides"] for sl in side["slots"])


def test_impose_renders_sheets(samples):
    doc = fitz.open(samples["digital"])  # 5 pages -> 8 -> 2 sheets -> 4 sides
    out = impose(doc, Imposition(mode="booklet", paper="Letter"))
    assert len(out) == 4
    assert abs(out[0].rect.width - 792) < 0.5 and abs(out[0].rect.height - 612) < 0.5
    # vector text survives imposition (still searchable)
    assert "Worksheet 1" in out[0].get_text()


def test_original_size_does_not_scale():
    s = Imposition(mode="2up", fit="original")
    lay = layout([(200, 300)], s)
    x0, y0, x1, y1 = lay["sides"][0]["slots"][0]["rect"]
    assert abs((x1 - x0) - 200) < 0.01 and abs((y1 - y0) - 300) < 0.01


def test_trim_cuts_every_sheet_and_mirrors_flipped_backs(samples):
    s = Imposition(mode="booklet", duplex="long", trim={"top": 0.1, "bottom": 0.05})
    lay = layout([(420, 595)] * 8, s)
    W, H = lay["sheet"]
    front, back = lay["sides"][0], lay["sides"][1]
    assert front["crop"] == pytest.approx([0, 0.1 * H, W, H - 0.05 * H])
    assert back["crop"] == pytest.approx([0, 0.05 * H, W, H - 0.1 * H])  # rotated side: mirrored
    out = impose(fitz.open(samples["digital"]), s)
    assert abs(out[0].rect.height - 0.85 * H) < 0.5 and abs(out[0].rect.width - W) < 0.5
    assert "Worksheet 1" in out[0].get_text()  # still vector, nothing re-rendered


def test_no_trim_by_default():
    lay = layout([(420, 595)] * 4, Imposition(mode="booklet"))
    assert all(side["crop"] is None for side in lay["sides"])


def test_blanks_before_last_keeps_back_cover_outside():
    # 21 pages kept (back cover = last). Blanks go just before it.
    sides = booklet_sides(21, "before_last")
    assert sides[0] == (20, 0)                      # outside of sheet 1: [back cover | front cover]
    assert sides[1] == (1, None) and sides[2] == (None, 2)
    pages = [p for s in sides for p in s if p is not None]
    assert sorted(pages) == list(range(21))


def test_blanks_default_at_end():
    assert one_based(booklet_sides(21))[0] == (None, 1)
    assert booklet_sides(24, "before_last") == booklet_sides(24)  # nothing to pad -> identical
    assert booklet_sides(1, "before_last") == booklet_sides(1)    # a single page has no "last" to protect
