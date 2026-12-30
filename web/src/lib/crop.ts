// Crop-box geometry. Crops are fractions of the page; aspect ratios are given
// in page units (w/h on paper), converted with the page's own aspect.

import type { Crop } from './recipe'

export type Handle = 'move' | 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'

export const MIN = 0.05
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
const r4 = (v: number) => Math.round(v * 10000) / 10000

function tidy(c: Crop): Crop {
  return { x: r4(c.x), y: r4(c.y), w: r4(c.w), h: r4(c.h), angle: c.angle }
}

/** Convert a paper aspect (w/h) into a fraction aspect for a page of aspect W/H. */
export function fractionAspect(paperRatio: number, pageAspect: number): number {
  return paperRatio / pageAspect
}

/**
 * The crop as it applies to a page of aspect `pageAspect` (width / height).
 * A crop drawn with an aspect button keeps that shape on every page: on a page of a
 * different size the box is reshaped around the same centre, keeping its area, and
 * kept on the page. On the page it was drawn on it is returned unchanged.
 * printprep/engine/crop.py::fit_to_page is the same function.
 */
export function fitCropToPage(c: Crop, pageAspect: number): Crop {
  if (!c.ratio || !(pageAspect > 0)) return c
  const fr = c.ratio / pageAspect
  if (Math.abs(c.w / c.h / fr - 1) < 1e-3) return c
  let W = Math.sqrt(c.w * c.h * fr)
  let H = W / fr
  const s = Math.min(1, 1 / W, 1 / H)
  W *= s
  H *= s
  const cx = c.x + c.w / 2
  const cy = c.y + c.h / 2
  return { ...c, x: clamp(cx - W / 2, 0, 1 - W), y: clamp(cy - H / 2, 0, 1 - H), w: W, h: H }
}

/** Largest box of aspect `fr` (fraction units) that fits on the page, centred where the
 * crop `c` is (moved back inside the page if needed). Sized from the page, not from `c`:
 * picking ratios one after another must not keep shrinking the box. */
export function fitAspect(c: Crop, fr: number): Crop {
  const W = Math.min(1, fr)
  const H = W / fr
  const cx = c.x + c.w / 2
  const cy = c.y + c.h / 2
  return tidy({ ...c, x: clamp(cx - W / 2, 0, 1 - W), y: clamp(cy - H / 2, 0, 1 - H), w: W, h: H })
}

/** Apply a drag of (dx, dy) (fractions) to `start` via `handle`. `fr` locks aspect. */
export function dragCrop(start: Crop, handle: Handle, dx: number, dy: number, fr: number | null): Crop {
  const { x, y, w, h } = start
  if (handle === 'move') {
    return tidy({ ...start, x: clamp(x + dx, 0, 1 - w), y: clamp(y + dy, 0, 1 - h) })
  }
  const hx = handle.includes('e') ? 1 : handle.includes('w') ? -1 : 0
  const hy = handle.includes('s') ? 1 : handle.includes('n') ? -1 : 0

  if (!fr) {
    let x0 = x, y0 = y, x1 = x + w, y1 = y + h
    if (hx === -1) x0 = clamp(x0 + dx, 0, x1 - MIN)
    if (hx === 1) x1 = clamp(x1 + dx, x0 + MIN, 1)
    if (hy === -1) y0 = clamp(y0 + dy, 0, y1 - MIN)
    if (hy === 1) y1 = clamp(y1 + dy, y0 + MIN, 1)
    return tidy({ ...start, x: x0, y: y0, w: x1 - x0, h: y1 - y0 })
  }

  // aspect-locked: grow/shrink from the opposite side (or centre for edges)
  const cx = x + w / 2, cy = y + h / 2
  const ax = hx === 1 ? x : hx === -1 ? x + w : cx
  const ay = hy === 1 ? y : hy === -1 ? y + h : cy
  const wantW = hx === 1 ? x + w + dx - ax : hx === -1 ? ax - (x + dx) : null
  const wantH = hy === 1 ? y + h + dy - ay : hy === -1 ? ay - (y + dy) : null
  let W = wantW !== null && wantH !== null ? Math.max(wantW, wantH * fr) : wantW !== null ? wantW : (wantH as number) * fr
  const availH = hx === 1 ? 1 - ax : hx === -1 ? ax : 2 * Math.min(ax, 1 - ax)
  const availV = hy === 1 ? 1 - ay : hy === -1 ? ay : 2 * Math.min(ay, 1 - ay)
  const minW = Math.max(MIN, MIN * fr)
  W = clamp(W, minW, Math.max(minW, Math.min(availH, availV * fr)))
  const H = W / fr
  const nx = hx === 1 ? ax : hx === -1 ? ax - W : ax - W / 2
  const ny = hy === 1 ? ay : hy === -1 ? ay - H : ay - H / 2
  return tidy({ ...start, x: clamp(nx, 0, 1 - W), y: clamp(ny, 0, 1 - H), w: W, h: H })
}
