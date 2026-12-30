"""`printprep serve`: run the API + built web UI with uvicorn."""

from __future__ import annotations

import argparse
import os
import socket
import sys
from pathlib import Path


def lan_ip() -> str | None:
    """Best-effort LAN address (no packets are sent)."""
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("10.255.255.255", 1))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except OSError:
        return None


def main(argv: list[str] | None = None) -> int:
    import uvicorn

    from .app import WEB_DIST, create_app

    ap = argparse.ArgumentParser(prog="printprep serve")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--lan", action="store_true", help="listen on 0.0.0.0 so phones on your Wi-Fi can connect")
    ap.add_argument("--pin", help="with --lan: other devices must enter this PIN (this computer never needs it)")
    ap.add_argument("--library", type=Path, help="folder of PDFs to show on the home screen")
    ap.add_argument("--reload", action="store_true", help="dev: auto-reload on code changes")
    ap.add_argument("--hosted", action="store_true",
                    help="run on the internet (e.g. a Hugging Face Space): password from $PRINTPREP_PASSWORD, "
                         "uploads only, old files deleted automatically")
    a = ap.parse_args(argv)

    if a.hosted:
        return serve_hosted(a)

    host = "0.0.0.0" if a.lan else a.host
    print(f"\n  PrintPrep  ->  http://127.0.0.1:{a.port}")
    lan_url = None
    if a.lan:
        ip = lan_ip()
        if ip:
            lan_url = f"http://{ip}:{a.port}"
            print(f"  On your phone (same Wi-Fi)  ->  {lan_url}" + ("   (PIN required)" if a.pin else ""))
            try:
                import segno
                segno.make(lan_url, error="m").terminal(compact=True)
            except Exception:
                pass
        else:
            print("  Couldn't find this computer's Wi-Fi address; is it connected?")
    if not WEB_DIST.is_dir():
        print("  (web UI not built: run `make web` or `./run.sh`; API only)")
    print()

    if a.reload:
        uvicorn.run("printprep.api.devapp:app", host=host, port=a.port, reload=True,
                    reload_dirs=[str(Path(__file__).resolve().parents[1])], log_level="warning")
    else:
        uvicorn.run(create_app(a.library, lan_url=lan_url, pin=a.pin), host=host, port=a.port, log_level="warning")
    return 0


def serve_hosted(a) -> int:
    """Internet mode. Settings come from environment variables (Space secrets)."""
    import uvicorn

    from .app import Hosted, create_app

    password = (a.pin or os.environ.get("PRINTPREP_PASSWORD") or "").strip()
    if len(password) < 8:
        print("PrintPrep (hosted): set the PRINTPREP_PASSWORD secret to a password of at least 8 characters.",
              file=sys.stderr)
        return 2
    if not os.environ.get("PRINTPREP_DATA"):
        # Hugging Face persistent storage (paid) is mounted at /data; otherwise the
        # container's own disk is used, which is wiped when the Space restarts
        persistent = Path("/data")
        if persistent.is_dir() and os.access(persistent, os.W_OK):
            os.environ["PRINTPREP_DATA"] = str(persistent / "printprep")
    env = os.environ.get
    hosted = Hosted(keep_days=float(env("PRINTPREP_KEEP_DAYS", 7)),
                    max_upload_mb=int(env("PRINTPREP_MAX_UPLOAD_MB", 300)),
                    max_library_gb=float(env("PRINTPREP_MAX_LIBRARY_GB", 8)))
    port = a.port if a.port != 8765 else int(env("PORT", 7860))
    print(f"PrintPrep (hosted) listening on port {port}", flush=True)
    uvicorn.run(create_app(a.library, pin=password, hosted=hosted), host="0.0.0.0", port=port,
                proxy_headers=True, forwarded_allow_ips="*", log_level="warning")
    return 0
