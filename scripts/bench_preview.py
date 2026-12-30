"""Preview latency benchmark against a running server.

  uv run python scripts/bench_preview.py samples/mixed.pdf [--url http://127.0.0.1:8765]

Each request uses a fresh slider value (no HTTP cache hits), like a drag.
"""
import argparse
import base64
import json
import statistics
import time

import httpx


def enc(d):
    return base64.urlsafe_b64encode(json.dumps(d, separators=(",", ":")).encode()).decode().rstrip("=")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("pdf")
    ap.add_argument("--url", default="http://127.0.0.1:8765")
    ap.add_argument("-n", type=int, default=100)
    ap.add_argument("--page", type=int, default=0)
    a = ap.parse_args()
    c = httpx.Client(base_url=a.url, timeout=30)
    book = c.post("/api/books/open", json={"path": a.pdf}).json()
    bid, pg = book["id"], a.page
    base = {"print": {"whiten_background": 80, "deskew": "auto", "despeckle": 50}}
    cases = {
        "exposure": lambda v: {"light": {"exposure": v}},
        "contrast": lambda v: {"light": {"contrast": v}},
        "saturation": lambda v: {"color": {"saturation": v}},
        "sharpness": lambda v: {"detail": {"sharpness": abs(v)}},
        "line_darken": lambda v: {"print": {"line_darken": abs(v)}},
        "whiten": lambda v: {"print": {"whiten_background": abs(v)}},
    }
    c.get(f"/api/books/{bid}/pages/{pg}/preview", params={"r": enc({"r": base})})  # warm proxy + stage A
    print(f"{'slider':<12} {'p50 ms':>7} {'p95 ms':>7} {'server p50':>11}")
    for name, mk in cases.items():
        rt, sv = [], []
        for i in range(a.n):
            v = (i * 7 % 200) - 100 + (i / 1000)
            r = {**base}
            for k, val in mk(v).items():
                r[k] = {**r.get(k, {}), **val}
            t = time.perf_counter()
            resp = c.get(f"/api/books/{bid}/pages/{pg}/preview", params={"r": enc({"r": r})})
            rt.append((time.perf_counter() - t) * 1000)
            sv.append(float(resp.headers["x-render-ms"]) + float(resp.headers["x-encode-ms"]))
        q = statistics.quantiles(rt, n=20)
        print(f"{name:<12} {statistics.median(rt):7.1f} {q[18]:7.1f} {statistics.median(sv):11.1f}")


if __name__ == "__main__":
    main()
