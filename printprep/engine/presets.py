"""Presets = named recipes stored as JSON files.

Built-ins ship in printprep/engine/presets/ and are read-only; user presets live
in <data_dir>/presets/. A user preset with a built-in's slug shadows it.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

from .project import data_dir
from .recipe import Recipe

BUILTIN_DIR = Path(__file__).parent / "presets"


def user_dir() -> Path:
    d = data_dir() / "presets"
    d.mkdir(parents=True, exist_ok=True)
    return d


def slugify(name: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
    return s or "preset"


def _read(path: Path, builtin: bool) -> dict:
    d = json.loads(path.read_text())
    return {
        "slug": path.stem,
        "name": d.get("name", path.stem),
        "builtin": builtin,
        "recipe": Recipe.model_validate(d.get("recipe", {})).to_dict(),
    }


def list_presets() -> list[dict]:
    out: dict[str, dict] = {}
    for p in sorted(BUILTIN_DIR.glob("*.json")):
        out[p.stem] = _read(p, True)
    for p in sorted(user_dir().glob("*.json")):
        try:
            out[p.stem] = _read(p, False)
        except Exception:
            continue
    return list(out.values())


def get(slug_or_name: str) -> dict:
    key = slugify(slug_or_name)
    for p in list_presets():
        if p["slug"] == slug_or_name or p["slug"] == key or p["name"].lower() == slug_or_name.lower():
            return p
    raise KeyError(f"unknown preset: {slug_or_name}")


def save(name: str, recipe: Recipe | dict, slug: str | None = None) -> dict:
    r = recipe if isinstance(recipe, Recipe) else Recipe.model_validate(recipe)
    slug = slug or slugify(name)
    path = user_dir() / f"{slug}.json"
    path.write_text(json.dumps({"name": name, "recipe": r.to_dict()}, indent=2))
    return _read(path, False)


def rename(slug: str, new_name: str) -> dict:
    p = get(slug)
    if p["builtin"]:
        raise PermissionError("built-in presets cannot be renamed; duplicate it first")
    old = user_dir() / f"{slug}.json"
    new_slug = slugify(new_name)
    out = save(new_name, p["recipe"], new_slug)
    if new_slug != slug and old.exists():
        old.unlink()
    return out


def delete(slug: str) -> None:
    path = user_dir() / f"{slug}.json"
    if not path.exists():
        raise PermissionError("only user presets can be deleted")
    path.unlink()


def import_json(text: str) -> dict:
    d = json.loads(text)
    return save(d.get("name", "Imported preset"), d.get("recipe", d))
