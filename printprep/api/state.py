"""Server-side state: open books, caches, recent list.

PyMuPDF is not thread-safe, so every fitz call goes through FITZ_LOCK. Pixel
work (OpenCV releases the GIL) happens outside the lock, so previews for
different pages still run in parallel.
"""

from __future__ import annotations

import base64
import json
import multiprocessing as mp
import os
import shutil
import threading
import time
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path

import cv2
import numpy as np
import pymupdf as fitz

from ..engine import pipeline, source
from ..engine import project as projmod
from ..engine.project import Project, data_dir, sha256_file
from ..engine.crop import fit_to_page
from ..engine.recipe import Crop, Recipe, merge

FITZ_LOCK = threading.RLock()
THUMB_LONG_SIDE = 360
PROXY_LONG_SIDE = 1000


def decode_param(s: str | None) -> dict | None:
    """base64url(JSON) query param -> dict (used for stateless, cacheable URLs)."""
    if not s:
        return None
    pad = "=" * (-len(s) % 4)
    return json.loads(base64.urlsafe_b64decode(s + pad))


def encode_jpeg(img: np.ndarray, quality: int = 85) -> bytes:
    if img.ndim == 3:
        img = cv2.cvtColor(img, cv2.COLOR_RGB2BGR)
    ok, buf = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, quality])
    assert ok
    return buf.tobytes()


def encode_webp(img: np.ndarray, quality: int = 82) -> bytes:
    if img.ndim == 3:
        img = cv2.cvtColor(img, cv2.COLOR_RGB2BGR)
    ok, buf = cv2.imencode(".webp", img, [cv2.IMWRITE_WEBP_QUALITY, quality])
    assert ok
    return buf.tobytes()


def downscale(img: np.ndarray, long_side: int) -> np.ndarray:
    """Shrink so the longer side is at most `long_side` (never enlarges)."""
    h, w = img.shape[:2]
    s = long_side / max(h, w)
    if s >= 1:
        return img
    return cv2.resize(img, (max(1, round(w * s)), max(1, round(h * s))), interpolation=cv2.INTER_AREA)


def decode_image(data: bytes) -> np.ndarray:
    arr = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_UNCHANGED)
    if arr.ndim == 3:
        arr = cv2.cvtColor(arr, cv2.COLOR_BGR2RGB)
    return arr


def _write_atomic(path: Path, data: bytes) -> None:
    tmp = path.with_suffix(f".{os.getpid()}.{threading.get_ident()}.tmp")
    tmp.write_bytes(data)
    os.replace(tmp, path)


def render_proxy_file(pdf_path: str, n: int, out_file: str) -> None:
    """Worker (separate process): render one page proxy to the disk cache."""
    out = Path(out_file)
    if out.exists():
        return
    with fitz.open(pdf_path) as doc:
        img, _ = source.proxy(doc[n], PROXY_LONG_SIDE)
    _write_atomic(out, encode_jpeg(img, 95))


@dataclass
class Book:
    id: str
    path: Path
    sha: str
    doc: fitz.Document
    sizes: list[tuple[float, float]]   # displayed page sizes (pt)
    project: Project
    cache_dir: Path
    project_lock: threading.Lock = field(default_factory=threading.Lock)
    last_used: float = field(default_factory=time.time)

    @property
    def name(self) -> str:
        return self.path.stem

    def meta(self) -> dict:
        return {
            "id": self.id,
            "name": self.name,
            "path": str(self.path),
            "size": self.path.stat().st_size if self.path.exists() else 0,
            "pages": [{"index": i, "width": round(w, 2), "height": round(h, 2)}
                      for i, (w, h) in enumerate(self.sizes)],
        }


class Library:
    """All open books + shared caches. One instance per server."""

    def __init__(self, library_dir: Path | None = None):
        self.books: dict[str, Book] = {}
        self.lock = threading.Lock()
        self.proxies = pipeline.LRU(maxsize=48)       # (book, page) -> (img, ppi)
        self.stage_a = pipeline.LRU(maxsize=48)       # pipeline stage-A results
        self.thumb_src = pipeline.LRU(maxsize=600)    # (book, page) -> small RGB
        self._pool: ProcessPoolExecutor | None = None
        self.library_dir = library_dir or (data_dir() / "library")
        self.library_dir.mkdir(parents=True, exist_ok=True)
        self.exports_dir = data_dir() / "exports"
        self.exports_dir.mkdir(parents=True, exist_ok=True)

    def close(self) -> None:
        if self._pool is not None:
            self._pool.shutdown(wait=False, cancel_futures=True)
            self._pool = None

    # ------------------------------------------------------------ recent
    @property
    def _recent_path(self) -> Path:
        return data_dir() / "recent.json"

    def recent(self) -> list[dict]:
        try:
            items = json.loads(self._recent_path.read_text())
        except Exception:
            return []
        return [r for r in items if Path(r["path"]).exists()]

    def _touch_recent(self, book: Book) -> None:
        items = [r for r in self.recent() if r["id"] != book.id]
        items.insert(0, {"id": book.id, "path": str(book.path), "name": book.name,
                         "pages": len(book.sizes), "opened": time.time()})
        self._recent_path.write_text(json.dumps(items[:50], indent=1))

    def library_files(self) -> list[dict]:
        out = []
        for p in sorted(self.library_dir.glob("*.pdf"), key=lambda p: p.stat().st_mtime, reverse=True):
            out.append({"path": str(p), "name": p.stem, "size": p.stat().st_size, "modified": p.stat().st_mtime})
        return out

    # ------------------------------------------------------------ open / get
    def open(self, path: str | Path) -> Book:
        path = Path(path).expanduser().resolve()
        if not path.is_file():
            raise FileNotFoundError(str(path))
        sha = sha256_file(path)
        bid = sha[:16]
        with self.lock:
            if bid in self.books:
                b = self.books[bid]
                b.path = path
                self._touch_recent(b)
                return b
            with FITZ_LOCK:
                doc = fitz.open(path)
                if not doc.is_pdf:
                    raise ValueError("not a PDF")
                if doc.needs_pass:
                    raise ValueError("password-protected PDFs are not supported")
                sizes = [(p.rect.width, p.rect.height) for p in doc]
            proj = projmod.load_or_create(path, len(sizes), sha)
            cache_dir = data_dir() / "cache" / bid
            cache_dir.mkdir(parents=True, exist_ok=True)
            b = Book(bid, path, sha, doc, sizes, proj, cache_dir)
            self.books[bid] = b
            self._touch_recent(b)
        self.prefetch(b)
        return b

    def get(self, bid: str) -> Book:
        b = self.books.get(bid)
        if b is not None:
            b.last_used = time.time()
            return b
        for r in self.recent():  # reopen after a server restart
            if r["id"] == bid:
                return self.open(r["path"])
        raise KeyError(bid)

    # ------------------------------------------------------------ cleanup (hosted)
    def cleanup(self, keep_days: float, max_bytes: int, export_hours: float) -> list[str]:
        """Delete uploaded books not used for `keep_days`, then the oldest ones while
        the library is over `max_bytes`; also old exports and orphaned caches.
        Returns the names of deleted books."""
        now = time.time()
        opened = {r["path"]: r.get("opened", 0) for r in self.recent()}
        in_use = {str(b.path): b.last_used for b in self.books.values()}
        files = []
        for p in self.library_dir.glob("*.pdf"):
            try:
                st = p.stat()
            except OSError:
                continue
            used = max(st.st_mtime, opened.get(str(p), 0), in_use.get(str(p), 0))
            files.append((used, st.st_size, p))
        files.sort()  # oldest first
        total = sum(f[1] for f in files)
        gone = []
        for used, size, p in files:
            if now - used > keep_days * 86400 or total > max_bytes:
                self._forget(p)
                total -= size
                gone.append(p.stem)
        # caches of books that no longer exist
        live = {r["id"] for r in self.recent()} | set(self.books)
        cache_root = data_dir() / "cache"
        if cache_root.is_dir():
            for d in cache_root.iterdir():
                if d.is_dir() and d.name not in live:
                    shutil.rmtree(d, ignore_errors=True)
        for f in self.exports_dir.iterdir():
            try:
                if now - f.stat().st_mtime > export_hours * 3600:
                    shutil.rmtree(f, ignore_errors=True) if f.is_dir() else f.unlink(missing_ok=True)
            except OSError:
                pass
        return gone

    def _forget(self, path: Path) -> None:
        with self.lock:
            for bid, b in list(self.books.items()):
                if b.path == path:
                    del self.books[bid]
                    with FITZ_LOCK:
                        b.doc.close()
                    shutil.rmtree(b.cache_dir, ignore_errors=True)
        path.unlink(missing_ok=True)

    # ------------------------------------------------------------ pixels
    def _proxy_file(self, book: Book, n: int) -> Path:
        return book.cache_dir / f"p{n}_{PROXY_LONG_SIDE}.jpg"

    def proxy(self, book: Book, n: int) -> tuple[np.ndarray, float]:
        """~1000px rendering of a page: memory LRU -> disk cache -> render."""
        key = (book.id, n)
        hit = self.proxies.get(key)
        if hit is not None:
            return hit
        f = self._proxy_file(book, n)
        img = None
        if f.exists():
            try:
                img = decode_image(f.read_bytes())
            except Exception:
                img = None
        if img is None:
            with FITZ_LOCK:
                img, _ = source.proxy(book.doc[n], PROXY_LONG_SIDE)
            _write_atomic(f, encode_jpeg(img, 95))
        ppi = img.shape[1] / (book.sizes[n][0] / 72.0)
        img.setflags(write=False)
        self.proxies.put(key, (img, ppi))
        return img, ppi

    def thumb_source(self, book: Book, n: int) -> tuple[np.ndarray, float]:
        """Small unedited page image, made from the cached proxy."""
        key = (book.id, n)
        hit = self.thumb_src.get(key)
        if hit is not None:
            return hit
        img, ppi = self.proxy(book, n)
        h, w = img.shape[:2]
        s = THUMB_LONG_SIDE / max(h, w)
        if s < 1:
            img = cv2.resize(img, (max(1, round(w * s)), max(1, round(h * s))), interpolation=cv2.INTER_AREA)
            ppi *= s
        self.thumb_src.put(key, (img, ppi))
        return img, ppi

    def prefetch(self, book: Book) -> None:
        """Render every page's proxy in background processes (heavy scans can
        take ~2 s per page). Runs outside this process, so it never blocks
        previews; pages already cached are skipped."""
        todo = [n for n in range(len(book.sizes)) if not self._proxy_file(book, n).exists()]
        if not todo:
            return
        if self._pool is None:
            workers = max(1, min(4, (os.cpu_count() or 2) // 2))
            self._pool = ProcessPoolExecutor(max_workers=workers, mp_context=mp.get_context("spawn"))
        for n in todo:
            self._pool.submit(render_proxy_file, str(book.path), n, str(self._proxy_file(book, n)))

    def render(self, book: Book, n: int, recipe: Recipe, crop: Crop | None, *, thumb: bool = False) -> np.ndarray:
        if thumb and recipe.is_identity() and (crop is None or crop.is_identity()):
            return self.thumb_source(book, n)[0]  # unedited: cheap small render
        img, ppi = self.proxy(book, n)
        out = pipeline.apply(img, recipe, ppi, crop, cache=self.stage_a, key=f"{book.id}:{n}")
        if thumb:
            # edited thumbs go through the preview-resolution pipeline and are
            # then downscaled: below ~100 ppi the print filters (despeckle, line
            # darken, threshold) can't be represented faithfully
            h, w = out.shape[:2]
            s = THUMB_LONG_SIDE / max(h, w)
            if s < 1:
                out = cv2.resize(out, (max(1, round(w * s)), max(1, round(h * s))), interpolation=cv2.INTER_AREA)
        return out

    # ------------------------------------------------------------ project
    def apply_book_settings(self, path: Path, recipe: dict | None, crop: dict | None, set_crop: bool) -> str:
        """Batch: set book-level recipe/crop on another PDF's project (no rendering)."""
        path = Path(path).resolve()
        sha = sha256_file(path)
        open_book = self.books.get(sha[:16])
        if open_book is not None:
            proj = open_book.project.model_copy(deep=True)
        else:
            with FITZ_LOCK:
                n = len(fitz.open(path))
            proj = projmod.load_or_create(path, n, sha)
        if recipe is not None:
            proj.book.recipe = Recipe.model_validate(recipe)
            proj.book.preset = None
        if set_crop:
            proj.book.crop = Crop.model_validate(crop) if crop else None
        if open_book is not None:
            self.save_project(open_book, proj)
        else:
            projmod.save(proj)
        return path.stem

    def save_project(self, book: Book, proj: Project) -> Project:
        proj.source = book.project.source  # source identity is server-owned
        with book.project_lock:
            book.project = proj
            projmod.save(proj)
        return proj


def page_recipe(book: Book, n: int, r_param: str | None) -> tuple[Recipe, Crop | None]:
    """Recipe/crop for a render: explicit (from URL) or from the saved project."""
    d = decode_param(r_param)
    if d is not None:
        recipe = merge(None, d.get("r"))
        crop = Crop.model_validate(d["c"]) if d.get("c") else None
        return recipe, crop
    p = book.project
    st = p.pages.get(n)
    recipe = merge(p.book.recipe, st.override if st else None)
    crop = (st.crop if st and st.crop else None) or p.book.crop
    if crop is not None and 0 <= n < len(book.sizes):
        crop = fit_to_page(crop, *book.sizes[n])
    return recipe, crop
