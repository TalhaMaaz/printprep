"""Phone access: LAN link/QR, optional PIN, and batch folder export."""

import json
import shutil
import zipfile

import pytest
from fastapi.testclient import TestClient

from printprep.api.app import create_app

PHONE = ("192.168.1.20", 50000)
LAPTOP = ("127.0.0.1", 50000)


@pytest.fixture(scope="module")
def app(tmp_path_factory):
    return create_app(tmp_path_factory.mktemp("lib"), lan_url="http://192.168.1.5:8765", pin="2468")


def test_session_reports_lan_link_and_qr(app):
    with TestClient(app, client=LAPTOP) as c:
        s = c.get("/api/session").json()
    assert s["lan_url"] == "http://192.168.1.5:8765"
    assert s["qr_svg"].lstrip().startswith("<?xml") or "<svg" in s["qr_svg"]
    assert s["pin_required"] and s["authed"]  # this computer never needs the PIN


def test_phone_needs_pin(app, samples):
    with TestClient(app, client=PHONE) as c:
        assert c.get("/api/session").json()["authed"] is False
        assert c.get("/api/library").status_code == 401
        assert c.post("/api/auth", json={"pin": "0000"}).status_code == 401
        r = c.post("/api/auth", json={"pin": "2468"})
        assert r.status_code == 200 and "pp_session" in r.cookies
        assert c.get("/api/library").status_code == 200  # cookie now sent
        assert c.get("/api/session").json()["authed"] is True


def test_no_pin_means_open(tmp_path):
    with TestClient(create_app(tmp_path, lan_url="http://x:1"), client=PHONE) as c:
        assert c.get("/api/library").status_code == 200
        assert c.get("/api/session").json()["pin_required"] is False


def test_export_whole_folder_as_zip(tmp_path, samples):
    folder = tmp_path / "my books"  # own copies: other tests leave edits on the shared samples
    folder.mkdir()
    for k in ("scanned", "digital", "mixed"):
        shutil.copy(samples[k], folder / f"{k}.pdf")
    with TestClient(create_app(tmp_path / "lib"), client=LAPTOP) as c:
        b = c.post("/api/books/open", json={"path": str(folder / "mixed.pdf")}).json()
        proj = b["project"]
        proj["imposition"]["mode"] = "booklet"
        proj["excluded"] = []
        proj["book"]["recipe"]["print"]["whiten_background"] = 40
        job = c.post(f"/api/books/{b['id']}/export-folder", json={"project": proj}).json()
        with c.stream("GET", f"/api/jobs/{job['id']}/events") as s:
            events = [json.loads(l[6:]) for l in s.iter_lines() if l.startswith("data: ")]
        last = events[-1]
        assert last["status"] == "done", last
        names = {x["name"] for x in last["result"]["books"]}
        assert {"scanned", "digital", "mixed"} <= names and not last["result"]["failed"]
        assert any(e["stage"].startswith("Book ") for e in events)
        f = c.get(f"/api/jobs/{job['id']}/file")
        assert f.status_code == 200 and f.headers["content-type"] == "application/zip"
        z = tmp_path / "out.zip"
        z.write_bytes(f.content)
        with zipfile.ZipFile(z) as zz:
            assert {"scanned.print.pdf", "digital.print.pdf", "mixed.print.pdf"} <= set(zz.namelist())
