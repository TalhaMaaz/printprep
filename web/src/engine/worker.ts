// Engine thread: the PDF engine (mupdf.js, WebAssembly) off the main thread.
// Several of these run side by side (see pool.ts); each keeps its own copy of
// the open book.
import * as mupdf from 'mupdf'
import type { Imposition } from '../lib/api'
import type { Crop, Recipe } from '../lib/recipe'
import type { PageJob, PageOut } from './exporter'
import type { CV, Mat } from './cv'

export type EngineRequest =
  | { type: 'open'; id: string; data: ArrayBuffer }
  | { type: 'render'; id: string; page: number; long: number; thumb: number }
  | { type: 'edit'; id: string; page: number; proxy: Blob; pageWidthPt: number; recipe: Recipe; crop: Crop | null; out: 'preview' | 'thumb'; low: boolean }
  | { type: 'exportPage'; id: string; job: PageJob }
  | { type: 'assemble'; id: string; outs: PageOut[]; imposition: Imposition }

export interface RenderResult { proxy: Blob; thumb: Blob; w: number; h: number; ms: number }

const docs = new Map<string, mupdf.Document>() // book id -> open document (most recent last)
const KEEP = 2

function docFor(id: string): mupdf.Document {
  const d = docs.get(id)
  if (!d) throw new Error(`book ${id} is not open in this engine thread`)
  docs.delete(id); docs.set(id, d) // mark as recently used
  return d
}

function open(id: string, data: ArrayBuffer): [number, number][] {
  if (!docs.has(id)) {
    const doc = mupdf.Document.openDocument(data, 'application/pdf')
    if (doc.needsPassword()) { doc.destroy(); throw new Error('password-protected PDFs are not supported') }
    docs.set(id, doc)
    while (docs.size > KEEP) {
      const [old, d] = docs.entries().next().value as [string, mupdf.Document]
      d.destroy(); docs.delete(old)
    }
  }
  const doc = docFor(id)
  const sizes: [number, number][] = []
  for (let i = 0; i < doc.countPages(); i++) {
    const p = doc.loadPage(i)
    const [x0, y0, x1, y1] = p.getBounds()
    sizes.push([x1 - x0, y1 - y0])
    p.destroy()
  }
  return sizes
}

/** RGB bytes -> RGBA ImageData-compatible array */
function rgba(rgb: Uint8ClampedArray, n: number): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(n * 4)
  for (let i = 0, j = 0; i < n; i++, j += 3) {
    out[i * 4] = rgb[j]; out[i * 4 + 1] = rgb[j + 1]; out[i * 4 + 2] = rgb[j + 2]; out[i * 4 + 3] = 255
  }
  return out
}

async function render(id: string, page: number, long: number, thumbLong: number): Promise<RenderResult> {
  const t = performance.now()
  const doc = docFor(id)
  const p = doc.loadPage(page)
  const [x0, y0, x1, y1] = p.getBounds()
  const s = long / Math.max(x1 - x0, y1 - y0)
  const pix = p.toPixmap(mupdf.Matrix.scale(s, s), mupdf.ColorSpace.DeviceRGB, false, true)
  p.destroy()
  const w = pix.getWidth(), h = pix.getHeight()
  const proxy = new Blob([new Uint8Array(pix.asJPEG(92))], { type: 'image/jpeg' })

  // thumbnail: scale the same render down (decoding a heavy scan twice would double the cost)
  let thumb: Blob
  const ts = thumbLong / Math.max(w, h)
  if (typeof OffscreenCanvas !== 'undefined') {
    const big = new OffscreenCanvas(w, h)
    big.getContext('2d')!.putImageData(new ImageData(rgba(pix.getPixels(), w * h), w, h), 0, 0)
    const tw = Math.max(1, Math.round(w * ts)), th = Math.max(1, Math.round(h * ts))
    const small = new OffscreenCanvas(tw, th)
    const ctx = small.getContext('2d')!
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(big, 0, 0, tw, th)
    thumb = await small.convertToBlob({ type: 'image/jpeg', quality: 0.85 })
  } else {
    const p2 = doc.loadPage(page)
    const tp = p2.toPixmap(mupdf.Matrix.scale(s * ts, s * ts), mupdf.ColorSpace.DeviceRGB, false, true)
    p2.destroy()
    thumb = new Blob([new Uint8Array(tp.asJPEG(85))], { type: 'image/jpeg' })
    tp.destroy()
  }
  pix.destroy()
  return { proxy, thumb, w, h, ms: performance.now() - t }
}


// ---------------------------------------------------------------- edits (OpenCV.js, loaded on first use)
let cvp: Promise<{ cv: CV; P: typeof import('./pipeline') }> | null = null
const engine = () => (cvp ??= Promise.all([import('./cv').then((m) => m.loadCV()), import('./pipeline')]).then(([cv, P]) => ({ cv, P })))

/** small LRU of Mats (freed when dropped) */
class MatCache {
  private m = new Map<string, Mat>()
  constructor(private size: number) {}
  get(k: string): Mat | undefined { const v = this.m.get(k); if (v) { this.m.delete(k); this.m.set(k, v) } return v }
  put(k: string, v: Mat) {
    const old = this.m.get(k); if (old && old !== v) old.delete()
    this.m.delete(k); this.m.set(k, v)
    while (this.m.size > this.size) { const [key, val] = this.m.entries().next().value as [string, Mat]; val.delete(); this.m.delete(key) }
  }
}
const sources = new MatCache(6)   // decoded page images
const stageAs = new MatCache(6)   // slow part of the pipeline, per page + settings
const skews = new Map<string, number>()

async function toMat(cv: CV, blob: Blob): Promise<Mat> {
  const bmp = await createImageBitmap(blob)
  const c = new OffscreenCanvas(bmp.width, bmp.height)
  const ctx = c.getContext('2d')!
  ctx.drawImage(bmp, 0, 0)
  bmp.close()
  const rgba = cv.matFromImageData(ctx.getImageData(0, 0, c.width, c.height))
  const rgb = new cv.Mat(); cv.cvtColor(rgba, rgb, cv.COLOR_RGBA2RGB); rgba.delete()
  return rgb
}

/** Mat (RGB or gray) -> JPEG Blob */
export async function encode(cv: CV, img: Mat, quality: number): Promise<Blob> {
  const rgba = new cv.Mat()
  cv.cvtColor(img, rgba, img.channels() === 1 ? cv.COLOR_GRAY2RGBA : cv.COLOR_RGB2RGBA)
  const c = new OffscreenCanvas(rgba.cols, rgba.rows)
  c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(rgba.data), rgba.cols, rgba.rows), 0, 0)
  rgba.delete()
  return c.convertToBlob({ type: 'image/jpeg', quality })
}

function shrink(cv: CV, img: Mat, long: number): Mat {
  const s = long / Math.max(img.rows, img.cols)
  if (s >= 1) return img.clone()
  const out = new cv.Mat()
  cv.resize(img, out, new cv.Size(Math.max(1, Math.round(img.cols * s)), Math.max(1, Math.round(img.rows * s))), 0, 0, cv.INTER_AREA)
  return out
}

async function edit(m: Extract<EngineRequest, { type: 'edit' }>): Promise<Blob> {
  const { cv, P } = await engine()
  const base = `${m.id}:${m.page}`
  // while a slider is dragged, work on a smaller copy (about 3x faster); the
  // pipeline scales every radius by ppi, so it looks the same, just softer
  const size = m.low ? 560 : 0
  const srcKey = `${base}:${size}`
  let src = sources.get(srcKey)
  if (!src) {
    let full = sources.get(`${base}:0`)
    if (!full) { full = await toMat(cv, m.proxy); sources.put(`${base}:0`, full) }
    src = size ? shrink(cv, full, size) : full
    if (size) sources.put(srcKey, src)
  }
  const ppi = src.cols / (m.pageWidthPt / 72)
  const aKey = `${srcKey}:${P.stageAKey(m.recipe, m.crop)}`
  let a = stageAs.get(aKey)
  if (!a) {
    // the straighten angle is measured once per page, on the full-size image
    const skew = () => {
      let v = skews.get(base)
      if (v === undefined) { v = P.estimateSkew(cv, sources.get(`${base}:0`) ?? src); skews.set(base, v) }
      return v
    }
    a = P.stageA(cv, src, m.recipe, ppi, m.crop, skew)
    stageAs.put(aKey, a)
  }
  let out = P.stageB(cv, a, m.recipe, ppi)
  if (m.out === 'thumb') { const t = shrink(cv, out, 360); out.delete(); out = t }
  try {
    return await encode(cv, out, m.out === 'thumb' ? 0.82 : m.low ? 0.7 : 0.88)
  } finally { out.delete() }
}

self.onmessage = async (e: MessageEvent<EngineRequest & { rid: number }>) => {
  const m = e.data
  const post = (msg: unknown) => (self as unknown as Worker).postMessage(msg)
  try {
    if (m.type === 'open') post({ rid: m.rid, ok: true, data: open(m.id, m.data) })
    else if (m.type === 'render') post({ rid: m.rid, ok: true, data: await render(m.id, m.page, m.long, m.thumb) })
    else if (m.type === 'edit') post({ rid: m.rid, ok: true, data: await edit(m) })
    else if (m.type === 'exportPage') {
      const { cv } = await engine()
      const X = await import('./exporter')
      const out = X.processPage(mupdf, cv, docFor(m.id), m.job)
      ;(self as unknown as Worker).postMessage({ rid: m.rid, ok: true, data: out }, out.kind === 'image' ? [out.data.buffer] : [])
    } else if (m.type === 'assemble') {
      const X = await import('./exporter')
      const src = docFor(m.id).asPDF()
      if (!src) throw new Error('not a PDF')
      const built = X.assemble(mupdf, src, m.outs)
      const sheets = X.impose(mupdf, built, m.imposition)
      const pdf = X.save(sheets)
      const pages = sheets.countPages()
      if (sheets !== built) sheets.destroy()
      built.destroy()
      ;(self as unknown as Worker).postMessage({ rid: m.rid, ok: true, data: { pdf, pages } }, [pdf.buffer])
    }
  } catch (err) {
    post({ rid: m.rid, ok: false, error: String((err as Error)?.message ?? err) })
  }
}

// tell the pool we are ready (messages sent while the engine was still loading could be lost)
;(self as unknown as Worker).postMessage({ ready: true })
