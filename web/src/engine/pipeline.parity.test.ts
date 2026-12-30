// @vitest-environment node
// The in-browser edit pipeline must match the Python engine. Fixtures are made by
// scripts/make_pipeline_fixtures.py (inputs + Python outputs for every tool).
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { beforeAll, describe, expect, it } from 'vitest'
import type { Crop, Recipe } from '../lib/recipe'
import type { CV, Mat } from './cv'
import { apply } from './pipeline'
import meta from './fixtures/pipeline.json'

const dir = join(process.cwd(), 'src', 'engine', 'fixtures') // tests run from web/
let cv: CV
beforeAll(async () => {
  // plain Node require: OpenCV.js is a large prebuilt bundle, no need to transform it
  const mod = createRequire(join(process.cwd(), 'package.json'))('@techstark/opencv-js')
  cv = typeof mod?.then === 'function' ? await mod : mod.Mat ? mod : await new Promise((r) => { mod.onRuntimeInitialized = () => r(mod) })
}, 60_000)

function load(file: string, shape: number[]): Mat {
  const data = gunzipSync(readFileSync(join(dir, file)))
  const [h, w, c = 1] = shape
  const m = new cv.Mat(h, w, c === 3 ? cv.CV_8UC3 : cv.CV_8UC1)
  m.data.set(data)
  return m
}

export function compare(a: Uint8Array, b: Uint8Array) {
  let sum = 0, max = 0, off = 0
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i])
    sum += d; if (d > max) max = d; if (d > 8) off++
  }
  return { mean: sum / a.length, max, offPct: (off / a.length) * 100 }
}

describe('edit pipeline matches the Python engine', () => {
  for (const c of meta.cases) {
    it(c.name, () => {
      const inp = meta.inputs[c.input as keyof typeof meta.inputs]
      const src = load(inp.file, inp.shape)
      const want = load(c.file, c.shape)
      const got = apply(cv, src, c.recipe as unknown as Recipe, inp.ppi, (c.crop as Crop | null) ?? null)
      try {
        expect([got.rows, got.cols, got.channels()]).toEqual([want.rows, want.cols, want.channels()])
        const r = compare(got.data, want.data)
        // essentially identical: tiny rounding differences only
        expect(r.mean, JSON.stringify(r)).toBeLessThan(0.5)
        expect(r.offPct, JSON.stringify(r)).toBeLessThan(0.5)
      } finally { src.delete(); want.delete(); got.delete() }
    })
  }
})
