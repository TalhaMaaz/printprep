// @vitest-environment node
// Export in the browser engine, end to end: a book whose pages say P1..Pn is
// exported as a booklet for many page selections; the sheets are read back,
// folded in code, and must read in order with blanks only where chosen
// (the same check as tests/test_selection_e2e.py for the Python engine).
import { writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import type * as MuPDF from 'mupdf'
import { DEFAULT_RECIPE, deepMerge } from '../lib/recipe'
import type { CV } from './cv'
import { newProject } from './defaults'
import { assemble, impose, planExport, processPage, save } from './exporter'

let mupdf: typeof MuPDF
let cv: CV
beforeAll(async () => {
  mupdf = await import('mupdf')
  const mod = createRequire(join(process.cwd(), 'package.json'))('@techstark/opencv-js')
  cv = typeof mod?.then === 'function' ? await mod : mod
}, 60_000)

function labelledBook(n: number): MuPDF.PDFDocument {
  const d = new mupdf.PDFDocument()
  const font = d.addSimpleFont(new mupdf.Font('Helvetica'))
  for (let i = 1; i <= n; i++) {
    const fonts = d.newDictionary(); fonts.put('F1', font)
    const res = d.newDictionary(); res.put('Font', fonts)
    d.insertPage(-1, d.addPage([0, 0, 420, 595], 0, res, `BT /F1 48 Tf 150 300 Td (P${i}) Tj ET`))
  }
  const buf = d.saveToBuffer('').asUint8Array().slice()
  d.destroy()
  return mupdf.Document.openDocument(buf, 'application/pdf').asPDF()!
}

/** read "Pn" labels from each sheet's left/right half and fold back into reading order */
function readBooklet(pdf: Uint8Array, longEdge = false): (string | null)[] {
  const d = mupdf.Document.openDocument(pdf, 'application/pdf')
  const sides: (string | null)[][] = []
  for (let k = 0; k < d.countPages(); k++) {
    const page = d.loadPage(k)
    const W = page.getBounds()[2]
    const slot: (string | null)[] = [null, null]
    const st = JSON.parse(page.toStructuredText('preserve-whitespace').asJSON()) as { blocks: { lines?: { text: string; bbox: { x: number; w: number } }[] }[] }
    for (const b of st.blocks) for (const l of b.lines ?? []) {
      if (!/^P\d+$/.test(l.text.trim())) continue
      let right = l.bbox.x + l.bbox.w / 2 > W / 2
      if (longEdge && k % 2 === 1) right = !right
      slot[right ? 1 : 0] = l.text.trim()
    }
    sides.push(slot)
    page.destroy()
  }
  const total = sides.length * 2
  const order: (string | null)[] = Array(total).fill(null)
  sides.forEach(([a, b], k) => {
    const s = k >> 1
    if (k % 2 === 0) { order[total - 1 - 2 * s] = a; order[2 * s] = b } else { order[2 * s + 1] = a; order[total - 2 - 2 * s] = b }
  })
  return order
}

function expected(sel: number[], blanks: 'end' | 'before_last'): (string | null)[] {
  const labels = sel.map((i) => `P${i}`)
  const pad = (4 - (labels.length % 4)) % 4
  if (blanks === 'before_last' && pad && labels.length >= 2) return [...labels.slice(0, -1), ...Array(pad).fill(null), labels.at(-1)!]
  return [...labels, ...Array(pad).fill(null)]
}

function exportBook(book: MuPDF.PDFDocument, n: number, excluded: number[], over: Record<string, unknown> = {}) {
  const p = newProject('/x.pdf', 'abc', n)
  p.excluded = excluded
  p.imposition = { ...p.imposition, mode: 'booklet', ...over }
  p.compression = { preset: 'none', dpi: null }
  const { jobs, imposition } = planExport(p)
  const outs = jobs.map((j) => processPage(mupdf, cv, book, j))
  const built = assemble(mupdf, book, outs)
  const sheets = impose(mupdf, built, imposition)
  return save(sheets)
}

describe('booklet export in the browser engine', () => {
  const cases: [number, number[]][] = [
    [24, []], [24, [21, 22, 23]], [24, [16, 17]], [24, [8]], [24, [0]], [24, [1, 2, 22]], [7, []], [5, [2]], [9, [0, 8]],
  ]
  for (const [n, ex] of cases) {
    it(`${n} pages, without ${ex.map((i) => i + 1).join(',') || 'none'} (auto blanks)`, () => {
      const book = labelledBook(n)
      const sel = Array.from({ length: n }, (_, i) => i + 1).filter((i) => !ex.includes(i - 1))
      const lastKept = !ex.includes(n - 1)
      expect(readBooklet(exportBook(book, n, ex))).toEqual(expected(sel, lastKept ? 'before_last' : 'end'))
    })
  }

  it('long-edge duplex: backs are rotated and still read in order', () => {
    const book = labelledBook(24)
    const ex = [3, 9, 10]
    const sel = Array.from({ length: 24 }, (_, i) => i + 1).filter((i) => !ex.includes(i - 1))
    expect(readBooklet(exportBook(book, 24, ex, { duplex: 'long', blanks: 'end' }), true)).toEqual(expected(sel, 'end'))
  })

  it('edited pages become images, untouched text stays text; the file is valid', () => {
    const book = labelledBook(8)
    const p = newProject('/x.pdf', 'abc', 8)
    p.imposition = { ...p.imposition, mode: '2up', crop_marks: true }
    p.compression = { preset: 'balanced', dpi: null }
    p.pages = { '2': { override: { print: { line_darken: 60 } } as never, crop: null } }
    p.book.recipe = deepMerge(DEFAULT_RECIPE, {})
    const { jobs, imposition } = planExport(p)
    const outs = jobs.map((j) => processPage(mupdf, cv, book, j))
    expect(outs.map((o) => o.kind)).toEqual(['copy', 'copy', 'image', 'copy', 'copy', 'copy', 'copy', 'copy'])
    const pdf = save(impose(mupdf, assemble(mupdf, book, outs), imposition))
    writeFileSync(join(process.env.PP_EXPORT_DIR ?? tmpdir(), 'pp-browser-export-2up.pdf'), pdf)
    const d = mupdf.Document.openDocument(pdf, 'application/pdf')
    expect(d.countPages()).toBe(4)
  })

  it('a square crop drawn on one page stays square on pages of other sizes', () => {
    const sizes: [number, number][] = [[588.2, 612.2], [566.2, 582.8], [420, 595], [842, 595]]
    const d = new mupdf.PDFDocument()
    for (const [w, h] of sizes) d.insertPage(-1, d.addPage([0, 0, w, h], 0, d.newDictionary(), ''))
    const book = mupdf.Document.openDocument(d.saveToBuffer('').asUint8Array().slice(), 'application/pdf').asPDF()!
    const p = newProject('/x.pdf', 'abc', sizes.length)
    p.compression = { preset: 'none', dpi: null }
    p.book.crop = { x: 0.1, y: 0.2, w: 0.6, h: (0.6 * 588.2) / 612.2, angle: 0, ratio: 1 }
    const { jobs } = planExport(p, sizes)
    const out = mupdf.Document.openDocument(save(assemble(mupdf, book, jobs.map((j) => processPage(mupdf, cv, book, j)))), 'application/pdf')
    for (let k = 0; k < sizes.length; k++) {
      const [x0, y0, x1, y1] = out.loadPage(k).getBounds()
      expect((x1 - x0) / (y1 - y0)).toBeCloseTo(1, 2)
    }
  })
})
