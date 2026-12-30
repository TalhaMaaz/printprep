#!/usr/bin/env bash
# Upload PrintPrep to a Hugging Face Space (Docker).
#
#   deploy/hf-space.sh YOUR-HF-USERNAME/printprep
#
# The Space must already exist (huggingface.co/new-space, SDK: Docker, Blank).
# git asks for your Hugging Face username and an access token with "write"
# permission (huggingface.co/settings/tokens) the first time.
set -euo pipefail

SPACE="${1:?usage: deploy/hf-space.sh USERNAME/SPACE-NAME}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

echo "Fetching the Space…"
git clone --quiet "https://huggingface.co/spaces/$SPACE" "$WORK/space"

# replace everything in the Space with the current app (keep its git history)
find "$WORK/space" -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf {} +
tar -C "$ROOT" -cf - \
    --exclude='__pycache__' --exclude='node_modules' --exclude='web/dist' \
    --exclude='*.tsbuildinfo' \
    Dockerfile .dockerignore .python-version pyproject.toml uv.lock printprep \
    web/package.json web/package-lock.json web/index.html web/tsconfig.json web/vite.config.ts web/src \
  | tar -C "$WORK/space" -xf -
cp "$ROOT/deploy/space-README.md" "$WORK/space/README.md"

cd "$WORK/space"
git add -A
if git diff --cached --quiet; then
  echo "Nothing changed; the Space is up to date."
  exit 0
fi
git -c user.name="PrintPrep deploy" -c user.email="deploy@localhost" commit --quiet -m "Update PrintPrep"
echo "Uploading…"
git push --quiet
echo "Done. The Space is rebuilding: https://huggingface.co/spaces/$SPACE"
