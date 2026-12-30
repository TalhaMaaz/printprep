// The edit pipeline, ported line by line from printprep/engine/pipeline.py and
// printprep/engine/ops/*.py. Where Python calls OpenCV, this calls the same
// OpenCV function (OpenCV.js); where Python uses NumPy maths, this reproduces
// NumPy's behaviour (float32 steps, round-half-to-even, truncating casts).
// pipeline.parity.test.ts checks the results against the Python engine.
//
// Images are OpenCV Mats: CV_8UC3 (RGB) or CV_8UC1 (gray). Every function
// returns either its input unchanged or a NEW Mat; the caller owns both.
import type { CV, Mat } from './cv'
import type { Crop, Recipe } from '../lib/recipe'

const f32 = Math.fround

/** Python's round(): halves go to the even neighbour */
export function roundHalfEven(x: number): number {
  const r = Math.round(x)
  return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r
}

/** numpy.percentile (linear interpolation) on an ascending-sorted array */
function percentile(sorted: ArrayLike<number>, q: number): number {
  const idx = (q / 100) * (sorted.length - 1)
  const lo = Math.floor(idx)
  const hi = Math.ceil(idx)
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo)
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

const odd = (n: number, lo = 3) => { const v = Math.max(lo, roundHalfEven(n)); return v % 2 ? v : v + 1 }

// ================================================================ helpers on Mats
function gray(cv: CV, img: Mat): Mat {
  if (img.channels() === 1) return img.clone()
  const g = new cv.Mat(); cv.cvtColor(img, g, cv.COLOR_RGB2GRAY); return g
}

function ellipse(cv: CV, k: number): Mat {
  return cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(k, k))
}

/** run fn on the L channel of Lab (or on the image itself when gray) */
function lumaOp(cv: CV, img: Mat, fn: (ch: Mat) => Mat): Mat {
  if (img.channels() === 1) return fn(img)
  const lab = new cv.Mat(); cv.cvtColor(img, lab, cv.COLOR_RGB2Lab)
  const parts = new cv.MatVector(); cv.split(lab, parts)
  const L = parts.get(0)
  const L2 = fn(L)
  parts.set(0, L2)
  cv.merge(parts, lab)
  const out = new cv.Mat(); cv.cvtColor(lab, out, cv.COLOR_Lab2RGB)
  if (L2 !== L) L2.delete()
  L.delete(); parts.delete(); lab.delete()
  return out
}

// ================================================================ tone (ops/tone.py)
const X = Float64Array.from({ length: 256 }, (_, i) => i / 255)
const clip01 = (v: number) => Math.min(1, Math.max(0, v))
const smoothstep = (e0: number, e1: number, x: number) => { const t = clip01((x - e0) / (e1 - e0)); return t * t * (3 - 2 * t) }

export function toneCurve(light: Recipe['light'], levels: [number, number] = [0, 1]): Float64Array {
  const out = new Float64Array(256)
  const [lo, hi] = levels
  const b = light.brilliance / 100
  const sh = light.shadows / 100 + 0.6 * b
  const hl = light.highlights / 100 - 0.4 * b
  const k = light.contrast / 100
  const bp = light.black_point / 100
  let prev = -Infinity
  for (let i = 0; i < 256; i++) {
    let x = X[i]
    if (lo !== 0 || hi !== 1) x = clip01((x - lo) / Math.max(hi - lo, 1e-3))
    if (light.exposure) x = clip01(x ** 2.2 * 2 ** (light.exposure / 50)) ** (1 / 2.2)
    const bump = x * (1 - x)
    const wSh = 1 - smoothstep(0, 0.65, x)
    const wHi = smoothstep(0.35, 1, x)
    x = x + 1.2 * sh * wSh * bump + 1.2 * hl * wHi * bump
    if (light.brightness) x = clip01(x) ** (2 ** (-light.brightness / 100))
    if (k > 0) { const s = x * x * (3 - 2 * x); x = x + k * (clip01(s) - x) } else if (k < 0) x = x + -k * 0.5 * (0.5 - x)
    if (bp > 0) { const b0 = 0.5 * bp; x = (x - b0) / (1 - b0) } else if (bp < 0) { const b0 = -0.15 * bp; x = b0 + x * (1 - b0) }
    x = clip01(x)
    prev = Math.max(prev, x) // numpy.maximum.accumulate
    out[i] = prev
  }
  return out
}

function wbGains(color: Recipe['color'], auto: [number, number, number] | null): [number, number, number] {
  const g = auto ? [...auto] : [1, 1, 1]
  const w = color.warmth / 100
  const t = color.tint / 100
  return [g[0] * (1 + 0.12 * w), g[1] * (1 - 0.1 * t), g[2] * (1 - 0.12 * w)]
}

/** 256 x RGB LUT (white balance, then tone curve); null when it changes nothing */
export function buildLut(recipe: Recipe, levels: [number, number], gains: [number, number, number] | null): Uint8Array | null {
  const curve = toneCurve(recipe.light, levels)
  const g = wbGains(recipe.color, gains)
  const lut = new Uint8Array(256 * 3)
  let identity = true
  for (let c = 0; c < 3; c++) {
    for (let i = 0; i < 256; i++) {
      const pos = clip01(X[i] * g[c]) * 255 // numpy.interp on the uniform grid X
      const j = Math.min(254, Math.floor(pos))
      const v = curve[j] + (curve[j + 1] - curve[j]) * (pos - j)
      const o = roundHalfEven(v * 255)
      lut[i * 3 + c] = o
      if (o !== i) identity = false
    }
  }
  return identity ? null : lut
}

function applyLut(cv: CV, img: Mat, lut: Uint8Array): Mat {
  const out = new cv.Mat()
  if (img.channels() === 1) {
    const g = cv.matFromArray(1, 256, cv.CV_8UC1, Array.from({ length: 256 }, (_, i) => lut[i * 3 + 1]))
    cv.LUT(img, g, out); g.delete()
  } else {
    const l = cv.matFromArray(1, 256, cv.CV_8UC3, Array.from(lut))
    cv.LUT(img, l, out); l.delete()
  }
  return out
}

function statsView(cv: CV, img: Mat): Mat {
  const h = img.rows, w = img.cols
  const s = 400 / Math.max(h, w)
  if (s >= 1) return img.clone()
  const out = new cv.Mat()
  cv.resize(img, out, new cv.Size(Math.max(1, Math.trunc(w * s)), Math.max(1, Math.trunc(h * s))), 0, 0, cv.INTER_AREA)
  return out
}

export function autoParams(cv: CV, img: Mat): { levels: [number, number]; gains: [number, number, number] | null } {
  const v = statsView(cv, img)
  const g = gray(cv, v)
  const gd: Uint8Array = g.data
  const sorted = Uint8Array.from(gd).sort()
  let lo = percentile(sorted, 0.5) / 255
  let hi = percentile(sorted, 99) / 255
  lo = Math.min(lo, 0.25)
  hi = Math.max(hi, lo + 0.3)
  let gains: [number, number, number] | null = [1, 1, 1]
  if (v.channels() === 3) {
    const p85 = percentile(sorted, 85)
    const vd: Uint8Array = v.data
    const sum = [0, 0, 0]; let n = 0
    for (let i = 0; i < gd.length; i++) {
      if (gd[i] >= p85) { sum[0] += vd[i * 3]; sum[1] += vd[i * 3 + 1]; sum[2] += vd[i * 3 + 2]; n++ }
    }
    const paper = sum.map((s) => s / n)
    if (Math.min(...paper) > 40) {
      const m = (paper[0] + paper[1] + paper[2]) / 3
      gains = paper.map((p) => Math.min(1.25, Math.max(0.8, m / p))) as [number, number, number]
    }
  }
  g.delete(); v.delete()
  return { levels: [lo, hi], gains }
}

// ================================================================ color (ops/color.py)
function saturationVibrance(cv: CV, img: Mat, color: Recipe['color']): Mat {
  if (img.channels() === 1 || (!color.saturation && !color.vibrance)) return img
  const lab = new cv.Mat(); cv.cvtColor(img, lab, cv.COLOR_RGB2Lab)
  const d: Uint8Array = lab.data
  const base = f32(1 + color.saturation / 100)
  const vib = f32(color.vibrance / 100)
  for (let i = 0; i < d.length; i += 3) {
    const a = f32(d[i + 1] - 128), b = f32(d[i + 2] - 128)
    let factor = base
    if (color.vibrance) {
      const chroma = f32(Math.sqrt(a * a + b * b)) // cv2.magnitude (float32)
      const muted = f32(1 - Math.min(f32(chroma * f32(1 / 60)), 1))
      factor = f32(base + f32(vib * muted))
    }
    const a2 = f32(f32(a * factor) + 128), b2 = f32(f32(b * factor) + 128)
    d[i + 1] = Math.trunc(Math.min(255, Math.max(0, a2))) // .astype(uint8) truncates
    d[i + 2] = Math.trunc(Math.min(255, Math.max(0, b2)))
  }
  const out = new cv.Mat(); cv.cvtColor(lab, out, cv.COLOR_Lab2RGB); lab.delete()
  return out
}

function toGray(cv: CV, img: Mat): Mat {
  return img.channels() === 1 ? img : gray(cv, img)
}

// ================================================================ detail (ops/detail.py)
function unsharp(cv: CV, img: Mat, sigma: number, amount: number): Mat {
  if (amount <= 0) return img
  return lumaOp(cv, img, (ch) => {
    const blur = new cv.Mat(); cv.GaussianBlur(ch, blur, new cv.Size(0, 0), Math.max(sigma, 0.3))
    const out = new cv.Mat(); cv.addWeighted(ch, 1 + amount, blur, -amount, 0, out); blur.delete()
    return out
  })
}
const sharpen = (cv: CV, img: Mat, amount: number, ppi: number) => unsharp(cv, img, 1.0 * ppi / 300, amount / 100 * 1.5)
const definition = (cv: CV, img: Mat, amount: number, ppi: number) => unsharp(cv, img, 20.0 * ppi / 300, amount / 100 * 0.6)

function claheLocal(cv: CV, img: Mat, strength: number): Mat {
  if (strength <= 0) return img
  const clahe = new cv.CLAHE(1 + 2 * strength, new cv.Size(8, 8))
  const out = lumaOp(cv, img, (ch) => {
    const eq = new cv.Mat(); clahe.apply(ch, eq)
    const o = new cv.Mat(); cv.addWeighted(ch, 1 - 0.5 * strength, eq, 0.5 * strength, 0, o); eq.delete()
    return o
  })
  clahe.delete()
  return out
}

function denoise(cv: CV, img: Mat, amount: number, ppi: number): Mat {
  if (amount <= 0) return img
  const s = amount / 100
  const sigmaSpace = Math.max(1, 3 * ppi / 300)
  const d = Math.max(3, roundHalfEven(sigmaSpace * 2)) | 1
  const out = new cv.Mat(); cv.bilateralFilter(img, out, d, 10 + 50 * s, sigmaSpace)
  return out
}

function vignette(cv: CV, img: Mat, amount: number): Mat {
  if (!amount) return img
  const h = img.rows, w = img.cols
  const ys = new Float32Array(h), xs = new Float32Array(w)
  const lin = (i: number, n: number) => (n === 1 ? -1 : i === n - 1 ? 1 : -1 + i * (2 / (n - 1)))
  for (let i = 0; i < h; i++) { const v = f32(lin(i, h)); ys[i] = f32(v * v) }
  for (let i = 0; i < w; i++) { const v = f32(lin(i, w)); xs[i] = f32(v * v) }
  const r2 = new cv.Mat(h, w, cv.CV_32FC1)
  const rd: Float32Array = r2.data32F
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) rd[y * w + x] = Math.min(1, Math.max(0, f32(f32(xs[x] + ys[y]) / 2)))
  const keep = new cv.Mat(); cv.convertScaleAbs(r2, keep, -255 * 0.6 * Math.abs(amount) / 100, 255); r2.delete()
  let k = keep
  if (img.channels() === 3) {
    const v = new cv.MatVector(); v.push_back(keep); v.push_back(keep); v.push_back(keep)
    k = new cv.Mat(); cv.merge(v, k); v.delete(); keep.delete()
  }
  const out = new cv.Mat()
  if (amount > 0) cv.multiply(img, k, out, 1 / 255)
  else {
    const inv = new cv.Mat(); cv.bitwise_not(img, inv)
    const m = new cv.Mat(); cv.multiply(inv, k, m, 1 / 255)
    cv.bitwise_not(m, out); inv.delete(); m.delete()
  }
  k.delete()
  return out
}

// ================================================================ print (ops/printops.py)
function estimateBackground(cv: CV, img: Mat, ppi: number): Mat {
  const h = img.rows, w = img.cols
  const s = Math.min(1, 50 / ppi)
  const small = new cv.Mat()
  cv.resize(img, small, new cv.Size(Math.max(1, Math.trunc(w * s)), Math.max(1, Math.trunc(h * s))), 0, 0, cv.INTER_AREA)
  const k = odd(50 * 0.12)
  const ker = ellipse(cv, k)
  const bg = new cv.Mat(); cv.dilate(small, bg, ker); small.delete(); ker.delete()
  const med = new cv.Mat(); cv.medianBlur(bg, med, odd(k * 1.5)); bg.delete()
  const blur = new cv.Mat(); cv.GaussianBlur(med, blur, new cv.Size(0, 0), k); med.delete()
  const out = new cv.Mat(); cv.resize(blur, out, new cv.Size(w, h), 0, 0, cv.INTER_LINEAR); blur.delete()
  return out
}

function whitenBackground(cv: CV, img: Mat, amount: number, ppi: number): Mat {
  if (amount <= 0) return img
  const s = amount / 100
  const bg = estimateBackground(cv, img, ppi)
  const bd: Uint8Array = bg.data
  for (let i = 0; i < bd.length; i++) if (bd[i] < 1) bd[i] = 1 // np.maximum(bg, 1)
  const norm = new cv.Mat(); cv.divide(img, bg, norm, 255); bg.delete()
  const mix = new cv.Mat(); cv.addWeighted(img, 1 - s, norm, s, 0, mix); norm.delete()
  const out = new cv.Mat(); cv.convertScaleAbs(mix, out, 255 / (255 - 25 * s), 0); mix.delete()
  return out
}

function inkWeightLut(s: number): number[] {
  return Array.from({ length: 256 }, (_, i) => {
    let ink = clip01((0.97 - i / 255) / 0.17)
    ink = ink * ink * (3 - 2 * ink)
    return roundHalfEven((1 - 0.9 * s * ink) * 255)
  })
}

function erode(cv: CV, f: Mat, r: number): Mat {
  const ker = ellipse(cv, 2 * r + 1)
  const out = new cv.Mat(); cv.erode(f, out, ker); ker.delete()
  return out
}

function lineDarken(cv: CV, img: Mat, amount: number, ppi: number): Mat {
  if (amount <= 0) return img
  const s = amount / 100
  const g = gray(cv, img)
  const lut = cv.matFromArray(1, 256, cv.CV_8UC1, inkWeightLut(s))
  let w = new cv.Mat(); cv.LUT(g, lut, w); g.delete(); lut.delete()
  if (img.channels() === 3) {
    const v = new cv.MatVector(); v.push_back(w); v.push_back(w); v.push_back(w)
    const w3 = new cv.Mat(); cv.merge(v, w3); v.delete(); w.delete(); w = w3
  }
  let f = new cv.Mat(); cv.multiply(img, w, f, 1 / 255); w.delete()
  const r = 3 * s * ppi / 300
  if (r > 0.05) {
    const sm = new cv.Mat(); cv.GaussianBlur(f, sm, new cv.Size(0, 0), Math.max(0.5, 1.0 * ppi / 300))
    const r0 = Math.floor(r)
    const t = r - r0
    const e0 = r0 === 0 ? f : erode(cv, sm, r0)
    const e1 = erode(cv, sm, r0 + 1)
    const thick = new cv.Mat(); cv.addWeighted(e0, 1 - t, e1, t, 0, thick)
    if (e0 !== f) e0.delete()
    e1.delete(); sm.delete()
    const a = Math.min(1, s * 1.2)
    const out = new cv.Mat(); cv.addWeighted(f, 1 - a, thick, a, 0, out)
    thick.delete(); f.delete(); f = out
  }
  return f
}

function despeckle(cv: CV, img: Mat, amount: number, ppi: number): Mat {
  if (amount <= 0) return img
  const s = amount / 100
  const g = gray(cv, img)
  const bg = estimateBackground(cv, g, ppi)
  const thr = f32(25 * Math.min(1, Math.max(0.35, ppi / 300)))
  const gd: Uint8Array = g.data, bd: Uint8Array = bg.data
  const n = gd.length, W = img.cols
  const mask = new cv.Mat(img.rows, W, cv.CV_8UC1)
  const md: Uint8Array = mask.data
  for (let i = 0; i < n; i++) md[i] = gd[i] < f32(bd[i] - thr) ? 1 : 0
  g.delete(); bg.delete()
  const labels = new cv.Mat(), stats = new cv.Mat(), cents = new cv.Mat()
  const count: number = cv.connectedComponentsWithStats(mask, labels, stats, cents, 8, cv.CV_32S)
  cents.delete()
  const free = () => { labels.delete(); stats.delete(); mask.delete() }
  if (count <= 1) { free(); return img }
  const diam = 1.0 * s / 25.4 * ppi
  const maxArea = Math.PI * (diam / 2 + 0.75) ** 2
  const st: Int32Array = stats.data32S
  const small = new Uint8Array(count)
  let any = false
  for (let i = 1; i < count; i++) if (st[i * 5 + cv.CC_STAT_AREA] <= maxArea) { small[i] = 1; any = true }
  if (!any) { free(); return img }
  const lab: Int32Array = labels.data32S
  // small marks close to a real stroke (the dot on an i) are kept as ink
  const big = new cv.Mat(img.rows, W, cv.CV_8UC1)
  const bgd: Uint8Array = big.data
  for (let i = 0; i < n; i++) bgd[i] = md[i] && !small[lab[i]] ? 1 : 0
  const reachK = ellipse(cv, odd(2 * 0.8 / 25.4 * ppi + 1))
  const near = new cv.Mat(); cv.dilate(big, near, reachK); reachK.delete(); big.delete()
  const nd: Uint8Array = near.data
  for (let i = 0; i < n; i++) if (nd[i] && small[lab[i]]) small[lab[i]] = 0
  near.delete()
  small[0] = 0
  const speck = new cv.Mat(img.rows, W, cv.CV_8UC1)
  const sd: Uint8Array = speck.data
  any = false
  for (let i = 0; i < n; i++) { sd[i] = small[lab[i]]; if (sd[i]) any = true }
  if (!any) { speck.delete(); free(); return img }
  // grow past the speck's soft fringe, but never into remaining ink
  const gk = ellipse(cv, odd(5 * ppi / 300))
  const grown = new cv.Mat(); cv.dilate(speck, grown, gk); gk.delete()
  const keep = new cv.Mat(img.rows, W, cv.CV_8UC1)
  const kd: Uint8Array = keep.data
  for (let i = 0; i < n; i++) kd[i] = md[i] && !sd[i] ? 1 : 0
  const ones = cv.Mat.ones(3, 3, cv.CV_8UC1)
  const keepD = new cv.Mat(); cv.dilate(keep, keepD, ones); ones.delete(); keep.delete()
  const grd: Uint8Array = grown.data, kdd: Uint8Array = keepD.data
  const clean = new cv.Mat(); cv.medianBlur(img, clean, odd(11 * ppi / 300))
  const out = img.clone()
  const od: Uint8Array = out.data, cd: Uint8Array = clean.data
  const ch = img.channels()
  for (let i = 0; i < n; i++) {
    if (grd[i] && !kdd[i]) for (let c = 0; c < ch; c++) od[i * ch + c] = cd[i * ch + c]
  }
  clean.delete(); grown.delete(); keepD.delete(); speck.delete(); free()
  return out
}

function threshold(cv: CV, img: Mat, block: number, offset: number, ppi: number): Mat {
  const g = gray(cv, img)
  const out = new cv.Mat()
  cv.adaptiveThreshold(g, out, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY, odd(block * ppi / 300), offset)
  g.delete()
  return out
}

// ================================================================ geometry (ops/geometry.py)
function inkMask(cv: CV, img: Mat, longSide = 1000): Mat {
  let g = gray(cv, img)
  const h = g.rows, w = g.cols
  const s = longSide / Math.max(h, w)
  if (s < 1) {
    const r = new cv.Mat(); cv.resize(g, r, new cv.Size(Math.trunc(w * s), Math.trunc(h * s)), 0, 0, cv.INTER_AREA); g.delete(); g = r
  }
  const b = new cv.Mat(); cv.GaussianBlur(g, b, new cv.Size(3, 3), 0); g.delete()
  const m = new cv.Mat(); cv.adaptiveThreshold(b, m, 255, cv.ADAPTIVE_THRESH_MEAN_C, cv.THRESH_BINARY_INV, 25, 12); b.delete()
  const bh = Math.trunc(m.rows * 0.04), bw = Math.trunc(m.cols * 0.04)
  const d: Uint8Array = m.data
  for (let y = 0; y < m.rows; y++) for (let x = 0; x < m.cols; x++) {
    if (y < bh || y >= m.rows - bh || x < bw || x >= m.cols - bw) d[y * m.cols + x] = 0
  }
  return m
}

function profileScore(cv: CV, mask: Mat, angle: number): number {
  const h = mask.rows, w = mask.cols
  const M = cv.getRotationMatrix2D(new cv.Point(w / 2, h / 2), angle, 1)
  const r = new cv.Mat(); cv.warpAffine(mask, r, M, new cv.Size(w, h), cv.INTER_NEAREST); M.delete()
  const d: Uint8Array = r.data
  const prof = new Float64Array(h)
  for (let y = 0; y < h; y++) { let s = 0; for (let x = 0; x < w; x++) s += d[y * w + x]; prof[y] = s }
  r.delete()
  let mean = 0; for (const v of prof) mean += v; mean /= h
  let v2 = 0; for (const v of prof) v2 += (v - mean) ** 2
  return v2 / h
}

export function estimateSkew(cv: CV, img: Mat, maxAngle = 5): number {
  const mask = inkMask(cv, img)
  const d: Uint8Array = mask.data
  let sum = 0; for (let i = 0; i < d.length; i++) sum += d[i]
  if (sum / d.length < 0.5) { mask.delete(); return 0 }
  const best = (angles: number[]) => {
    let bestA = angles[0], bestS = -Infinity
    for (const a of angles) { const s = profileScore(cv, mask, a); if (s > bestS) { bestS = s; bestA = a } }
    return bestA
  }
  const arange = (start: number, stop: number, step: number) =>
    Array.from({ length: Math.ceil((stop - start) / step) }, (_, i) => start + i * step)
  let b = best(arange(-maxAngle, maxAngle + 1e-6, 0.5))
  b = best(arange(b - 0.5, b + 0.5 + 1e-6, 0.05))
  mask.delete()
  return roundHalfEven(b * 100) / 100
}

function fillValue(img: Mat): number[] {
  const ch = img.channels(), w = img.cols, h = img.rows
  const d: Uint8Array = img.data
  const px: number[][] = []
  const g: number[] = []
  for (let y = 0; y < h; y += 8) for (let x = 0; x < w; x += 8) {
    const i = (y * w + x) * ch
    const p = ch === 1 ? [d[i]] : [d[i], d[i + 1], d[i + 2]]
    px.push(p); g.push(p.reduce((a, b) => a + b, 0) / p.length)
  }
  const p80 = percentile([...g].sort((a, b) => a - b), 80)
  const bright = px.filter((_, i) => g[i] >= p80)
  return Array.from({ length: ch }, (_, c) => Math.trunc(median(bright.map((p) => p[c]))))
}

function rotate(cv: CV, img: Mat, angle: number, fill: number[]): Mat {
  if (Math.abs(angle) < 1e-3) return img
  const h = img.rows, w = img.cols
  const M = cv.getRotationMatrix2D(new cv.Point(w / 2, h / 2), angle, 1)
  const border = img.channels() === 1
    ? new cv.Scalar(fill.length === 1 ? fill[0] : Math.trunc(fill.reduce((a, b) => a + b, 0) / fill.length))
    : new cv.Scalar(fill[0], fill[1], fill[2], 0)
  const out = new cv.Mat(); cv.warpAffine(img, out, M, new cv.Size(w, h), cv.INTER_CUBIC, cv.BORDER_CONSTANT, border)
  M.delete()
  return out
}

function cropFraction(cv: CV, img: Mat, c: Crop): Mat {
  const h = img.rows, w = img.cols
  const x0 = roundHalfEven(c.x * w), y0 = roundHalfEven(c.y * h)
  const x1 = Math.min(w, roundHalfEven((c.x + c.w) * w)), y1 = Math.min(h, roundHalfEven((c.y + c.h) * h))
  if (x1 - x0 < 2 || y1 - y0 < 2) return img
  // copy the rows directly (img[y0:y1, x0:x1])
  const ch = img.channels(), cw = x1 - x0
  const out = new cv.Mat(y1 - y0, cw, img.type())
  const src: Uint8Array = img.data, dst: Uint8Array = out.data
  for (let y = y0; y < y1; y++) dst.set(src.subarray((y * w + x0) * ch, (y * w + x1) * ch), (y - y0) * cw * ch)
  return out
}

const cropIsIdentity = (c: Crop | null | undefined) => !c || (c.x === 0 && c.y === 0 && c.w === 1 && c.h === 1 && (c.angle ?? 0) === 0)

// ================================================================ the pipeline
export interface StageACache { get(k: string): Mat | undefined; put(k: string, v: Mat): void }

/** cache key of everything stage A depends on */
export function stageAKey(recipe: Recipe, crop: Crop | null): string {
  return JSON.stringify([recipe.print.deskew, crop ?? null, recipe.print.despeckle, recipe.detail.noise_reduction])
}

/** Stage A (slow, cacheable): straighten -> crop -> despeckle -> denoise. Returns a new Mat. */
export function stageA(cv: CV, img: Mat, recipe: Recipe, ppi: number, crop: Crop | null, skew?: () => number): Mat {
  let out = img
  const swap = (next: Mat) => { if (next !== out && out !== img) out.delete(); out = next }
  const d = recipe.print.deskew
  const auto = d === 'auto' ? (skew ? skew() : estimateSkew(cv, img)) : typeof d === 'object' && d ? d.angle : 0
  const angle = auto + (crop?.angle ?? 0)
  if (Math.abs(angle) > 1e-3) swap(rotate(cv, out, angle, fillValue(out)))
  if (crop && !cropIsIdentity(crop)) swap(cropFraction(cv, out, crop))
  swap(despeckle(cv, out, recipe.print.despeckle, ppi))
  swap(denoise(cv, out, recipe.detail.noise_reduction, ppi))
  return out === img ? img.clone() : out
}

/** Stage B (cheap): every tone, colour and detail tool. Returns a new Mat. */
export function stageB(cv: CV, img: Mat, recipe: Recipe, ppi: number): Mat {
  let out = img
  const swap = (next: Mat) => { if (next !== out && out !== img) out.delete(); out = next }
  let levels: [number, number] = [0, 1]
  let gains: [number, number, number] | null = null
  if (recipe.auto_enhance) ({ levels, gains } = autoParams(cv, out))
  swap(whitenBackground(cv, out, recipe.print.whiten_background, ppi))
  const lut = buildLut(recipe, levels, gains)
  if (lut) swap(applyLut(cv, out, lut))
  swap(saturationVibrance(cv, out, recipe.color))
  swap(claheLocal(cv, out, recipe.light.brilliance / 100))
  swap(definition(cv, out, recipe.detail.definition, ppi))
  swap(sharpen(cv, out, recipe.detail.sharpness, ppi))
  swap(lineDarken(cv, out, recipe.print.line_darken, ppi))
  if (recipe.color.grayscale || recipe.print.threshold.enabled) swap(toGray(cv, out))
  if (recipe.print.threshold.enabled) {
    const t = recipe.print.threshold
    swap(threshold(cv, out, t.block, t.offset, ppi))
  } else swap(vignette(cv, out, recipe.detail.vignette))
  return out === img ? img.clone() : out
}

/** The whole pipeline: a new Mat (RGB, or gray when grayscale/threshold is on). */
export function apply(cv: CV, img: Mat, recipe: Recipe, ppi: number, crop: Crop | null = null): Mat {
  const a = stageA(cv, img, recipe, ppi, crop)
  const b = stageB(cv, a, recipe, ppi)
  a.delete()
  return b
}
