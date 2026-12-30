// Defaults shared with the Python engine: new projects and the built-in presets.
import type { Imposition, Preset, Project } from '../lib/api'
import { DEFAULT_RECIPE, deepMerge, type Recipe } from '../lib/recipe'

export const DEFAULT_IMPOSITION: Imposition = {
  mode: 'none', paper: 'A4', custom_w_mm: 210, custom_h_mm: 297, orientation: 'landscape', duplex: 'short',
  outer_mm: 5, gutter_mm: 8, fit: 'scale', crop_marks: false, blanks: 'auto',
  trim: { top: 0, bottom: 0, left: 0, right: 0 },
}

/** Same as printprep.engine.project.new_project */
export function newProject(path: string, sha256: string, pages: number): Project {
  return {
    schema: 1,
    source: { path, sha256, pages },
    book: { recipe: structuredClone(DEFAULT_RECIPE), crop: null, preset: null },
    pages: {},
    excluded: [],
    imposition: structuredClone(DEFAULT_IMPOSITION),
    compression: { preset: 'balanced', dpi: null },
  }
}

/** Fill in anything an older or hand-made project is missing. */
export function normalizeProject(p: Project): Project {
  return {
    ...p,
    book: { ...p.book, recipe: deepMerge(DEFAULT_RECIPE, p.book?.recipe ?? {}) },
    pages: p.pages ?? {},
    excluded: p.excluded ?? [],
    // trimming sheets was removed from the app: old projects never trim invisibly
    imposition: { ...DEFAULT_IMPOSITION, ...p.imposition, trim: { ...DEFAULT_IMPOSITION.trim! } },
    compression: p.compression ?? { preset: 'balanced', dpi: null },
  }
}

// the same JSON files the Python engine ships (printprep/engine/presets/*.json)
const files = import.meta.glob<{ name?: string; recipe?: Partial<Recipe> }>(
  '../../../printprep/engine/presets/*.json', { eager: true, import: 'default' })

export const BUILTIN_PRESETS: Preset[] = Object.entries(files)
  .map(([path, d]) => ({
    slug: path.split('/').pop()!.replace(/\.json$/, ''),
    name: d.name ?? 'Preset',
    builtin: true,
    recipe: deepMerge(DEFAULT_RECIPE, d.recipe ?? {}),
  }))
  .sort((a, b) => a.name.localeCompare(b.name))

/** Same as printprep.engine.presets.slugify */
export function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'preset'
}
