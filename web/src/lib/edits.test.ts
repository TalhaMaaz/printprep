import { describe, expect, it } from 'vitest'
import type { Project } from './api'
import { dragCrop, fitAspect, fitCropToPage } from './crop'
import * as E from './edits'
import { DEFAULT_RECIPE } from './recipe'

function proj(n = 6): Project {
  return {
    schema: 1,
    source: { path: '/x.pdf', sha256: 'abc', pages: n },
    book: { recipe: DEFAULT_RECIPE, crop: null, preset: null },
    pages: {},
    excluded: [],
    imposition: { mode: 'none', paper: 'A4', custom_w_mm: 210, custom_h_mm: 297, orientation: 'landscape', duplex: 'short', outer_mm: 5, gutter_mm: 8, fit: 'scale', crop_marks: false },
    compression: { preset: 'balanced', dpi: null },
  }
}

describe('page scope edits', () => {
  it('stores only the difference from the book', () => {
    let p = E.setRecipeValue(proj(), 'book', 0, ['light', 'contrast'], 20)
    p = E.setRecipeValue(p, 'page', 2, ['light', 'exposure'], 30)
    expect(p.pages['2'].override).toEqual({ light: { exposure: 30 } })
    expect(E.pageRecipe(p, 2).light.contrast).toBe(20) // inherits book edit
    expect(E.pageRecipe(p, 1).light.exposure).toBe(0)
  })

  it('setting a page value back to the book value removes the override entirely', () => {
    let p = E.setRecipeValue(proj(), 'page', 1, ['light', 'exposure'], 30)
    p = E.setRecipeValue(p, 'page', 1, ['light', 'exposure'], 0)
    expect(p.pages['1']).toBeUndefined()
    expect(E.hasOverride(p, 1)).toBe(false)
  })

  it('later book edits still flow into overridden pages', () => {
    let p = E.setRecipeValue(proj(), 'page', 1, ['light', 'exposure'], 30)
    p = E.setRecipeValue(p, 'book', 0, ['print', 'whiten_background'], 60)
    expect(E.pageRecipe(p, 1).print.whiten_background).toBe(60)
    expect(E.pageRecipe(p, 1).light.exposure).toBe(30)
  })

  it('page reset falls back to the book', () => {
    let p = E.setRecipeValue(proj(), 'book', 0, ['light', 'shadows'], 10)
    p = E.setRecipeValue(p, 'page', 3, ['light', 'shadows'], -40)
    p = E.resetSection(p, 'page', 3, 'light')
    expect(E.pageRecipe(p, 3).light.shadows).toBe(10)
    expect(p.pages['3']).toBeUndefined()
  })
})

describe('crop scope', () => {
  const c = { x: 0.1, y: 0.1, w: 0.8, h: 0.8, angle: 0 }
  it('page crop overrides book crop, explicit "no crop" too', () => {
    let p = E.setCrop(proj(), 'book', 0, c)
    expect(E.pageCrop(p, 4)).toEqual(c)
    p = E.setCrop(p, 'page', 4, null)
    expect(E.pageCrop(p, 4)).toBeNull()
    expect(p.pages['4'].crop).toEqual(E.IDENTITY_CROP)
    expect(E.pageCrop(p, 3)).toEqual(c)
  })
})

describe('copy / paste', () => {
  it('pastes to this page, checked pages, all pages', () => {
    let p = E.setRecipeValue(proj(), 'page', 0, ['light', 'black_point'], 40)
    p = E.setCrop(p, 'page', 0, { x: 0, y: 0, w: 0.5, h: 1, angle: 0 })
    const clip = E.copyFrom(p, 0)

    const one = E.paste(p, clip, 'page', 2, { recipe: true, crop: false })
    expect(E.pageRecipe(one, 2).light.black_point).toBe(40)
    expect(E.pageCrop(one, 2)).toBeNull()

    const checked = E.paste({ ...p, excluded: [3, 4] }, clip, 'checked', 0, { recipe: true, crop: true })
    expect(E.pageRecipe(checked, 5).light.black_point).toBe(40)
    expect(E.pageCrop(checked, 5)?.w).toBe(0.5)
    expect(E.pageRecipe(checked, 3).light.black_point).toBe(0) // excluded page untouched

    const all = E.paste(p, clip, 'all', 0, { recipe: true, crop: false })
    expect(all.book.recipe.light.black_point).toBe(40)
    expect(all.pages['0'].override).toBeNull() // recipe overrides cleared...
    expect(all.pages['0'].crop?.w).toBe(0.5) // ...but crop kept (not pasted)
  })
})

describe('crop geometry', () => {
  const full = { x: 0, y: 0, w: 1, h: 1, angle: 0 }
  it('free drag of a corner', () => {
    const c = dragCrop(full, 'se', -0.2, -0.3, null)
    expect(c).toMatchObject({ x: 0, y: 0, w: 0.8, h: 0.7 })
  })
  it('never leaves the page or gets too small', () => {
    expect(dragCrop(full, 'move', 0.5, 0.5, null)).toMatchObject({ x: 0, y: 0 })
    const tiny = dragCrop(full, 'se', -5, -5, null)
    expect(tiny.w).toBeGreaterThanOrEqual(0.05)
    expect(tiny.h).toBeGreaterThanOrEqual(0.05)
  })
  it('picking ratios one after another gives the same box as picking the last one', () => {
    let c = full
    for (const fr of [1, 0.75, 1.333, 0.5, 2]) c = fitAspect(c, fr)
    expect(c).toEqual(fitAspect(full, 2))
    expect(c).toMatchObject({ x: 0, w: 1, h: 0.5 }) // as wide as the page
    expect(fitAspect(full, 0.5)).toMatchObject({ y: 0, h: 1, w: 0.5 }) // as tall as the page
  })
  it('a ratio box keeps the crop centre but stays on the page', () => {
    const corner = { x: 0.7, y: 0.7, w: 0.3, h: 0.3, angle: 2 }
    const c = fitAspect(corner, 1.5)
    expect(c.x + c.w).toBeLessThanOrEqual(1.0001)
    expect(c.y + c.h).toBeLessThanOrEqual(1.0001)
    expect(c.w / c.h).toBeCloseTo(1.5, 3)
    expect(c.angle).toBe(2)
  })
  it('aspect lock holds while dragging and stays in bounds', () => {
    const fr = 1.5
    const start = fitAspect(full, fr)
    expect(start.w / start.h).toBeCloseTo(fr, 3)
    for (const [h, dx, dy] of [['se', -0.2, 0.1], ['nw', 0.1, 0.3], ['e', 0.3, 0], ['n', 0, 0.2]] as const) {
      const c = dragCrop(start, h, dx, dy, fr)
      expect(c.w / c.h).toBeCloseTo(fr, 2)
      expect(c.x).toBeGreaterThanOrEqual(0)
      expect(c.y).toBeGreaterThanOrEqual(0)
      expect(c.x + c.w).toBeLessThanOrEqual(1.0001)
      expect(c.y + c.h).toBeLessThanOrEqual(1.0001)
    }
  })
})

describe('a crop shape kept on pages of other sizes', () => {
  // the same numbers are checked against printprep/engine/crop.py in tests/test_export.py
  const drawn = { x: 0.1, y: 0.2, w: 0.6, h: (0.6 * 588.2) / 612.2, angle: 0, ratio: 1 } // square on a 588.2 x 612.2 page
  const cases: [number, number, [number, number, number, number]][] = [
    [588.2, 612.2, [0.1, 0.2, 0.6, 0.5764782750735054]],
    [566.2, 582.8, [0.10165968687519927, 0.1983965066320475, 0.5966806262496015, 0.5796852618094104]],
    [420, 595, [0.049997666503321936, 0.24117866683321518, 0.7000046669933562, 0.494120941407075]],
    [842, 595, [0.1528050812603041, 0.13842716849671233, 0.49438983747939186, 0.6996239380800807]],
  ]
  for (const [pw, ph, [x, y, w, h]] of cases) {
    it(`square on a ${pw} x ${ph} page`, () => {
      const c = fitCropToPage(drawn, pw / ph)
      expect(c.x).toBeCloseTo(x, 9); expect(c.y).toBeCloseTo(y, 9)
      expect(c.w).toBeCloseTo(w, 9); expect(c.h).toBeCloseTo(h, 9)
      expect((c.w * pw) / (c.h * ph)).toBeCloseTo(1, 6) // square on paper
    })
  }
  it('stays on the page when the shape needs more room than the page has', () => {
    const c = fitCropToPage({ x: 0, y: 0, w: 1, h: 0.9, angle: 0, ratio: 1.5 }, 420 / 595)
    expect(c).toMatchObject({ x: 0, w: 1 })
    expect(c.y).toBeCloseTo(0.2147058823529412, 9)
    expect(c.h).toBeCloseTo(0.47058823529411764, 9)
  })
  it('free crops are left alone, and pageCrop fits the shape when given the page size', () => {
    const free = { x: 0.1, y: 0.1, w: 0.5, h: 0.5, angle: 0 }
    expect(fitCropToPage(free, 0.5)).toBe(free)
    const p = { book: { crop: drawn }, pages: {} } as unknown as Project
    expect(E.pageCrop(p, 3)).toBe(drawn)
    const c = E.pageCrop(p, 3, [420, 595])!
    expect((c.w * 420) / (c.h * 595)).toBeCloseTo(1, 6)
  })
})

