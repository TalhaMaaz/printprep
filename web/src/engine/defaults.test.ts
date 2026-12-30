// The in-browser engine must start books with exactly the Python engine's defaults.
// defaults.fixture.json is generated from printprep.engine (see the comment in the PR/notes).
import { describe, expect, it } from 'vitest'
import { BUILTIN_PRESETS, newProject, normalizeProject, slugify } from './defaults'
import fixture from './defaults.fixture.json'

describe('in-browser defaults match the Python engine', () => {
  it('new project', () => {
    const p = newProject('/x.pdf', 'abc', 3)
    expect(JSON.parse(JSON.stringify(p))).toEqual(fixture.project)
  })
  it('built-in presets', () => {
    const bySlug = (a: { slug: string }, b: { slug: string }) => a.slug.localeCompare(b.slug)
    expect([...BUILTIN_PRESETS].sort(bySlug)).toEqual([...fixture.builtin_presets].sort(bySlug))
  })
  it('preset names become the same slugs', () => {
    for (const [name, slug] of Object.entries(fixture.slugs)) expect(slugify(name)).toBe(slug)
  })
  it('an old project missing fields is filled in', () => {
    const old = { ...newProject('/x.pdf', 'abc', 3) } as Record<string, unknown>
    delete old.compression
    ;(old.imposition as Record<string, unknown>).trim = undefined
    const fixed = normalizeProject(old as never)
    expect(fixed.compression).toEqual({ preset: 'balanced', dpi: null })
    expect(fixed.imposition.trim).toEqual({ top: 0, bottom: 0, left: 0, right: 0 })
  })
})
