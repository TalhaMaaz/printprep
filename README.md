# PrintPrep

Make PDFs print crisp, dark and booklet-ready, right in your browser.

**[Open PrintPrep](https://talhamaaz.github.io/printprep/)**

Scanned books and notes often print faint, gray or crooked. PrintPrep cleans up the pages and arranges them for printing.

- **Clean up pages:** darken faint lines, whiten gray or yellow paper, remove specks, straighten and crop
- **Edit the whole book or a single page,** and compare with the original
- **Choose a layout:** single pages, two per sheet, or a folded booklet with the pages reordered for you
- **Private:** your PDFs stay on your device and are never uploaded; after the first visit the app is designed to work offline

It comes in two versions that share one interface:

| Version | How it runs |
|---|---|
| **In the browser** (the link above) | React and TypeScript, with MuPDF and OpenCV compiled to WebAssembly |
| **On your computer** | A Python engine with a FastAPI server and a command line tool |

Automated tests check that both give matching results.

The rest of this page covers running it yourself and how it works.

## Setup (Linux)

```bash
# 1. uv (manages Python 3.12 + deps for this project; no sudo)
curl -LsSf https://astral.sh/uv/install.sh | sh
# 2. Node.js 20+ is needed once, to build the web UI (npm ships with it)
```

## Run

```bash
./run.sh          # installs/updates deps, builds the UI if needed, opens on http://127.0.0.1:8765
./run.sh --lan    # also reachable from your phone on the same Wi-Fi (prints the address)
```

### From your phone

```bash
./run.sh --lan               # anyone on your Wi-Fi can open it
./run.sh --lan --pin 1234    # other devices must enter the PIN first (this computer never does)
```

The terminal prints the phone address and a QR code; the 📱 button in the app shows the same QR.
On the phone: the page list opens from the top-left button, the controls live in a bottom sheet
(drag or tap its handle), and you can upload PDFs and download exports. Nothing leaves your network.

Development with hot reload: `make dev`, then open http://127.0.0.1:5173.
Other targets: `make test`, `make bench` (preview latency against a running server).

Your edits auto-save per book (keyed by the PDF's contents) in `~/.local/share/printprep/projects/`.
Exports land in `~/.local/share/printprep/exports/` and are downloadable from the export dialog.
Set `PRINTPREP_DATA=/some/dir` to keep all app data elsewhere.

### Editing model

- **All pages vs Only page N**: the switch at the top of Adjust/Crop decides where edits go. Page edits are stored
  as a small difference on top of the book's edits, so later book-wide changes still reach that page.
  Pages with their own edits get an orange dot in the grid.
- **Presets**: apply, save the current look, rename/delete your own, import/export as `.printprep.json`.
- **Copy / Paste**: copy a page's edits (optionally its crop) and paste to this page, all checked pages,
  all pages, or every PDF in the same folder.
- **Crop**: drag the box or its handles, aspect presets (Free, Original, A4, Letter, Square, 3:4, 4:3),
  Straighten ±15°. Digital pages are cropped losslessly (CropBox).
- **Viewer**: pages scroll continuously like a PDF viewer; the page in view is the "current" page that
  "Only page N" and the crop tool act on. The left column shows large thumbnails; untick a page to skip it.
- **Export a whole folder**: in the Export dialog choose *Whole folder*. Every PDF next to this book is
  exported with this book's layout and compression (each keeps its own edits) and you get one `.zip`.
- **Unselected pages** are simply left out: later pages move up. Blank pages (to reach a multiple of 4)
  go just before the back cover when it is printed (so it stays on the outside), otherwise at the end;
  *Print layout → Blank pages* lets you choose.

## In-browser version (no server) — the one to host

The same app can run **entirely in the browser**: the PDF engine (mupdf.js, WebAssembly), the edit tools
(OpenCV.js) and export all run on the phone or computer, and books stay in the browser's storage. Hosting is
then just static files, free.

```bash
cd web && npm run dev:local        # develop (http://localhost:5174)
cd web && npm run build:local      # build -> web/dist-local/ (static files)
```

- **Publish** (free, permanent link): `deploy/github-pages.sh` (needs `gh auth login`), or drag
  `web/dist-local` into Cloudflare Pages ("Upload assets"). Any static host works; paths are relative.
- **On the phone**: open the link in Safari, *Share → Add to Home Screen*. It then opens full-screen like an
  app, works offline, and keeps its books (Safari clears storage of sites that are only bookmarked).
- **Same results as the server**: `web/src/engine/pipeline.ts` is a line-by-line port of the Python pipeline;
  `pipeline.parity.test.ts` checks 26 cases (every tool + presets) against Python output
  (`scripts/make_pipeline_fixtures.py` regenerates them). `exporter.e2e.test.ts` folds exported booklets back
  and checks the page order, like `tests/test_selection_e2e.py`.
- **Differences from the server**: untouched pages are copied as they are (their images are not re-compressed;
  edited pages are), and books are exported one at a time. Needs a recent browser (Safari 16.4+, Chrome 108+).
- Code: `web/src/engine/` — `localApi.ts` (answers the same calls as the server), `db.ts` (IndexedDB),
  `pool.ts` + `worker.ts` (engine threads), `pipeline.ts`, `exporter.ts`, `defaults.ts`.

## Online server mode (Hugging Face Space, now paid)

For someone who can't run it on their own computer. `printprep serve --hosted`
(what the `Dockerfile` runs) is the internet mode:

- everyone, every device, must enter the password in `PRINTPREP_PASSWORD` (8+ characters; 10 wrong tries locks that address out for 15 min);
- books can only be **uploaded**: opening files by path on the server is refused;
- uploads are limited to 300 MB; books unused for 7 days, the oldest books beyond 8 GB, and exports older than a day are deleted automatically
  (`PRINTPREP_KEEP_DAYS`, `PRINTPREP_MAX_UPLOAD_MB`, `PRINTPREP_MAX_LIBRARY_GB`).

To set it up:

1. Make a free account at huggingface.co, then **New Space**: any name, SDK **Docker** → *Blank*, hardware **CPU basic (free)**, visibility **Public**.
   The password protects the app; "Public" only makes the source code visible.
2. In the Space: **Settings → Variables and secrets → New secret**: name `PRINTPREP_PASSWORD`, value a long password.
3. Create an access token with *write* permission (huggingface.co/settings/tokens), then upload the app:
   ```bash
   deploy/hf-space.sh YOUR-USERNAME/printprep
   ```
   git asks for your username and, as the password, the token. The Space builds for a few minutes.
4. Open it at `https://YOUR-USERNAME-printprep.hf.space` (the direct address, full screen; send this one) and enter the password.
   Run the script again after changing the code to update it.

Free-plan limits: the Space sleeps after 48 h without visitors (the next visit wakes it in about a minute), and its disk is wiped
whenever it restarts or sleeps, so uploaded books and edits are lost then. Keep the original and printed PDFs on the device.
Paid persistent storage (mounted at `/data`) is used automatically if added.

## CLI

```bash
uv run printprep input.pdf --preset clean-bw --pages 1-10 --booklet --compress balanced -o out.pdf
uv run printprep presets                 # list presets
uv run printprep samples samples/        # generate synthetic test PDFs
```

Useful flags: `--recipe my.json` (layered on top of `--preset`), `--2up`, `--paper A4|Letter|A3`,
`--duplex short|long`, `--outer-mm`, `--gutter-mm`, `--original-size`, `--crop-marks`,
`--compress none|small|balanced|high`, `--dpi 200`, `--workers N`, `--json`.

The source PDF is never modified; output defaults to `<name>.print.pdf`.

## How it works

Pipeline: **select pages → crop → edit (book recipe + per-page overrides) → rebuild → impose → compress**.

- **One rule for every page.** A page you haven't edited is copied into the output untouched (a plain crop
  just trims it, losslessly). A page you have edited is rendered exactly the way a PDF viewer draws it
  (all image layers, masks, text and drawings), your edits are applied to those pixels, and the result is
  placed back into the PDF. No special handling for "scanned" vs "digital" pages.
- **Recipes**: an edit is a JSON recipe; `printprep/engine/pipeline.py::apply` is a pure function used for
  both preview and export. Spatial radii are defined at 300 ppi and scaled to the real ppi, so the
  ~1000px preview matches the export (enforced by tests).
- **Compression** (pure Python, nothing extra to install): edited pages are encoded once, in parallel, at the
  compression resolution; other images are downsampled to the target DPI and re-encoded (JPEG, or CCITT G4
  for pure black & white), then qpdf cleans up the file. If compression would make the file bigger,
  the uncompressed file is kept.

### Recipe schema (v1)

```jsonc
{
  "schema": 1,
  "auto_enhance": false,
  "light":  { "exposure":0, "brilliance":0, "highlights":0, "shadows":0,
              "contrast":0, "brightness":0, "black_point":0 },          // -100..100
  "color":  { "saturation":0, "vibrance":0, "warmth":0, "tint":0, "grayscale":false },
  "detail": { "sharpness":0, "definition":0, "noise_reduction":0, "vignette":0 },
  "print":  { "whiten_background":0, "line_darken":0, "despeckle":0,       // 0..100
              "deskew": "off" | "auto" | {"angle": -1.2},
              "threshold": { "enabled":false, "block":31, "offset":10 } }
}
```

### How the controls differ from iOS Photos (honest notes)

- **Exposure, Brightness, Contrast, Highlights, Shadows, Black Point, Warmth, Tint**: global tone curves folded
  into one LUT. Same intent as Photos. Photos' Highlights/Shadows are partly local (adapt per region); ours are global.
- **Brilliance**: Apple's is proprietary adaptive tone mapping. Ours = shadow lift + highlight pull-down + mild
  CLAHE local contrast. Similar direction, flatter result on photos; on documents it's close.
- **Definition**: large-radius unsharp mask on lightness (midtone local contrast). Close in spirit.
- **Saturation / Vibrance**: chroma scaled in CIELAB; vibrance favours muted colours. Photos additionally
  protects skin tones; ours doesn't.
- **Noise reduction**: edge-preserving bilateral filter. Smoother/plasticky at high values compared to Apple's.
- **Auto-enhance**: percentile levels + paper-based white balance. Good on documents, not a match for Apple's
  scene analysis on photos.

## Architecture

```
web (React + Vite + TS + Tailwind + Zustand) ──HTTP/SSE──▶ api (FastAPI) ──▶ engine (pure library) ◀── CLI
```

- Render URLs carry the recipe as base64url JSON (`?r=`), plus an engine fingerprint (`?e=`), so previews and
  thumbnails are stateless and cached by the browser, and caches can never go stale after a pipeline change.
- The preview loader keeps at most one request in flight per viewer and always catches up to the latest
  slider value (no queue of stale frames).
- Preview round-trip on the dev laptop: ~19–23 ms p50 / <24 ms p95 (see `make bench`); target is 80 ms.
- Export runs as a background job (process pool for pages) with progress over Server-Sent Events and cancel.

## Tests

```bash
make test     # pytest (engine, CLI, API) + vitest (web)
```

Covers recipe merge, every control, preview/export parity per preset, layered-scan rendering, booklet order
(4/5/8/12 and 1–40 pages), crop (CropBox vs pixel), compression (smaller, pages preserved, G4 polarity,
DPI), per-page overrides, cancel, parallel == serial, original never modified, CLI.

## License

[AGPL-3.0-or-later](LICENSE). PrintPrep uses [MuPDF](https://mupdf.com/), which is AGPL-licensed, and [OpenCV](https://opencv.org/), which is Apache-2.0-licensed.
