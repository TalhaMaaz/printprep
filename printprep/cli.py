"""PrintPrep command line.

  printprep input.pdf --preset clean-bw --pages 1-10 --booklet --compress balanced -o out.pdf
  printprep presets
  printprep samples [dir]
  printprep serve [--lan] [--port 8765] [--pin 1234]
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

SUBCOMMANDS = {"presets", "samples", "serve"}


def parse_pages(spec: str | None, n: int) -> list[int]:
    """'1-3,7,10-' (1-based, inclusive) -> sorted 0-based indices."""
    if not spec:
        return list(range(n))
    out: set[int] = set()
    for part in spec.replace(" ", "").split(","):
        if not part:
            continue
        if "-" in part:
            a, b = part.split("-", 1)
            lo = int(a) if a else 1
            hi = int(b) if b else n
            if lo > hi:
                raise ValueError(f"bad range: {part}")
            out.update(range(lo - 1, min(hi, n)))
        else:
            k = int(part)
            if 1 <= k <= n:
                out.add(k - 1)
    if not out:
        raise ValueError(f"page selection '{spec}' selects nothing (document has {n} pages)")
    return sorted(out)


def _human(n: int) -> str:
    f = float(n)
    for unit in ("B", "KB", "MB", "GB"):
        if f < 1024 or unit == "GB":
            return f"{f:.0f} {unit}" if unit == "B" else f"{f:.1f} {unit}"
        f /= 1024
    return str(n)


def cmd_export(argv: list[str]) -> int:
    import pymupdf as fitz

    from .engine import presets
    from .engine.export import export
    from .engine.impose import Imposition
    from .engine.project import load_file, new_project
    from .engine.recipe import Recipe

    ap = argparse.ArgumentParser(prog="printprep", description="Make a PDF print-ready.")
    ap.add_argument("input", type=Path)
    ap.add_argument("-o", "--output", type=Path)
    ap.add_argument("--preset", help="preset slug or name (see `printprep presets`)")
    ap.add_argument("--recipe", type=Path, help="recipe JSON file (applied on top of --preset)")
    ap.add_argument("--project", type=Path, help="full project JSON (recipes, crops, selection...)")
    ap.add_argument("--pages", help="1-based pages to include, e.g. 1-10,12,15-")
    g = ap.add_mutually_exclusive_group()
    g.add_argument("--booklet", action="store_true", help="saddle-stitch booklet imposition")
    g.add_argument("--2up", dest="twoup", action="store_true", help="2 pages per sheet, in order")
    ap.add_argument("--paper", default="A4", choices=["A4", "Letter", "A3"])
    ap.add_argument("--duplex", default="short", choices=["short", "long"],
                    help="printer flip edge for booklets (default short)")
    ap.add_argument("--outer-mm", type=float, default=5)
    ap.add_argument("--gutter-mm", type=float, default=8)
    ap.add_argument("--original-size", action="store_true", help="don't scale pages to fit")
    ap.add_argument("--crop-marks", action="store_true")
    ap.add_argument("--compress", default="balanced", choices=["none", "small", "balanced", "high"])
    ap.add_argument("--dpi", type=int, help="target image DPI for compression")
    ap.add_argument("--workers", type=int, help="parallel worker processes (default: auto)")
    ap.add_argument("--json", action="store_true", help="print result as JSON")
    a = ap.parse_args(argv)

    if not a.input.exists():
        ap.error(f"no such file: {a.input}")
    out = a.output or a.input.with_name(a.input.stem + ".print.pdf")
    n = len(fitz.open(a.input))

    if a.project:
        proj = load_file(a.project)
        proj.source.path = str(a.input.resolve())
    else:
        proj = new_project(a.input, n)
        recipe = Recipe()
        if a.preset:
            p = presets.get(a.preset)
            recipe = Recipe.model_validate(p["recipe"])
            proj.book.preset = p["slug"]
        if a.recipe:
            from .engine.recipe import merge

            recipe = merge(recipe, json.loads(a.recipe.read_text()))
        proj.book.recipe = recipe
        mode = "booklet" if a.booklet else "2up" if a.twoup else "none"
        proj.imposition = Imposition(mode=mode, paper=a.paper, duplex=a.duplex, outer_mm=a.outer_mm,
                                     gutter_mm=a.gutter_mm, fit="original" if a.original_size else "scale",
                                     crop_marks=a.crop_marks)
        proj.compression.preset = a.compress
        proj.compression.dpi = a.dpi
    if a.pages:
        keep = set(parse_pages(a.pages, n))
        proj.excluded = [i for i in range(n) if i not in keep]

    last = {"stage": None}

    def progress(stage: str, done: int, total: int) -> None:
        if a.json:
            return
        if stage != last["stage"] and last["stage"] is not None:
            sys.stderr.write("\n")
        last["stage"] = stage
        sys.stderr.write(f"\r  {stage:<12} {done}/{total}")
        sys.stderr.flush()

    res = export(proj, out, workers=a.workers, progress=progress)
    if a.json:
        print(json.dumps(res.to_dict(), indent=2))
    else:
        sys.stderr.write("\n")
        print(f"wrote {res.path}")
        print(f"  pages: {res.pages_selected} selected -> {res.pages_out} output pages"
              + (f" ({res.sheets} sheets, duplex)" if proj.imposition.mode == "booklet" else ""))
        print(f"  size:  original {_human(res.size_original)}, uncompressed {_human(res.size_uncompressed)}, "
              f"final {_human(res.size_final)}")
        for note in res.notes:
            print(f"  note:  {note}")
        print(f"  time:  {res.seconds}s")
    return 0


def cmd_presets(argv: list[str]) -> int:
    from .engine import presets

    for p in presets.list_presets():
        print(f"{p['slug']:<20} {p['name']}{'' if p['builtin'] else '  (user)'}")
    return 0


def cmd_samples(argv: list[str]) -> int:
    from .samples import make_samples

    out = Path(argv[0]) if argv else Path("samples")
    for k, p in make_samples(out).items():
        print(f"{k:<8} {p}")
    return 0


def cmd_serve(argv: list[str]) -> int:
    from .api.server import main as serve_main

    return serve_main(argv)


def main(argv: list[str] | None = None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    if argv and argv[0] in SUBCOMMANDS:
        return {"presets": cmd_presets, "samples": cmd_samples,
                "serve": cmd_serve}[argv[0]](argv[1:])
    return cmd_export(argv)


if __name__ == "__main__":
    raise SystemExit(main())
