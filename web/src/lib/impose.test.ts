import { describe, expect, it } from 'vitest'
import type { Imposition, SheetLayout } from './api'
import fixture from './impose.fixture.json'
import { bookletSides, contentTrim, layout, NO_TRIM, readingOrder, resolveBlanks, sideShift } from './impose'

// Regenerate the fixture after changing impose.py (see git history / README "Tests").
describe('browser layout == Python export layout', () => {
  for (const [k, c] of (fixture as { sizes: [number, number][]; imposition: Imposition; expected: SheetLayout }[]).entries()) {
    it(`case ${k}: ${c.imposition.mode} ${c.imposition.paper} ${c.imposition.orientation} ${c.sizes.length}p`, () => {
      const got = layout(c.sizes, c.imposition)
      expect(got.pages).toBe(c.expected.pages)
      expect(got.padded).toBe(c.expected.padded)
      expect(got.sides.length).toBe(c.expected.sides.length)
      if (c.expected.sheet) got.sheet!.forEach((v, i) => expect(v).toBeCloseTo(c.expected.sheet![i], 6))
      got.sides.forEach((side, i) => {
        const exp = c.expected.sides[i]
        expect(side.side).toBe(exp.side)
        expect(side.sheet).toBe(exp.sheet)
        if (exp.crop) side.crop!.forEach((v, q) => expect(v).toBeCloseTo(exp.crop![q], 6))
        else expect(side.crop).toBeNull()
        side.slots.forEach((sl, j) => {
          expect(sl.page).toBe(exp.slots[j].page)
          expect(sl.rotate).toBe(exp.slots[j].rotate)
          sl.rect.forEach((v, q) => expect(v).toBeCloseTo(exp.slots[j].rect[q], 6))
        })
      })
    })
  }

  it('booklet order for 8 pages', () => {
    expect(bookletSides(8)).toEqual([[7, 0], [1, 6], [5, 2], [3, 4]])
  })
})

describe('auto trim', () => {
  const base = (fixture as { imposition: Imposition }[])[0].imposition
  it('cuts exactly to the pages, so nothing of a page is lost', () => {
    const sizes: [number, number][] = Array(8).fill([588, 612]) // near-square pages like the Frimousse book
    const t = contentTrim(sizes, { ...base, mode: 'booklet' })
    expect(t.top).toBeGreaterThan(0.05)
    expect(t.bottom).toBeCloseTo(t.top, 3) // pages are centred
    const lay = layout(sizes, { ...base, mode: 'booklet', trim: t })
    for (const side of lay.sides) for (const sl of side.slots) {
      if (sl.page === null) continue
      expect(sl.rect[1]).toBeGreaterThanOrEqual(side.crop![1] - 1e-6)
      expect(sl.rect[3]).toBeLessThanOrEqual(side.crop![3] + 1e-6)
    }
  })
  it('no layout -> no trim', () => {
    expect(contentTrim([[420, 595]], { ...base, mode: 'none' })).toEqual(NO_TRIM)
  })
})

describe('facing-pages check', () => {
  const imp = { ...(fixture as { imposition: Imposition }[])[0].imposition, mode: 'booklet' as const, blanks: 'end' as const }
  const N = 24
  const all = (n: number) => Array.from({ length: n }, (_, i) => i)
  it('nothing removed or only the end removed -> no warning', () => {
    expect(sideShift(all(24), imp, N)).toBeNull()
    expect(sideShift(all(21), imp, N)).toBeNull() // dropped 22-24
  })
  it('one page removed in the middle -> later pages switch sides', () => {
    const sel = all(24).filter((i) => i !== 8) // drop page 9
    expect(sideShift(sel, imp, N)).toEqual({ from: 10, to: 24, count: 15 })
  })
  it('two pages removed -> sides preserved', () => {
    expect(sideShift(all(24).filter((i) => i !== 8 && i !== 9), imp, N)).toBeNull()
  })
  it('blanks before the last page: the back cover itself is not reported', () => {
    const sel = all(24).filter((i) => i < 20 || i === 23) // drop 21-23, keep back cover
    expect(sideShift(sel, { ...imp, blanks: 'before_last' }, N)).toBeNull()
  })
  it('reading order puts blanks before the back cover', () => {
    expect(readingOrder(5, 'before_last')).toEqual([0, 1, 2, 3, null, null, null, 4])
    expect(readingOrder(5)).toEqual([0, 1, 2, 3, 4, null, null, null])
  })
})

describe('auto blank placement', () => {
  const all = (n: number) => Array.from({ length: n }, (_, i) => i)
  it('back cover kept -> before it; back cover dropped -> at the end', () => {
    expect(resolveBlanks('auto', all(24).filter((i) => i !== 16 && i !== 17), 24)).toBe('before_last')
    expect(resolveBlanks('auto', all(21), 24)).toBe('end')
    expect(resolveBlanks(undefined, all(21), 24)).toBe('end')
    expect(resolveBlanks('end', all(22), 24)).toBe('end')
  })
  it('2-up never shows the spread warning', () => {
    const imp = { ...(fixture as { imposition: Imposition }[])[0].imposition, mode: '2up' as const }
    expect(sideShift(all(24).filter((i) => i !== 8), imp, 24)).toBeNull()
  })
})
