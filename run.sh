#!/usr/bin/env bash
# PrintPrep: one command to install/update deps, build the UI if needed, and start.
#   ./run.sh            -> http://127.0.0.1:8765
#   ./run.sh --lan      -> also reachable from your phone on the same Wi-Fi
set -euo pipefail
cd "$(dirname "$0")"

UV="$(command -v uv || echo "$HOME/.local/bin/uv")"
if [ ! -x "$UV" ]; then
  echo "uv is not installed. Install it with:  curl -LsSf https://astral.sh/uv/install.sh | sh" >&2
  exit 1
fi
"$UV" sync --quiet

# (re)build the web UI when sources are newer than the last build
if [ ! -f web/dist/index.html ] || [ -n "$(find web/src web/index.html -newer web/dist/index.html -print -quit 2>/dev/null)" ]; then
  if ! command -v npm >/dev/null; then
    echo "npm is needed once to build the UI (install Node.js 20+)." >&2
    exit 1
  fi
  echo "Building web UI..."
  (cd web && { [ -d node_modules ] || npm ci --no-fund --no-audit; } && npm run build --silent)
fi

# run the server as this shell's own process, so Ctrl+C / closing the terminal always stops it
exec .venv/bin/printprep serve "$@"
