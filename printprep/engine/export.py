"""Full export: select -> crop/edit (per page, parallel) -> rebuild ->
impose -> compress.  Never writes to the source file."""

from __future__ import annotations

import multiprocessing as mp
import os
import shutil
import tempfile
import threading
import time
from concurrent.futures import FIRST_COMPLETED, ProcessPoolExecutor, wait
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

import pymupdf as fitz

from . import compress as compress_mod
from . import impose, rebuild
from .compress import Cancelled  # single cancellation type for the whole export
from .project import Project

Progress = Callable[[str, int, int], None]
__all__ = ["Cancelled", "ExportResult", "export"]


@dataclass
class ExportResult:
    path: str
    pages_selected: int
    pages_out: int
    sheets: int
    size_original: int
    size_uncompressed: int
    size_final: int
    seconds: float
    compress: dict | None = None
    notes: list[str] = field(default_factory=list)

    def to_dict(self) -> dict:
        return self.__dict__.copy()


def default_workers(n_pages: int) -> int:
    if n_pages < 8:
        return 1
    return max(1, min(8, (os.cpu_count() or 2) - 1, n_pages // 4))


def _check(cancel: threading.Event | None) -> None:
    if cancel is not None and cancel.is_set():
        raise Cancelled()


def _run_pages(src: str, jobs: list[rebuild.PageJob], workers: int,
               progress: Progress | None, cancel: threading.Event | None) -> list[rebuild.PageOut]:
    total = len(jobs)
    results: dict[int, rebuild.PageOut] = {}
    if workers <= 1:
        for k, job in enumerate(jobs):
            _check(cancel)
            results[k] = rebuild.process_page(src, job)
            if progress:
                progress("pages", k + 1, total)
        return [results[k] for k in range(total)]

    # spawn context: identical behaviour on Linux and Windows
    with ProcessPoolExecutor(max_workers=workers, mp_context=mp.get_context("spawn")) as pool:
        futs = {pool.submit(rebuild.process_page, src, job): k for k, job in enumerate(jobs)}
        pending = set(futs)
        while pending:
            if cancel is not None and cancel.is_set():
                for f in pending:
                    f.cancel()
                pool.shutdown(wait=False, cancel_futures=True)
                raise Cancelled()
            done, pending = wait(pending, timeout=0.2, return_when=FIRST_COMPLETED)
            for f in done:
                results[futs[f]] = f.result()
            if progress and done:
                progress("pages", len(results), total)
    return [results[k] for k in range(total)]


def export(project: Project, out_path: str | os.PathLike, *, workers: int | None = None,
           progress: Progress | None = None, cancel: threading.Event | None = None) -> ExportResult:
    t0 = time.perf_counter()
    src = Path(project.source.path)
    out_path = Path(out_path)
    if out_path.resolve() == src.resolve():
        raise ValueError("refusing to overwrite the source PDF")
    out_path.parent.mkdir(parents=True, exist_ok=True)

    if progress:
        progress("open", 0, 1)
    doc = fitz.open(src)
    selected = [i for i in project.selected() if 0 <= i < len(doc)]
    if not selected:
        raise ValueError("no pages selected")

    comp = project.compression
    if comp.preset != "none":
        preset = compress_mod.PRESETS[comp.preset]
        ppi, quality = float(min(300, comp.dpi or preset.dpi)), preset.quality
    else:
        ppi, quality = 300.0, None
    jobs = rebuild.jobs_for(selected, project.book.recipe, project.overrides(),
                            project.book.crop, project.page_crops(), ppi, quality,
                            page_sizes=[(p.rect.width, p.rect.height) for p in doc])
    w = workers if workers is not None else default_workers(len(jobs))
    outs = _run_pages(str(src), jobs, w, progress, cancel)

    _check(cancel)
    if progress:
        progress("assemble", 0, 1)
    built = rebuild.assemble(doc, outs)
    imp = project.imposition.model_copy(
        update={"blanks": impose.resolve_blanks(project.imposition.blanks, selected, len(doc))})
    imposed = impose.impose(built, imp)

    _check(cancel)
    with tempfile.TemporaryDirectory(prefix="printprep-") as td:
        inter = Path(td) / "uncompressed.pdf"
        imposed.save(inter, garbage=3, deflate=True)
        n_out = len(imposed)
        size_unc = inter.stat().st_size
        creport = None
        if project.compression.preset != "none":
            creport = compress_mod.compress(inter, Path(td) / "final.pdf", project.compression.preset,
                                            project.compression.dpi, progress=progress, cancel=cancel)
            final = Path(td) / "final.pdf"
        else:
            final = inter
        _check(cancel)
        tmp_out = out_path.with_suffix(out_path.suffix + ".part")
        shutil.copyfile(final, tmp_out)
        os.replace(tmp_out, out_path)

    if progress:
        progress("done", 1, 1)
    sheets = n_out if project.imposition.mode == "none" else (
        n_out // 2 if project.imposition.mode == "booklet" else n_out)
    return ExportResult(
        path=str(out_path), pages_selected=len(selected), pages_out=n_out, sheets=sheets,
        size_original=src.stat().st_size, size_uncompressed=size_unc,
        size_final=out_path.stat().st_size, seconds=round(time.perf_counter() - t0, 2),
        compress=creport.to_dict() if creport else None,
        notes=list(creport.notes) if creport else [],
    )
