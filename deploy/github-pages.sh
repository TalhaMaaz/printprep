#!/usr/bin/env bash
# Publish the in-browser PrintPrep (web/dist-local) to GitHub Pages: free, with a
# permanent https link. The built app goes to the gh-pages branch; the source on main is
# never touched.
#
#   deploy/github-pages.sh [repo-name]        (default: printprep)
#
# Needs the GitHub CLI signed in (gh auth status). Run it again to update the site.
set -euo pipefail

NAME="${1:-printprep}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OWNER="$(gh api user -q .login)"

echo "Building the in-browser app…"
(cd "$ROOT/web" && npm run build:local >/dev/null)

if ! gh repo view "$OWNER/$NAME" >/dev/null 2>&1; then
  echo "Creating github.com/$OWNER/$NAME (public: GitHub Pages is free for public repositories)…"
  gh repo create "$NAME" --public --description "PrintPrep: make PDFs print crisp, dark and booklet-ready (runs in your browser)" >/dev/null
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
cp -r "$ROOT/web/dist-local/." "$WORK/"
touch "$WORK/.nojekyll"   # serve files as they are (no Jekyll processing)
cd "$WORK"
git init -q -b gh-pages
git add -A
git -c user.name="PrintPrep deploy" -c user.email="deploy@localhost" commit -q -m "Publish PrintPrep"
echo "Uploading…"
git push -q -f "git@github.com:$OWNER/$NAME.git" gh-pages

# turn on Pages for the gh-pages branch (first time only)
gh api "repos/$OWNER/$NAME/pages" >/dev/null 2>&1 || \
  gh api -X POST "repos/$OWNER/$NAME/pages" -f 'source[branch]=gh-pages' -f 'source[path]=/' >/dev/null

echo "Done. In a minute or two it is live at: https://$OWNER.github.io/$NAME/"
