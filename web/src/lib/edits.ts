// Pure project transforms (no React, no store) — the editing semantics live here.

import type { PageState, Project } from './api'
import { fitCropToPage } from './crop'
import { DEFAULT_RECIPE, deepMerge, diff, setIn, type Crop, type Recipe, type SectionKey } from './recipe'

export type Scope = 'book' | 'page'

export const IDENTITY_CROP: Crop = { x: 0, y: 0, w: 1, h: 1, angle: 0 }

export const isIdentityCrop = (c: Crop | null | undefined) =>
  !c || (c.x === 0 && c.y === 0 && c.w === 1 && c.h === 1 && c.angle === 0)

export function bookRecipe(p: Project): Recipe {
  return deepMerge(DEFAULT_RECIPE, p.book.recipe)
}

export function pageRecipe(p: Project, n: number): Recipe {
  return deepMerge(bookRecipe(p), p.pages[String(n)]?.override ?? null)
}

/** Effective crop: a page crop (even an explicit "no crop") wins over the book crop.
 * Give the page's size so a crop with a fixed shape (aspect button) fits this page. */
export function pageCrop(p: Project, n: number, size?: { width: number; height: number } | [number, number]): Crop | null {
  const st = p.pages[String(n)]
  const c = st?.crop ?? p.book.crop ?? null
  if (isIdentityCrop(c)) return null
  if (!size) return c
  const [w, h] = Array.isArray(size) ? size : [size.width, size.height]
  return fitCropToPage(c!, w / h)
}

export function hasOverride(p: Project, n: number): boolean {
  const st = p.pages[String(n)]
  return !!(st?.override && Object.keys(st.override).length) || st?.crop != null
}

/** Write a page's state, dropping the entry entirely when it holds nothing. */
function withPage(p: Project, n: number, fn: (s: PageState) => PageState): Project {
  const key = String(n)
  const next = fn(p.pages[key] ?? { override: null, crop: null })
  const empty = (!next.override || !Object.keys(next.override).length) && next.crop == null
  const pages = { ...p.pages }
  if (empty) delete pages[key]
  else pages[key] = { override: next.override && Object.keys(next.override).length ? next.override : null, crop: next.crop }
  return { ...p, pages }
}

/** Make page n's effective recipe equal `target` by storing only the difference from the book. */
export function setPageRecipe(p: Project, n: number, target: Recipe): Project {
  const o = diff(bookRecipe(p), target) as Partial<Recipe>
  return withPage(p, n, (s) => ({ ...s, override: o }))
}

export function setRecipeValue(p: Project, scope: Scope, n: number, path: string[], value: unknown): Project {
  if (scope === 'book') {
    return { ...p, book: { ...p.book, recipe: setIn(bookRecipe(p), path, value), preset: null } }
  }
  return setPageRecipe(p, n, setIn(pageRecipe(p, n), path, value))
}

export function resetSection(p: Project, scope: Scope, n: number, s: SectionKey | 'all'): Project {
  if (scope === 'book') {
    const cur = bookRecipe(p)
    const recipe = s === 'all' ? DEFAULT_RECIPE : { ...cur, [s]: DEFAULT_RECIPE[s], ...(s === 'light' ? { auto_enhance: false } : {}) }
    return { ...p, book: { ...p.book, recipe, preset: null } }
  }
  // page scope: "reset" means fall back to the book's values
  if (s === 'all') return withPage(p, n, (st) => ({ ...st, override: null }))
  const book = bookRecipe(p)
  const cur = pageRecipe(p, n)
  const target = { ...cur, [s]: book[s], ...(s === 'light' ? { auto_enhance: book.auto_enhance } : {}) }
  return setPageRecipe(p, n, target)
}

export function applyRecipe(p: Project, scope: Scope, n: number, recipe: Recipe, presetSlug: string | null): Project {
  const full = deepMerge(DEFAULT_RECIPE, recipe)
  if (scope === 'book') return { ...p, book: { ...p.book, recipe: full, preset: presetSlug } }
  return setPageRecipe(p, n, full)
}

export function setCrop(p: Project, scope: Scope, n: number, crop: Crop | null): Project {
  const c = isIdentityCrop(crop) ? null : crop
  if (scope === 'book') return { ...p, book: { ...p.book, crop: c } }
  // on a page, "no crop" must be explicit if the book has one
  return withPage(p, n, (s) => ({ ...s, crop: c ?? (p.book.crop ? IDENTITY_CROP : null) }))
}

// ------------------------------------------------------------------ copy / paste

export interface Clip { recipe: Recipe; crop: Crop | null; from: number }
export type PasteTarget = 'page' | 'checked' | 'all'
export interface PasteParts { recipe: boolean; crop: boolean }

export function copyFrom(p: Project, n: number): Clip {
  return { recipe: pageRecipe(p, n), crop: pageCrop(p, n), from: n }
}

export function paste(p: Project, clip: Clip, target: PasteTarget, current: number, parts: PasteParts): Project {
  if (target === 'all') {
    // becomes the book-wide setting; per-page differences for the pasted parts are cleared
    let out: Project = { ...p, book: { ...p.book } }
    if (parts.recipe) out.book.recipe = clip.recipe
    if (parts.crop) out.book.crop = clip.crop
    if (parts.recipe) out.book.preset = null
    const pages: Project['pages'] = {}
    for (const [k, st] of Object.entries(out.pages)) {
      const next = { override: parts.recipe ? null : st.override, crop: parts.crop ? null : st.crop }
      if ((next.override && Object.keys(next.override).length) || next.crop != null) pages[k] = next
    }
    out = { ...out, pages }
    return out
  }
  const ex = new Set(p.excluded)
  const targets = target === 'page'
    ? [current]
    : Array.from({ length: p.source.pages }, (_, i) => i).filter((i) => !ex.has(i))
  let out = p
  for (const i of targets) {
    if (parts.recipe) out = setPageRecipe(out, i, clip.recipe)
    if (parts.crop) out = setCrop(out, 'page', i, clip.crop)
  }
  return out
}
