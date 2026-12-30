import base64
import json
import time

import pytest
from fastapi.testclient import TestClient

from printprep.api.app import create_app


def enc(d: dict) -> str:
    return base64.urlsafe_b64encode(json.dumps(d, separators=(",", ":")).encode()).decode().rstrip("=")


@pytest.fixture(scope="module")
def client(tmp_path_factory):
    app = create_app(tmp_path_factory.mktemp("library"))
    with TestClient(app) as c:
        yield c


@pytest.fixture(scope="module")
def book(client, samples):
    r = client.post("/api/books/open", json={"path": str(samples["mixed"])})
    assert r.status_code == 200, r.text
    return r.json()


def test_health(client):
    j = client.get("/api/health").json()
    assert j["ok"]


def test_open_book_meta(book):
    assert len(book["pages"]) == 7 and book["pages"][0]["width"] > 0
    assert book["project"]["source"]["pages"] == 7


def test_open_missing_file(client):
    assert client.post("/api/books/open", json={"path": "/nope/missing.pdf"}).status_code == 404


def test_upload(client, samples):
    with open(samples["digital"], "rb") as f:
        r = client.post("/api/books/upload", files={"file": ("my book.pdf", f, "application/pdf")})
    assert r.status_code == 200
    assert r.json()["name"] == "my book"
    lib = client.get("/api/library").json()
    assert any(x["name"] == "my book" for x in lib["files"])
    assert any(x["name"] == "my book" for x in lib["recent"])


def test_upload_rejects_non_pdf(client):
    r = client.post("/api/books/upload", files={"file": ("x.txt", b"hello", "text/plain")})
    assert r.status_code == 400


def test_thumb_and_original(client, book):
    r = client.get(f"/api/books/{book['id']}/pages/0/thumb?r={enc({})}")
    assert r.status_code == 200 and r.headers["content-type"] == "image/webp"
    assert "immutable" in r.headers["cache-control"]
    r = client.get(f"/api/books/{book['id']}/pages/0/original")
    assert r.status_code == 200 and r.content[:2] == b"\xff\xd8"


def test_preview_applies_recipe(client, book):
    bid = book["id"]
    plain = client.get(f"/api/books/{bid}/pages/0/preview?r={enc({})}")
    edited = client.get(f"/api/books/{bid}/pages/0/preview?r={enc({'r': {'print': {'whiten_background': 100}}})}")
    assert plain.status_code == edited.status_code == 200
    assert plain.content != edited.content
    assert float(edited.headers["x-render-ms"]) >= 0


def test_low_preview_is_smaller_and_same_edit(client, book):
    """While a slider is dragged the phone asks for a small, lighter preview."""
    import cv2
    import numpy as np
    bid = book["id"]
    r = enc({"r": {"light": {"exposure": 30}}})
    full = client.get(f"/api/books/{bid}/pages/0/preview?r={r}")
    low = client.get(f"/api/books/{bid}/pages/0/preview?r={r}&q=low")
    assert full.status_code == low.status_code == 200
    assert len(low.content) * 2 < len(full.content)
    a = cv2.imdecode(np.frombuffer(full.content, np.uint8), cv2.IMREAD_COLOR)
    b = cv2.imdecode(np.frombuffer(low.content, np.uint8), cv2.IMREAD_COLOR)
    assert max(b.shape[:2]) <= 560 < max(a.shape[:2])
    small = cv2.resize(a, (b.shape[1], b.shape[0]), interpolation=cv2.INTER_AREA)
    assert abs(float(small.mean()) - float(b.mean())) < 3  # same look, just smaller


def test_preview_bad_page(client, book):
    assert client.get(f"/api/books/{book['id']}/pages/99/preview").status_code == 404


def test_project_roundtrip_and_persisted(client, book):
    bid = book["id"]
    proj = book["project"]
    proj["book"]["recipe"]["light"]["exposure"] = 25
    proj["excluded"] = [3]
    proj["pages"] = {"1": {"override": {"print": {"line_darken": 50}}}}
    r = client.put(f"/api/books/{bid}/project", json=proj)
    assert r.status_code == 200, r.text
    again = client.get(f"/api/books/{bid}").json()["project"]
    assert again["book"]["recipe"]["light"]["exposure"] == 25
    assert again["excluded"] == [3]
    assert again["pages"]["1"]["override"] == {"print": {"line_darken": 50}}


def test_presets_crud(client):
    names = [p["slug"] for p in client.get("/api/presets").json()]
    assert {"clean-bw", "color-worksheet", "faint-pages", "coloring-tracing"} <= set(names)
    p = client.post("/api/presets", json={"name": "My Look", "recipe": {"light": {"contrast": 10}}}).json()
    assert p["slug"] == "my-look" and not p["builtin"]
    p2 = client.patch("/api/presets/my-look", json={"name": "Better Look"}).json()
    assert p2["slug"] == "better-look"
    assert client.delete("/api/presets/better-look").json()["ok"]
    assert client.delete("/api/presets/clean-bw").status_code == 400  # built-in


def test_apply_to_folder(client, samples):
    # samples dir holds scanned/digital/mixed; open one, push a recipe to the others
    b = client.post("/api/books/open", json={"path": str(samples["scanned"])}).json()
    sibs = {s["name"] for s in client.get(f"/api/books/{b['id']}/siblings").json()}
    assert {"digital", "mixed"} <= sibs and "scanned" not in sibs
    r = client.post(f"/api/books/{b['id']}/apply-to-folder",
                    json={"recipe": {"print": {"whiten_background": 77}},
                          "crop": {"x": 0.1, "y": 0, "w": 0.8, "h": 1, "angle": 0},
                          "parts": {"recipe": True, "crop": True}}).json()
    assert set(r["updated"]) >= {"digital", "mixed"} and not r["failed"]
    d = client.post("/api/books/open", json={"path": str(samples["digital"])}).json()
    assert d["project"]["book"]["recipe"]["print"]["whiten_background"] == 77
    assert d["project"]["book"]["crop"]["x"] == 0.1
    # the source book itself is untouched by the server (client handles it)
    again = client.get(f"/api/books/{b['id']}").json()
    assert again["project"]["book"]["recipe"]["print"]["whiten_background"] == 0


def test_page_identity_crop_overrides_book_crop(client, samples, tmp_path):
    from printprep.engine.crop import merge_crop
    from printprep.engine.recipe import Crop
    assert merge_crop(Crop(x=0.2, w=0.5), Crop()) is None   # explicit "no crop" on a page wins
    assert merge_crop(Crop(x=0.2, w=0.5), None).x == 0.2


def _wait(client, jid, timeout=120):
    t = time.time()
    while time.time() - t < timeout:
        s = client.get(f"/api/jobs/{jid}").json()
        if s["status"] in ("done", "error", "cancelled"):
            return s
        time.sleep(0.1)
    raise TimeoutError


def test_export_job_and_sse(client, book):
    bid = book["id"]
    proj = client.get(f"/api/books/{bid}").json()["project"]
    proj["imposition"]["mode"] = "booklet"
    proj["excluded"] = []
    job = client.post(f"/api/books/{bid}/export", json={"project": proj}).json()
    with client.stream("GET", f"/api/jobs/{job['id']}/events") as s:
        events = [json.loads(line[6:]) for line in s.iter_lines() if line.startswith("data: ")]
    assert events[-1]["status"] == "done", events[-1]
    assert any(e["stage"] == "pages" for e in events)
    res = events[-1]["result"]
    assert res["pages_out"] == 4
    f = client.get(f"/api/jobs/{job['id']}/file")
    assert f.status_code == 200 and f.content[:5] == b"%PDF-"


def test_export_cancel(client, book):
    bid = book["id"]
    job = client.post(f"/api/books/{bid}/export").json()
    client.delete(f"/api/jobs/{job['id']}")
    s = _wait(client, job["id"])
    assert s["status"] in ("cancelled", "done")  # tiny book may finish first


def test_export_no_pages(client, book):
    bid = book["id"]
    proj = client.get(f"/api/books/{bid}").json()["project"]
    proj["excluded"] = list(range(7))
    r = client.post(f"/api/books/{bid}/export", json={"project": proj})
    assert r.status_code == 400
