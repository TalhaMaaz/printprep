"""FastAPI app: a thin layer over the engine.

Render endpoints are plain `def` (run in Starlette's thread pool) because the
work is CPU-bound OpenCV that releases the GIL. Render URLs carry the recipe
as base64url JSON, so they are stateless and browser-cacheable.
"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import io
import json
import re
import secrets
import threading
import time
from contextlib import asynccontextmanager
from dataclasses import dataclass
from pathlib import Path

import pymupdf as fitz
import segno
from fastapi import Body, FastAPI, File, HTTPException, Request, UploadFile
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles

from .. import __version__
from ..engine import batch, presets
from ..engine import project as projmod
from ..engine.project import Project
from .jobs import JobManager
from .state import FITZ_LOCK, Library, downscale, encode_jpeg, encode_webp, page_recipe

WEB_DIST = Path(__file__).resolve().parents[2] / "web" / "dist"
IMMUTABLE = {"Cache-Control": "public, max-age=31536000, immutable"}
LOW_PREVIEW_SIDE = 560


def _engine_rev() -> str:
    """Fingerprint of the engine source. Render URLs carry it, so browser-cached
    (immutable) images are never stale after the image pipeline changes."""
    h = hashlib.sha1()
    pkg = Path(__file__).resolve().parents[1]
    for f in [*sorted((pkg / "engine").rglob("*.py")), pkg / "api" / "state.py"]:
        h.update(f.read_bytes())
    return h.hexdigest()[:10]


ENGINE_REV = _engine_rev()


def _warm_up() -> None:
    """Run every op once on a tiny image so the first real preview is fast."""
    try:
        import numpy as np

        from ..engine import pipeline
        from ..engine.recipe import Recipe
        img = np.full((300, 200, 3), 200, np.uint8)
        img[100:110, 20:180] = 60
        r = Recipe.model_validate({
            "auto_enhance": True, "light": {"exposure": 5, "brilliance": 10}, "color": {"vibrance": 5},
            "detail": {"sharpness": 10, "definition": 10, "noise_reduction": 10, "vignette": 5},
            "print": {"whiten_background": 10, "line_darken": 10, "despeckle": 10, "deskew": "auto"}})
        pipeline.apply(img, r, 100)
    except Exception:
        pass


@dataclass
class Hosted:
    """Running on the internet (e.g. a Hugging Face Space) instead of at home.

    Everyone must enter the password, books can only come from uploads (never
    from paths on the server), uploads have a size limit, and old uploads and
    exports are deleted automatically."""
    keep_days: float = 7           # delete uploaded books not opened for this long
    max_upload_mb: int = 300
    max_library_gb: float = 8      # oldest books are deleted beyond this
    export_hours: float = 24       # exported PDFs are kept this long


def create_app(library_dir: Path | None = None, lan_url: str | None = None, pin: str | None = None,
               hosted: Hosted | None = None) -> FastAPI:
    if hosted and not pin:
        raise ValueError("hosted mode needs a password")
    lib = Library(library_dir)
    jobs = JobManager()

    @asynccontextmanager
    async def lifespan(_app):
        threading.Thread(target=_warm_up, name="warm-up", daemon=True).start()
        if hosted:
            threading.Thread(target=_cleanup_loop, name="cleanup", daemon=True).start()
        yield
        lib.close()  # stop background page renderers

    def _cleanup_loop() -> None:
        while True:
            try:
                lib.cleanup(keep_days=hosted.keep_days, max_bytes=int(hosted.max_library_gb * 1e9),
                            export_hours=hosted.export_hours)
            except Exception:
                pass
            time.sleep(3600)

    app = FastAPI(title="PrintPrep", version=__version__, lifespan=lifespan,
                  docs_url=None if hosted else "/docs", redoc_url=None,
                  openapi_url=None if hosted else "/openapi.json")
    app.add_middleware(GZipMiddleware, minimum_size=2048)
    app.state.lib = lib
    session_token = secrets.token_urlsafe(24)  # valid until the server restarts

    # ------------------------------------------------------------ PIN (optional)
    OPEN_PATHS = {"/api/health", "/api/session", "/api/auth"}

    def _is_local(request: Request) -> bool:
        if hosted:  # behind a proxy everyone looks local: nobody is exempt
            return False
        host = request.client.host if request.client else ""
        return host in ("127.0.0.1", "::1", "localhost")

    def _client_ip(request: Request) -> str:
        if hosted:
            fwd = request.headers.get("x-forwarded-for", "")
            if fwd:
                return fwd.split(",")[0].strip()
        return request.client.host if request.client else ""

    failures: dict[str, list[float]] = {}  # ip -> times of wrong passwords
    MAX_TRIES, WINDOW = 10, 15 * 60

    def _authed(request: Request) -> bool:
        return (not pin or _is_local(request)
                or hmac.compare_digest(request.cookies.get("pp_session", ""), session_token))

    @app.middleware("http")
    async def pin_guard(request: Request, call_next):
        path = request.url.path
        if pin and path.startswith("/api/") and path not in OPEN_PATHS and not _authed(request):
            return JSONResponse({"detail": "PIN required"}, status_code=401)
        return await call_next(request)

    @app.get("/api/session")
    def session(request: Request):
        url = lan_url
        if hosted:  # the address she opened it at (proxy headers are trusted)
            url = str(request.base_url).rstrip("/")
        qr = None
        if url:
            buf = io.BytesIO()
            segno.make(url, error="m").save(buf, kind="svg", scale=6, border=2, dark="#000", light="#fff")
            qr = buf.getvalue().decode()
        return {"pin_required": bool(pin), "authed": _authed(request), "lan_url": url, "qr_svg": qr,
                "hosted": bool(hosted), "keep_days": hosted.keep_days if hosted else None}

    @app.post("/api/auth")
    async def auth(request: Request, pin_try: str = Body(..., embed=True, alias="pin")):
        ip = _client_ip(request)
        now = time.time()
        recent = [t for t in failures.get(ip, []) if now - t < WINDOW]
        if len(recent) >= MAX_TRIES:
            raise HTTPException(429, "Too many wrong tries. Wait 15 minutes.")
        if not pin or hmac.compare_digest(pin_try.strip().encode(), pin.encode()):
            failures.pop(ip, None)
            resp = JSONResponse({"ok": True})
            # hosted: the app may be shown inside the Hugging Face page (an iframe)
            resp.set_cookie("pp_session", session_token, max_age=30 * 86400, httponly=True,
                            samesite="none" if hosted else "lax", secure=bool(hosted))
            return resp
        failures[ip] = [*recent, now]
        await asyncio.sleep(0.8)  # slow down guessing
        raise HTTPException(401, "Wrong password" if hosted else "Wrong PIN")
    app.state.jobs = jobs

    def book_or_404(bid: str):
        try:
            return lib.get(bid)
        except KeyError:
            raise HTTPException(404, "book not found") from None

    def page_or_404(book, n: int) -> None:
        if not 0 <= n < len(book.sizes):
            raise HTTPException(404, "page out of range")

    def book_payload(book) -> dict:
        return {**book.meta(), "engine": ENGINE_REV, "project": json.loads(book.project.to_json())}

    # ------------------------------------------------------------ meta
    @app.get("/api/health")
    def health():
        return {"ok": True, "version": __version__}

    @app.get("/api/library")
    def library():
        return {"recent": lib.recent(), "files": lib.library_files(), "library_dir": str(lib.library_dir)}

    # ------------------------------------------------------------ books
    @app.post("/api/books/open")
    def open_book(path: str = Body(..., embed=True)):
        if hosted:  # only uploaded books: never read other files on the server
            p = Path(path).expanduser().resolve()
            if lib.library_dir.resolve() not in p.parents:
                raise HTTPException(403, "only uploaded books can be opened here")
        try:
            return book_payload(lib.open(path))
        except FileNotFoundError:
            raise HTTPException(404, f"file not found: {path}") from None
        except Exception as e:
            raise HTTPException(400, f"could not open PDF: {e}") from None

    @app.post("/api/books/upload")
    def upload_book(file: UploadFile = File(...)):
        name = Path(file.filename or "upload.pdf").name
        if not name.lower().endswith(".pdf"):
            raise HTTPException(400, "only PDF files are supported")
        stem = re.sub(r"[^\w\-. ]+", "_", Path(name).stem).strip() or "upload"
        dest = lib.library_dir / f"{stem}.pdf"
        k = 1
        while dest.exists():
            k += 1
            dest = lib.library_dir / f"{stem} ({k}).pdf"
        limit = hosted.max_upload_mb << 20 if hosted else None
        written = 0
        with dest.open("wb") as f:
            while chunk := file.file.read(1 << 20):
                written += len(chunk)
                if limit and written > limit:
                    break
                f.write(chunk)
        if limit and written > limit:
            dest.unlink(missing_ok=True)
            raise HTTPException(413, f"PDF is too big (limit {hosted.max_upload_mb} MB)")
        try:
            return book_payload(lib.open(dest))
        except Exception as e:
            dest.unlink(missing_ok=True)
            raise HTTPException(400, f"could not open PDF: {e}") from None

    @app.get("/api/books/{bid}")
    def get_book(bid: str):
        return book_payload(book_or_404(bid))

    @app.put("/api/books/{bid}/project")
    def put_project(bid: str, project: Project):
        book = book_or_404(bid)
        saved = lib.save_project(book, project)
        return json.loads(saved.to_json())

    # ------------------------------------------------------------ pixels
    # thumbnails are background work: cap their concurrency so the big preview
    # (what the user is looking at) never queues behind a screenful of thumbs
    thumb_slots = threading.Semaphore(2)

    @app.get("/api/books/{bid}/pages/{n}/thumb")
    def thumb(bid: str, n: int, r: str | None = None):
        book = book_or_404(bid)
        page_or_404(book, n)
        recipe, crop = page_recipe(book, n, r)
        with thumb_slots:
            img = lib.render(book, n, recipe, crop, thumb=True)
        return Response(encode_webp(img), media_type="image/webp", headers=IMMUTABLE if r else {})

    @app.get("/api/books/{bid}/pages/{n}/original")
    def original(bid: str, n: int):
        book = book_or_404(bid)
        page_or_404(book, n)
        img, _ = lib.proxy(book, n)
        return Response(encode_jpeg(img, 88), media_type="image/jpeg", headers=IMMUTABLE)

    @app.get("/api/books/{bid}/pages/{n}/preview")
    def preview(bid: str, n: int, r: str | None = None, q: str | None = None):
        book = book_or_404(bid)
        page_or_404(book, n)
        t0 = time.perf_counter()
        recipe, crop = page_recipe(book, n, r)
        img = lib.render(book, n, recipe, crop)
        quality = 88
        if q == "low":  # while a slider is dragged: ~5x fewer bytes; the sharp one follows on release
            img = downscale(img, LOW_PREVIEW_SIDE)
            quality = 70
        t1 = time.perf_counter()
        data = encode_jpeg(img, quality)
        t2 = time.perf_counter()
        headers = {**(IMMUTABLE if r else {}),
                   "X-Render-Ms": f"{(t1 - t0) * 1000:.1f}", "X-Encode-Ms": f"{(t2 - t1) * 1000:.1f}",
                   "Access-Control-Expose-Headers": "X-Render-Ms, X-Encode-Ms"}
        return Response(data, media_type="image/jpeg", headers=headers)

    # ------------------------------------------------------------ presets
    @app.get("/api/presets")
    def list_presets():
        return presets.list_presets()

    @app.post("/api/presets")
    def create_preset(name: str = Body(...), recipe: dict = Body(...)):
        return presets.save(name, recipe)

    @app.patch("/api/presets/{slug}")
    def rename_preset(slug: str, name: str = Body(..., embed=True)):
        try:
            return presets.rename(slug, name)
        except (KeyError, PermissionError) as e:
            raise HTTPException(400, str(e)) from None

    @app.delete("/api/presets/{slug}")
    def delete_preset(slug: str):
        try:
            presets.delete(slug)
        except PermissionError as e:
            raise HTTPException(400, str(e)) from None
        return {"ok": True}

    # ------------------------------------------------------------ batch
    @app.get("/api/books/{bid}/siblings")
    def siblings(bid: str):
        """Other PDFs in the same folder as this book (targets for batch paste)."""
        book = book_or_404(bid)
        return [{"path": str(p), "name": p.stem} for p in sorted(book.path.parent.glob("*.pdf"))
                if p.resolve() != book.path.resolve()]

    @app.post("/api/books/{bid}/apply-to-folder")
    def apply_to_folder(bid: str, recipe: dict | None = Body(None), crop: dict | None = Body(None),
                        parts: dict = Body(default={"recipe": True, "crop": False})):
        """Set the book-wide recipe and/or crop of every other PDF in this book's
        folder (their per-page tweaks are kept). The current book is updated by
        the client itself, so it stays undoable there."""
        book = book_or_404(bid)
        done, failed = [], []
        for p in sorted(book.path.parent.glob("*.pdf")):
            if p.resolve() == book.path.resolve():
                continue
            try:
                done.append(lib.apply_book_settings(p, recipe if parts.get("recipe") else None,
                                                    crop, bool(parts.get("crop"))))
            except Exception as e:
                failed.append({"name": p.stem, "error": str(e)})
        return {"updated": done, "failed": failed}

    # ------------------------------------------------------------ export
    @app.post("/api/books/{bid}/export")
    def start_export(bid: str, project: Project | None = Body(None, embed=True)):
        book = book_or_404(bid)
        if project is not None:
            lib.save_project(book, project)
        proj = book.project
        if not proj.selected():
            raise HTTPException(400, "no pages selected")
        out = lib.exports_dir / f"{book.name}.print.pdf"
        return jobs.start(bid, proj, out).snapshot()

    @app.post("/api/books/{bid}/export-folder")
    def export_folder(bid: str, project: Project | None = Body(None, embed=True)):
        """Export every PDF in this book's folder with this book's print layout and
        compression. Each book keeps its own edits, crops and page selection
        (books never opened are printed as-is, unless edits were pasted to them)."""
        book = book_or_404(bid)
        if project is not None:
            lib.save_project(book, project)
        cur = book.project
        items = []
        for p in sorted(book.path.parent.glob("*.pdf")):
            if p.resolve() == book.path.resolve():
                proj = cur.model_copy(deep=True)
            else:
                try:
                    with FITZ_LOCK:
                        n = len(fitz.open(p))
                    proj = projmod.load_or_create(p, n)
                except Exception:
                    continue  # unreadable file: skip
                proj.imposition = cur.imposition.model_copy()
                proj.compression = cur.compression.model_copy()
            items.append((p.stem, proj))
        folder = re.sub(r"[^\w\-. ]+", "_", book.path.parent.name) or "folder"
        out_dir = lib.exports_dir / folder
        zip_path = lib.exports_dir / f"{folder}.print.zip"
        return jobs.run(bid, zip_path, lambda progress, cancel: batch.export_many(items, out_dir, zip_path, progress, cancel)).snapshot()

    def job_or_404(jid: str):
        try:
            return jobs.get(jid)
        except KeyError:
            raise HTTPException(404, "job not found") from None

    @app.get("/api/jobs/{jid}")
    def job_status(jid: str):
        return job_or_404(jid).snapshot()

    @app.delete("/api/jobs/{jid}")
    def job_cancel(jid: str):
        job_or_404(jid)
        return jobs.cancel(jid).snapshot()

    @app.get("/api/jobs/{jid}/events")
    async def job_events(jid: str, request: Request):
        job = job_or_404(jid)

        async def stream():
            version = -1
            while True:
                if await request.is_disconnected():
                    return
                if job.version != version:
                    version = job.version
                    yield f"data: {json.dumps(job.snapshot())}\n\n"
                    if job.finished:
                        return
                await asyncio.to_thread(job.wait_change, version, 10.0)

        return StreamingResponse(stream(), media_type="text/event-stream",
                                 headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})

    @app.get("/api/jobs/{jid}/file")
    def job_file(jid: str):
        job = job_or_404(jid)
        if job.status != "done" or not job.out_path.exists():
            raise HTTPException(409, "export not finished")
        media = "application/zip" if job.out_path.suffix == ".zip" else "application/pdf"
        return FileResponse(job.out_path, media_type=media, filename=job.out_path.name)

    @app.exception_handler(KeyError)
    async def _key_error(_req, exc):
        return JSONResponse({"detail": f"not found: {exc}"}, status_code=404)

    # ------------------------------------------------------------ web app
    if WEB_DIST.is_dir():
        app.mount("/assets", StaticFiles(directory=WEB_DIST / "assets"), name="assets")

        @app.get("/{full_path:path}", include_in_schema=False)
        def spa(full_path: str):
            f = (WEB_DIST / full_path).resolve()
            if full_path and f.is_file() and WEB_DIST in f.parents:
                return FileResponse(f)
            return FileResponse(WEB_DIST / "index.html", headers={"Cache-Control": "no-cache"})

    return app
