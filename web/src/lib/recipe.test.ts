import { describe, expect, it } from 'vitest'
import { DEFAULT_RECIPE, deepMerge, diff, encodeParam, isDefault, renderParam, setIn } from './recipe'

// mirror of the server's decode: base64url -> UTF-8 bytes -> JSON
const decode = (s: string) => {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4))
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))))
}

describe('recipe helpers', () => {
  it('default recipe is default', () => {
    expect(isDefault(DEFAULT_RECIPE)).toBe(true)
  })

  it('setIn is immutable', () => {
    const r = setIn(DEFAULT_RECIPE, ['light', 'exposure'], 20)
    expect(r.light.exposure).toBe(20)
    expect(DEFAULT_RECIPE.light.exposure).toBe(0)
    expect(r.color).toBe(DEFAULT_RECIPE.color) // untouched branches shared
  })

  it('diff + deepMerge round-trip', () => {
    const edited = setIn(setIn(DEFAULT_RECIPE, ['print', 'deskew'], 'auto'), ['light', 'contrast'], -10)
    const d = diff(DEFAULT_RECIPE, edited)
    expect(d).toEqual({ print: { deskew: 'auto' }, light: { contrast: -10 } })
    expect(deepMerge(DEFAULT_RECIPE, d)).toEqual(edited)
  })

  it('render param only carries non-default fields and is URL safe', () => {
    expect(decode(renderParam(DEFAULT_RECIPE, null))).toEqual({})
    const p = renderParam(setIn(DEFAULT_RECIPE, ['detail', 'sharpness'], 40), { x: 0, y: 0, w: 0.5, h: 1, angle: 0 })
    expect(p).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(decode(p)).toEqual({ r: { detail: { sharpness: 40 } }, c: { x: 0, y: 0, w: 0.5, h: 1, angle: 0 } })
  })

  it('encodes unicode safely', () => {
    expect(decode(encodeParam({ n: 'ünï' }))).toEqual({ n: 'ünï' })
  })
})
