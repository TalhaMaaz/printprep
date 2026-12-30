"""Project files: everything about how one source PDF should be printed.

Stored as JSON in the app data dir, keyed by the source PDF's SHA-256, so
moving/renaming the PDF keeps its edits. Page indices are 0-based.
The original PDF is never modified.
"""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
from typing import Literal

from platformdirs import user_data_dir
from pydantic import BaseModel, ConfigDict, Field

from .impose import Imposition
from .recipe import Crop, Recipe


def data_dir() -> Path:
    p = Path(os.environ.get("PRINTPREP_DATA") or user_data_dir("printprep", appauthor=False))
    p.mkdir(parents=True, exist_ok=True)
    return p


def sha256_file(path: str | os.PathLike, chunk: int = 1 << 20) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while b := f.read(chunk):
            h.update(b)
    return h.hexdigest()


class _M(BaseModel):
    model_config = ConfigDict(extra="ignore", populate_by_name=True)


class Source(_M):
    path: str
    sha256: str
    pages: int


class BookState(_M):
    recipe: Recipe = Field(default_factory=Recipe)
    crop: Crop | None = None
    preset: str | None = None   # name of the preset the recipe came from (informational)


class PageState(_M):
    override: dict | None = None   # sparse recipe override
    crop: Crop | None = None


class Compression(_M):
    preset: Literal["none", "small", "balanced", "high"] = "balanced"
    dpi: int | None = Field(None, ge=50, le=1200)


class Project(_M):
    schema_: int = Field(1, alias="schema")
    source: Source
    book: BookState = Field(default_factory=BookState)
    pages: dict[int, PageState] = Field(default_factory=dict)
    excluded: list[int] = Field(default_factory=list)
    imposition: Imposition = Field(default_factory=Imposition)
    compression: Compression = Field(default_factory=Compression)

    # ---- convenience --------------------------------------------------
    def selected(self) -> list[int]:
        ex = set(self.excluded)
        return [i for i in range(self.source.pages) if i not in ex]

    def overrides(self) -> dict[int, dict]:
        return {i: s.override for i, s in self.pages.items() if s.override}

    def page_crops(self) -> dict[int, Crop]:
        return {i: s.crop for i, s in self.pages.items() if s.crop is not None}

    def to_json(self) -> str:
        return self.model_dump_json(by_alias=True, indent=2)


def project_path(sha: str) -> Path:
    d = data_dir() / "projects"
    d.mkdir(parents=True, exist_ok=True)
    return d / f"{sha}.json"


def new_project(pdf_path: str | os.PathLike, pages: int, sha: str | None = None) -> Project:
    sha = sha or sha256_file(pdf_path)
    return Project(source=Source(path=str(Path(pdf_path).resolve()), sha256=sha, pages=pages))


def load_or_create(pdf_path: str | os.PathLike, pages: int, sha: str | None = None) -> Project:
    sha = sha or sha256_file(pdf_path)
    p = project_path(sha)
    if p.exists():
        try:
            proj = Project.model_validate_json(p.read_text())
            proj.source.path = str(Path(pdf_path).resolve())  # file may have moved
            return proj
        except Exception:
            p.rename(p.with_suffix(".corrupt.json"))
    return new_project(pdf_path, pages, sha)


def save(project: Project, path: Path | None = None) -> Path:
    """Atomic write (temp file + replace) so a crash never leaves half a file."""
    path = path or project_path(project.source.sha256)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(project.to_json())
    os.replace(tmp, path)
    return path


def load_file(path: str | os.PathLike) -> Project:
    return Project.model_validate(json.loads(Path(path).read_text()))
