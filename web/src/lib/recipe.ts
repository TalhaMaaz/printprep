// Recipe model mirrored from printprep/engine/recipe.py

export type Deskew = 'off' | 'auto' | { angle: number }

export interface Recipe {
  schema: 1
  auto_enhance: boolean
  light: { exposure: number; brilliance: number; highlights: number; shadows: number; contrast: number; brightness: number; black_point: number }
  color: { saturation: number; vibrance: number; warmth: number; tint: number; grayscale: boolean }
  detail: { sharpness: number; definition: number; noise_reduction: number; vignette: number }
  print: {
    whiten_background: number
    line_darken: number
    despeckle: number
    deskew: Deskew
    threshold: { enabled: boolean; block: number; offset: number }
  }
}

export interface Crop {
  x: number; y: number; w: number; h: number; angle: number
  /** shape chosen with an aspect button (paper width / height). Pages of other sizes get
   * the same shape, fitted with fitCropToPage; absent or null = a free crop */
  ratio?: number | null
}

export const DEFAULT_RECIPE: Recipe = {
  schema: 1,
  auto_enhance: false,
  light: { exposure: 0, brilliance: 0, highlights: 0, shadows: 0, contrast: 0, brightness: 0, black_point: 0 },
  color: { saturation: 0, vibrance: 0, warmth: 0, tint: 0, grayscale: false },
  detail: { sharpness: 0, definition: 0, noise_reduction: 0, vignette: 0 },
  print: {
    whiten_background: 0,
    line_darken: 0,
    despeckle: 0,
    deskew: 'off',
    threshold: { enabled: false, block: 31, offset: 10 },
  },
}

export type SectionKey = 'light' | 'color' | 'detail' | 'print'

export interface SliderDef {
  key: string
  label: string
  min: number
  max: number
  hint?: string
}

export const SECTIONS: { key: SectionKey; label: string; sliders: SliderDef[] }[] = [
  {
    key: 'light',
    label: 'Light',
    sliders: [
      { key: 'exposure', label: 'Exposure', min: -100, max: 100 },
      { key: 'brilliance', label: 'Brilliance', min: -100, max: 100, hint: 'Lifts shadows, recovers highlights, adds local contrast' },
      { key: 'highlights', label: 'Highlights', min: -100, max: 100 },
      { key: 'shadows', label: 'Shadows', min: -100, max: 100 },
      { key: 'contrast', label: 'Contrast', min: -100, max: 100 },
      { key: 'brightness', label: 'Brightness', min: -100, max: 100 },
      { key: 'black_point', label: 'Black Point', min: -100, max: 100, hint: 'Push faint grays to solid black' },
    ],
  },
  {
    key: 'color',
    label: 'Color',
    sliders: [
      { key: 'saturation', label: 'Saturation', min: -100, max: 100 },
      { key: 'vibrance', label: 'Vibrance', min: -100, max: 100 },
      { key: 'warmth', label: 'Warmth', min: -100, max: 100 },
      { key: 'tint', label: 'Tint', min: -100, max: 100 },
    ],
  },
  {
    key: 'detail',
    label: 'Detail',
    sliders: [
      { key: 'sharpness', label: 'Sharpness', min: 0, max: 100 },
      { key: 'definition', label: 'Definition', min: 0, max: 100 },
      { key: 'noise_reduction', label: 'Noise Reduction', min: 0, max: 100 },
      { key: 'vignette', label: 'Vignette', min: -100, max: 100 },
    ],
  },
  {
    key: 'print',
    label: 'Print',
    sliders: [
      { key: 'whiten_background', label: 'Whiten Background', min: 0, max: 100, hint: 'Flatten gray or yellow paper to white' },
      { key: 'line_darken', label: 'Line Darken', min: 0, max: 100, hint: 'Darken and thicken faint lines' },
      { key: 'despeckle', label: 'Despeckle', min: 0, max: 100, hint: 'Remove dust and specks' },
    ],
  },
]

// ------------------------------------------------------------------ helpers

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

export function deepMerge<T>(base: T, override: unknown): T {
  if (!isObj(override)) return base
  const out: Obj = { ...(base as Obj) }
  for (const [k, v] of Object.entries(override)) {
    out[k] = isObj(v) && isObj(out[k]) ? deepMerge(out[k], v) : v
  }
  return out as T
}

/** Sparse dict of fields in `b` that differ from `a`. */
export function diff(a: unknown, b: unknown): Obj {
  const out: Obj = {}
  if (!isObj(a) || !isObj(b)) return out
  for (const [k, bv] of Object.entries(b)) {
    const av = a[k]
    if (isObj(av) && isObj(bv)) {
      const d = diff(av, bv)
      if (Object.keys(d).length) out[k] = d
    } else if (JSON.stringify(av) !== JSON.stringify(bv)) {
      out[k] = bv
    }
  }
  return out
}

export function setIn<T>(obj: T, path: string[], value: unknown): T {
  if (path.length === 0) return value as T
  const [head, ...rest] = path
  const cur = (obj as Obj)[head]
  return { ...(obj as Obj), [head]: setIn(cur, rest, value) } as T
}

export function getIn(obj: unknown, path: string[]): unknown {
  return path.reduce<unknown>((o, k) => (isObj(o) ? o[k] : undefined), obj)
}

export function isDefault(r: Recipe): boolean {
  return Object.keys(diff(DEFAULT_RECIPE, r)).length === 0
}

export function sectionIsDefault(r: Recipe, s: SectionKey): boolean {
  return Object.keys(diff(DEFAULT_RECIPE[s], r[s])).length === 0
}

/** base64url(JSON) for stateless, cacheable render URLs. */
export function encodeParam(d: unknown): string {
  const json = JSON.stringify(d)
  const bytes = new TextEncoder().encode(json)
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** Render parameter: only non-default fields, so URLs stay short and stable. */
export function renderParam(recipe: Recipe, crop: Crop | null): string {
  const d: Obj = {}
  const r = diff(DEFAULT_RECIPE, recipe)
  if (Object.keys(r).length) d.r = r
  if (crop) d.c = crop
  return encodeParam(d)
}
