// Building the print PDF in the browser; mirrors printprep/engine/rebuild.py
// (per-page work + assemble) and impose.py (sheets). Pure functions over
// mupdf.js + OpenCV.js so they run in an engine thread and in Node tests.
import type * as MuPDF from 'mupdf'
import type { Imposition, Project } from '../lib/api'
import { pageCrop, pageRecipe } from '../lib/edits'
import { layout, resolveBlanks } from '../lib/impose'
import { isDefault, type Crop, type Recipe } from '../lib/recipe'
import type { CV, Mat } from './cv'
import * as P from './pipeline'

type Mupdf = typeof MuPDF

/** compress.PRESETS: image resolution (dpi) and JPEG quality */
export const COMPRESSION = { small: { dpi: 150, quality: 60 }, balanced: { dpi: 200, quality: 75 }, high: { dpi: 300, quality: 88 } } as const

/** export.export + rebuild.jobs_for: which pages, at what resolution, and how they are laid out */
export function planExport(project: Project, sizes?: [number, number][]): { jobs: PageJob[]; imposition: Imposition } {
  const n = project.source.pages
  const ex = new Set(project.excluded)
  const selected = Array.from({ length: n }, (_, i) => i).filter((i) => !ex.has(i))
  const c = project.compression
  const preset = c.preset === 'none' ? null : COMPRESSION[c.preset]
  const ppi = preset ? Math.min(300, c.dpi ?? preset.dpi) : 300
  const quality = preset ? preset.quality : null
  const jobs = selected.map((i) => {
    const recipe = pageRecipe(project, i)
    // pure B&W output stays crisp at 300 ppi
    return { page: i, recipe, crop: pageCrop(project, i, sizes?.[i]), ppi: recipe.print.threshold.enabled ? 300 : ppi, quality }
  })
  const imposition: Imposition = {
    ...project.imposition,
    blanks: resolveBlanks(project.imposition.blanks, selected, n),
    trim: { top: 0, bottom: 0, left: 0, right: 0 },
  }
  return { jobs, imposition }
}

export interface PageJob { page: number; recipe: Recipe; crop: Crop | null; ppi: number; quality: number | null }
export type PageOut =
  | { page: number; kind: 'copy'; crop: Crop | null }
  | { page: number; kind: 'image'; data: Uint8Array; size: [number, number] }

const cropIsIdentity = (c: Crop | null | undefined) => !c || (c.x === 0 && c.y === 0 && c.w === 1 && c.h === 1 && (c.angle ?? 0) === 0)

/** rebuild.needs_pixels: only real edits (or a straightened crop) need rendering */
export function needsPixels(recipe: Recipe, crop: Crop | null): boolean {
  return !isDefault(recipe) || (!!crop && Math.abs(crop.angle ?? 0) > 1e-3)
}

/** rebuild.process_page: render at ppi, run the pipeline, compress */
export function processPage(mupdf: Mupdf, cv: CV, doc: MuPDF.Document, job: PageJob): PageOut {
  const crop = cropIsIdentity(job.crop) ? null : job.crop
  if (!needsPixels(job.recipe, crop)) return { page: job.page, kind: 'copy', crop }
  const page = doc.loadPage(job.page)
  const [x0, y0, x1, y1] = page.getBounds()
  const pw = x1 - x0, ph = y1 - y0
  const pix = page.toPixmap(mupdf.Matrix.scale(job.ppi / 72, job.ppi / 72), mupdf.ColorSpace.DeviceRGB, false, true)
  page.destroy()
  const w = pix.getWidth(), h = pix.getHeight()
  const img: Mat = new cv.Mat(h, w, cv.CV_8UC3)
  // copy row by row (the pixmap may have padding at the end of each row)
  const stride = pix.getStride(), px = pix.getPixels(), dst: Uint8Array = img.data
  for (let y = 0; y < h; y++) dst.set(px.subarray(y * stride, y * stride + w * 3), y * w * 3)
  pix.destroy()
  const ppi = w / (pw / 72)
  const out: Mat = P.apply(cv, img, job.recipe, ppi, crop)
  img.delete()
  try {
    return { page: job.page, kind: 'image', data: encodeMat(mupdf, out, job.quality), size: crop ? [pw * crop.w, ph * crop.h] : [pw, ph] }
  } finally { out.delete() }
}

/** rebuild.encode_image: pure black & white stays lossless; otherwise JPEG (or lossless when not compressing) */
function encodeMat(mupdf: Mupdf, m: Mat, quality: number | null): Uint8Array {
  const gray = m.channels() === 1
  const d: Uint8Array = m.data
  let bilevel = gray
  if (gray) for (let i = 0; i < d.length; i++) if (d[i] !== 0 && d[i] !== 255) { bilevel = false; break }
  const pix = new mupdf.Pixmap(gray ? mupdf.ColorSpace.DeviceGray : mupdf.ColorSpace.DeviceRGB, [0, 0, m.cols, m.rows], false)
  const dst = pix.getPixels(), stride = pix.getStride(), row = m.cols * (gray ? 1 : 3)
  for (let y = 0; y < m.rows; y++) dst.set(d.subarray(y * row, (y + 1) * row), y * stride)
  try {
    return new Uint8Array(quality && !bilevel ? pix.asJPEG(quality) : pix.asPNG())
  } finally { pix.destroy() }
}

// ---------------------------------------------------------------- assemble + impose
function boxOf(obj: MuPDF.PDFObject): [number, number, number, number] {
  const crop = obj.getInheritable('CropBox')
  const media = obj.getInheritable('MediaBox')
  const box = crop.isArray() ? crop : media
  const v = [0, 1, 2, 3].map((k) => box.get(k).asNumber())
  return [Math.min(v[0], v[2]), Math.min(v[1], v[3]), Math.max(v[0], v[2]), Math.max(v[1], v[3])]
}

/** crop.apply_cropbox: a fractional crop of the displayed page -> CropBox (lossless) */
function applyCropbox(page: MuPDF.PDFPage, crop: Crop) {
  const obj = page.getObject()
  const rot = (((obj.getInheritable('Rotate').isNumber() ? obj.getInheritable('Rotate').asNumber() : 0) % 360) + 360) % 360
  const mb = (() => { const b = obj.getInheritable('MediaBox'); return [0, 1, 2, 3].map((k) => b.get(k).asNumber()) })()
  const [bx0, by0, bx1, by1] = boxOf(obj)
  const w = bx1 - bx0, h = by1 - by0
  // displayed page (y down, after rotation) -> unrotated PDF space (y up)
  const dw = rot % 180 ? h : w, dh = rot % 180 ? w : h
  const X0 = crop.x * dw, Y0 = crop.y * dh, X1 = (crop.x + crop.w) * dw, Y1 = (crop.y + crop.h) * dh
  const toPdf = (X: number, Y: number): [number, number] => {
    switch (rot) {
      case 90: return [bx0 + Y, by0 + X]
      case 180: return [bx1 - X, by0 + Y]
      case 270: return [bx1 - Y, by1 - X]
      default: return [bx0 + X, by1 - Y]
    }
  }
  const a = toPdf(X0, Y0), b = toPdf(X1, Y1)
  const r: [number, number, number, number] = [
    Math.max(Math.min(a[0], b[0]), mb[0]), Math.max(Math.min(a[1], b[1]), mb[1]),
    Math.min(Math.max(a[0], b[0]), mb[2]), Math.min(Math.max(a[1], b[1]), mb[3])]
  page.setPageBox('CropBox', r)
}

/** rebuild.assemble: the selected pages in order (copied or replaced by their edited image) */
export function assemble(mupdf: Mupdf, src: MuPDF.PDFDocument, outs: PageOut[]): MuPDF.PDFDocument {
  const out = new mupdf.PDFDocument()
  const map = out.newGraftMap()
  for (const po of outs) {
    if (po.kind === 'copy') {
      map.graftPage(-1, src, po.page)
      if (po.crop) {
        const p = out.loadPage(out.countPages() - 1)
        applyCropbox(p, po.crop)
        p.destroy()
      }
    } else {
      const [w, h] = po.size
      const img = out.addImage(new mupdf.Image(po.data))
      const xo = out.newDictionary(); xo.put('Im0', img)
      const res = out.newDictionary(); res.put('XObject', xo)
      out.insertPage(-1, out.addPage([0, 0, w, h], 0, res, `q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`))
    }
  }
  return out
}

/** impose.impose: pages placed on sheets as vector Form XObjects (text stays sharp) */
export function impose(mupdf: Mupdf, doc: MuPDF.PDFDocument, s: Imposition): MuPDF.PDFDocument {
  if (s.mode === 'none' || doc.countPages() === 0) return doc
  const n = doc.countPages()
  const sizes: [number, number][] = []
  for (let i = 0; i < n; i++) { const p = doc.loadPage(i); const [x0, y0, x1, y1] = p.getBounds(); sizes.push([x1 - x0, y1 - y0]); p.destroy() }
  const lay = layout(sizes, { ...s, trim: { top: 0, bottom: 0, left: 0, right: 0 } })
  const [W, H] = lay.sheet!
  const out = new mupdf.PDFDocument()
  const map = out.newGraftMap()
  const forms = new Map<number, { ref: MuPDF.PDFObject; box: number[]; rot: number }>()

  const formOf = (i: number) => {
    let f = forms.get(i)
    if (f) return f
    const pg = doc.findPage(i)
    const box = boxOf(pg)
    const rotObj = pg.getInheritable('Rotate')
    const rot = (((rotObj.isNumber() ? rotObj.asNumber() : 0) % 360) + 360) % 360
    const c = pg.get('Contents')
    const parts: Uint8Array[] = []
    if (c.isArray()) c.forEach((s) => parts.push(s.readStream().asUint8Array().slice()))
    else if (!c.isNull()) parts.push(c.readStream().asUint8Array().slice())
    const len = parts.reduce((t, p) => t + p.length + 1, 0)
    const buf = new Uint8Array(len)
    let o = 0
    for (const p of parts) { buf.set(p, o); o += p.length; buf[o++] = 10 }
    const form = out.newDictionary()
    form.put('Type', out.newName('XObject')); form.put('Subtype', out.newName('Form'))
    const bb = out.newArray(); box.forEach((v) => bb.push(out.newReal(v))); form.put('BBox', bb)
    const res = pg.getInheritable('Resources')
    if (!res.isNull()) form.put('Resources', map.graftObject(res))
    f = { ref: out.addStream(buf, form), box, rot }
    forms.set(i, f)
    return f
  }

  for (const side of lay.sides) {
    const xobjs = out.newDictionary()
    let content = ''
    side.slots.forEach((slot, k) => {
      if (slot.page === null) return
      const f = formOf(slot.page)
      const [bx0, by0, bx1, by1] = f.box
      const w = bx1 - bx0, h = by1 - by0
      const rot = (f.rot + slot.rotate) % 360
      const dw = rot % 180 ? h : w, dh = rot % 180 ? w : h
      const [sx0, sy0, sx1, sy1] = slot.rect
      const sc = Math.min((sx1 - sx0) / dw, (sy1 - sy0) / dh)
      // centre inside the slot (keep_proportion), PDF space is y-up
      const ox = sx0 + ((sx1 - sx0) - dw * sc) / 2
      const oy = H - sy1 + ((sy1 - sy0) - dh * sc) / 2
      let m: number[]
      switch (rot) {
        case 90: m = [0, -sc, sc, 0, ox - sc * by0, oy + sc * (w + bx0)]; break
        case 180: m = [-sc, 0, 0, -sc, ox + sc * (w + bx0), oy + sc * (h + by0)]; break
        case 270: m = [0, sc, -sc, 0, ox + sc * (h + by0), oy - sc * bx0]; break
        default: m = [sc, 0, 0, sc, ox - sc * bx0, oy - sc * by0]
      }
      xobjs.put(`P${k}`, f.ref)
      content += `q ${m.map((v) => +v.toFixed(5)).join(' ')} cm /P${k} Do Q\n`
      if (s.crop_marks) content += cropMarks(sx0, H - sy1, sx1, H - sy0)
    })
    const res = out.newDictionary(); res.put('XObject', xobjs)
    out.insertPage(-1, out.addPage([0, 0, W, H], 0, res, content))
  }
  return out
}

/** impose._crop_marks: short lines just outside each page's corners */
function cropMarks(x0: number, y0: number, x1: number, y1: number, len = 10, gap = 3): string {
  let c = 'q 0 0 0 RG 0.3 w\n'
  for (const [x, dx] of [[x0, -1], [x1, 1]]) for (const [y, dy] of [[y0, -1], [y1, 1]]) {
    c += `${x + dx * gap} ${y} m ${x + dx * (gap + len)} ${y} l S\n`
    c += `${x} ${y + dy * gap} m ${x} ${y + dy * (gap + len)} l S\n`
  }
  return c + 'Q\n'
}

export function save(doc: MuPDF.PDFDocument): Uint8Array {
  return doc.saveToBuffer('compress,garbage').asUint8Array().slice()
}
