"""Hosted (internet) mode: password for everyone, uploads only, limits, cleanup."""

import json
import os
import shutil
import time

import pytest
from fastapi.testclient import TestClient

from printprep.api.app import Hosted, create_app

LOCAL = ("127.0.0.1", 50000)  # behind the Space's proxy everyone looks like this
PW = "correct horse"


def client(app):
    return TestClient(app, client=LOCAL, base_url="https://me-printprep.hf.space")


@pytest.fixture()
def app(tmp_path):
    return create_app(tmp_path / "lib", pin=PW, hosted=Hosted(max_upload_mb=1))


def login(c):
    assert c.post("/api/auth", json={"pin": PW}).status_code == 200


def test_needs_a_password():
    with pytest.raises(ValueError):
        create_app(hosted=Hosted())


def test_everyone_needs_the_password_even_localhost(app):
    with client(app) as c:
        s = c.get("/api/session").json()
        assert s["hosted"] and s["pin_required"] and not s["authed"]
        assert s["lan_url"] == "https://me-printprep.hf.space"  # QR for phones = the public address
        assert c.get("/api/library").status_code == 401
        assert c.post("/api/auth", json={"pin": "wrong"}).status_code == 401
        r = c.post("/api/auth", json={"pin": PW})
        cookie = r.headers["set-cookie"].lower()
        assert "secure" in cookie and "samesite=none" in cookie  # works inside the HF page iframe
        assert c.get("/api/library").status_code == 200


def test_no_api_docs(app):
    with client(app) as c:
        assert "paths" not in c.get("/openapi.json").text  # falls through to the web app


def test_guessing_is_limited(app):
    with client(app) as c:
        h = {"x-forwarded-for": "203.0.113.9"}
        for _ in range(10):
            assert c.post("/api/auth", json={"pin": "nope"}, headers=h).status_code == 401
        assert c.post("/api/auth", json={"pin": PW}, headers=h).status_code == 429
        # someone else (her) is not locked out
        assert c.post("/api/auth", json={"pin": PW}, headers={"x-forwarded-for": "198.51.100.4"}).status_code == 200


def test_cannot_open_server_files_by_path(app, samples):
    with client(app) as c:
        login(c)
        r = c.post("/api/books/open", json={"path": str(samples["digital"])})
        assert r.status_code == 403
        assert c.post("/api/books/open", json={"path": "/etc/passwd"}).status_code == 403


def test_upload_then_reopen_and_size_limit(app, samples, tmp_path):
    with client(app) as c:
        login(c)
        with open(samples["digital"], "rb") as f:
            b = c.post("/api/books/upload", files={"file": ("my book.pdf", f, "application/pdf")}).json()
        assert b["pages"]
        assert c.post("/api/books/open", json={"path": b["path"]}).status_code == 200  # recent list works
        big = tmp_path / "big.pdf"
        big.write_bytes(b"%PDF-1.4\n" + os.urandom(2 << 20))
        with open(big, "rb") as f:
            r = c.post("/api/books/upload", files={"file": ("big.pdf", f, "application/pdf")})
        assert r.status_code == 413
        assert not (tmp_path / "lib" / "big.pdf").exists()


def test_cleanup_deletes_old_books_and_exports(app, samples):
    lib = app.state.lib
    old = lib.library_dir / "old.pdf"
    new = lib.library_dir / "new.pdf"
    shutil.copy(samples["digital"], old)
    shutil.copy(samples["scanned"], new)
    b = lib.open(old)
    week_ago = time.time() - 8 * 86400
    os.utime(old, (week_ago, week_ago))
    b.last_used = week_ago
    items = json.loads(lib._recent_path.read_text())  # last opened a week ago
    lib._recent_path.write_text(json.dumps([{**r, "opened": week_ago} for r in items]))
    stale = lib.exports_dir / "stale.print.pdf"
    stale.write_bytes(b"x")
    os.utime(stale, (week_ago, week_ago))
    gone = lib.cleanup(keep_days=7, max_bytes=10**12, export_hours=24)
    assert gone == ["old"]
    assert not old.exists() and new.exists() and not stale.exists()
    assert b.id not in lib.books and not b.cache_dir.exists()
    # over the size cap: oldest goes first
    assert lib.cleanup(keep_days=7, max_bytes=1, export_hours=24) == ["new"]
