import pytest
from pydantic import ValidationError

from printprep.engine.recipe import Crop, Recipe, deep_merge, diff, merge


def test_default_is_identity():
    assert Recipe().is_identity()
    assert Crop().is_identity()


def test_merge_override_layers_on_top():
    book = Recipe.model_validate({"light": {"exposure": 10, "contrast": 20}})
    r = merge(book, {"light": {"exposure": 50}})
    assert r.light.exposure == 50
    assert r.light.contrast == 20  # untouched field inherited from book
    assert book.light.exposure == 10  # book not mutated


def test_diff_roundtrip():
    book = Recipe.model_validate({"print": {"whiten_background": 40}})
    edited = merge(book, {"light": {"shadows": -30}, "print": {"deskew": "auto"}})
    d = diff(book, edited)
    assert d == {"light": {"shadows": -30}, "print": {"deskew": "auto"}}
    assert merge(book, d) == edited


def test_out_of_range_rejected():
    with pytest.raises(ValidationError):
        Recipe.model_validate({"light": {"exposure": 500}})


def test_unknown_keys_ignored_and_hash_stable():
    a = Recipe.model_validate({"light": {"exposure": 5}, "future_field": 1})
    b = Recipe.model_validate({"light": {"exposure": 5}})
    assert a.stable_hash() == b.stable_hash()
    assert a.stable_hash() != Recipe().stable_hash()


def test_deskew_variants():
    assert Recipe.model_validate({"print": {"deskew": "auto"}}).print.deskew == "auto"
    assert Recipe.model_validate({"print": {"deskew": {"angle": 1.5}}}).print.deskew.angle == 1.5


def test_deep_merge_does_not_alias():
    base = {"a": {"b": 1}}
    out = deep_merge(base, {"a": {"c": 2}})
    out["a"]["b"] = 99
    assert base["a"]["b"] == 1
