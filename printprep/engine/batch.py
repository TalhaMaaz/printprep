"""Export several books in one go and bundle the results in a zip."""

from __future__ import annotations

import threading
import zipfile
from pathlib import Path
from typing import Callable

from .export import Cancelled, export
from .project import Project


def export_many(items: list[tuple[str, Project]], out_dir: Path, zip_path: Path,
                progress: Callable[[str, int, int], None] | None = None,
                cancel: threading.Event | None = None) -> dict:
    """items: (display name, project). One failing book doesn't stop the rest."""
    out_dir.mkdir(parents=True, exist_ok=True)
    n = len(items)
    done, failed = [], []
    for k, (name, proj) in enumerate(items):
        if cancel is not None and cancel.is_set():
            raise Cancelled()
        label = f"Book {k + 1} of {n}: {name}"

        def inner(stage: str, d: int, t: int, k=k, label=label) -> None:
            frac = (d / t) if t else 0.0
            if progress:
                progress(label, int(k * 100 + frac * 100), n * 100)

        inner("start", 0, 1)
        try:
            res = export(proj, out_dir / f"{name}.print.pdf", progress=inner, cancel=cancel)
            done.append({"name": name, **res.to_dict()})
        except Cancelled:
            raise
        except Exception as e:
            failed.append({"name": name, "error": f"{e.__class__.__name__}: {e}"})

    if progress:
        progress("Zipping", n * 100, n * 100)
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_STORED) as z:  # PDFs are already compressed
        for r in done:
            z.write(r["path"], Path(r["path"]).name)
    return {
        "books": done,
        "failed": failed,
        "zip": zip_path.name,
        "size_original": sum(r["size_original"] for r in done),
        "size_final": sum(r["size_final"] for r in done),
        "pages_out": sum(r["pages_out"] for r in done),
        "seconds": round(sum(r["seconds"] for r in done), 1),
        "notes": [f"{f['name']}: {f['error']}" for f in failed],
    }
