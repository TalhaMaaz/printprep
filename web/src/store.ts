import { create } from 'zustand'
import { api, type BookMeta, type Preset, type Project } from './lib/api'
import * as E from './lib/edits'
import type { Crop, SectionKey } from './lib/recipe'

export { hasOverride, pageCrop, pageRecipe } from './lib/edits'
export type { Scope } from './lib/edits'

export type Theme = 'system' | 'light' | 'dark'
export type SaveState = 'idle' | 'saving' | 'saved' | 'error'
export type ViewMode = 'edit' | 'crop' | 'sheets'
export type AspectKey = 'free' | 'original' | 'square' | 'a4' | 'letter' | '3:4' | '4:3'

/** width / height of the crop in page units (null = unconstrained, 'page' = page's own) */
export const ASPECTS: { key: AspectKey; label: string; ratio: number | 'page' | null }[] = [
  { key: 'free', label: 'Free', ratio: null },
  { key: 'original', label: 'Original', ratio: 'page' },
  { key: 'a4', label: 'A4', ratio: 210 / 297 },
  { key: 'letter', label: 'Letter', ratio: 8.5 / 11 },
  { key: 'square', label: 'Square', ratio: 1 },
  { key: '3:4', label: '3:4', ratio: 3 / 4 },
  { key: '4:3', label: '4:3', ratio: 4 / 3 },
]

/** The crop box to edit for a page (fitted to its size) and the aspect button it was made with. */
function draftFor(project: Project, n: number, size: { width: number; height: number }) {
  const c = E.pageCrop(project, n, size)
  const a = c?.ratio ? ASPECTS.find((x) => typeof x.ratio === 'number' && Math.abs(x.ratio - c.ratio!) < 1e-6) : undefined
  return { cropDraft: c ?? E.IDENTITY_CROP, cropAspect: a?.key ?? ('free' as AspectKey) }
}

const HISTORY_LIMIT = 200
const COALESCE_MS = 900

interface State {
  book: BookMeta | null
  project: Project | null
  current: number
  presets: Preset[]
  compare: boolean
  theme: Theme
  saveState: SaveState
  exportOpen: boolean
  scope: E.Scope
  view: ViewMode
  clipboard: E.Clip | null
  toast: { id: number; text: string } | null
  /** crop being edited in crop mode (committed on Done) */
  cropDraft: Crop
  cropAspect: AspectKey
  /** a value being dragged right now (phone dial): shown on the page, committed on release */
  live: { path: string[]; value: unknown } | null

  // history
  past: Project[]
  future: Project[]
  lastKey: string | null
  lastAt: number

  openBook: (b: BookMeta) => void
  closeBook: () => void
  setCurrent: (i: number) => void
  step: (delta: number) => void
  setCompare: (v: boolean) => void
  setTheme: (t: Theme) => void
  setExportOpen: (v: boolean) => void
  setScope: (s: E.Scope) => void
  setView: (v: ViewMode) => void
  setCropDraft: (c: Crop) => void
  setCropAspect: (a: AspectKey) => void
  applyCropDraft: () => void
  notify: (text: string) => void
  loadPresets: () => Promise<void>

  /** Apply a project change with undo history. Same `key` within ~1s => one undo step (slider drags). */
  commit: (fn: (p: Project) => Project, key?: string) => void
  undo: () => void
  redo: () => void

  setRecipeValue: (path: string[], value: unknown) => void
  /** while dragging: preview only (no undo step, no save, no other redraws) */
  setLive: (path: string[], value: unknown) => void
  /** end of a drag: commit the live value as one undo step */
  endLive: (value?: unknown) => void
  resetSection: (s: SectionKey | 'all') => void
  applyPreset: (slug: string) => void
  setCrop: (crop: Crop | null, scope?: E.Scope) => void
  copyEdit: () => void
  pasteEdit: (target: E.PasteTarget, parts?: E.PasteParts) => void

  toggleSelected: (i: number) => void
  selectAll: () => void
  selectNone: () => void
  /** Settings-like changes (imposition, compression) — still undoable. */
  updateProject: (fn: (p: Project) => Project) => void
}

// ------------------------------------------------------------------ theme

function applyTheme(t: Theme) {
  const el = document.documentElement
  if (t === 'system') delete el.dataset.theme
  else el.dataset.theme = t
  try { localStorage.setItem('pp-theme', t) } catch { /* private mode */ }
}

function initialTheme(): Theme {
  try {
    const t = localStorage.getItem('pp-theme')
    if (t === 'light' || t === 'dark' || t === 'system') return t
  } catch { /* ignore */ }
  return 'system'
}

let toastId = 0

// ------------------------------------------------------------------ store

export const useStore = create<State>((set, get) => ({
  book: null,
  project: null,
  current: 0,
  presets: [],
  compare: false,
  theme: initialTheme(),
  saveState: 'idle',
  exportOpen: false,
  scope: 'book',
  view: 'edit',
  clipboard: null,
  toast: null,
  cropDraft: E.IDENTITY_CROP,
  cropAspect: 'free',
  live: null,
  past: [],
  future: [],
  lastKey: null,
  lastAt: 0,

  openBook: (b) => {
    set({ book: b, project: b.project, current: 0, saveState: 'idle', compare: false, view: 'edit', scope: 'book', past: [], future: [], lastKey: null, live: null })
    try { history.replaceState(null, '', `#/book/${b.id}`) } catch { /* ignore */ }
  },
  closeBook: () => {
    set({ book: null, project: null, exportOpen: false, past: [], future: [] })
    try { history.replaceState(null, '', '#/') } catch { /* ignore */ }
  },
  setCurrent: (i) => {
    const { book, project, view } = get()
    const n = book?.pages.length ?? 0
    if (!n) return
    const cur = Math.max(0, Math.min(n - 1, i))
    set({ current: cur, lastKey: null })
    // in crop mode, switching page loads that page's crop into the draft
    if (view === 'crop' && project && book) set(draftFor(project, cur, book.pages[cur]))
  },
  step: (d) => get().setCurrent(get().current + d),
  setCompare: (v) => set({ compare: v }),
  setTheme: (t) => { applyTheme(t); set({ theme: t }) },
  setExportOpen: (v) => set({ exportOpen: v }),
  setScope: (s) => set({ scope: s, lastKey: null }),
  setView: (v) => {
    const { project, current, book } = get()
    if (v === 'crop' && project && book) set({ ...draftFor(project, current, book.pages[current]), compare: false })
    set({ view: v })
  },
  setCropDraft: (c) => set({ cropDraft: c }),
  setCropAspect: (a) => set({ cropAspect: a }),
  applyCropDraft: () => {
    const { cropDraft, scope, current } = get()
    get().commit((p) => E.setCrop(p, scope, current, cropDraft))
    set({ view: 'edit' })
    get().notify(E.isIdentityCrop(cropDraft) ? 'Crop removed' : scope === 'page' ? `Cropped page ${current + 1}` : 'Cropped all pages')
  },
  notify: (text) => {
    const id = ++toastId
    set({ toast: { id, text } })
    setTimeout(() => { if (get().toast?.id === id) set({ toast: null }) }, 2200)
  },
  loadPresets: async () => set({ presets: await api.presets() }),

  commit: (fn, key) => {
    const { project, past, lastKey, lastAt } = get()
    if (!project) return
    const next = fn(project)
    if (next === project) return
    const now = Date.now()
    const coalesce = key !== undefined && key === lastKey && now - lastAt < COALESCE_MS
    set({
      project: next,
      past: coalesce ? past : [...past, project].slice(-HISTORY_LIMIT),
      future: [],
      lastKey: key ?? null,
      lastAt: now,
    })
  },
  undo: () => {
    const { past, project, future } = get()
    if (!past.length || !project) return
    set({ project: past[past.length - 1], past: past.slice(0, -1), future: [project, ...future], lastKey: null })
  },
  redo: () => {
    const { past, project, future } = get()
    if (!future.length || !project) return
    set({ project: future[0], future: future.slice(1), past: [...past, project], lastKey: null })
  },

  setRecipeValue: (path, value) => {
    const { scope, current } = get()
    get().commit((p) => E.setRecipeValue(p, scope, current, path, value), `rv:${scope}:${scope === 'page' ? current : ''}:${path.join('.')}`)
  },
  setLive: (path, value) => set({ live: { path, value } }),
  endLive: (value) => {
    const l = get().live
    if (!l) return
    const v = value === undefined ? l.value : value
    get().setRecipeValue(l.path, v)
    set({ live: null })
  },
  resetSection: (s) => {
    const { scope, current } = get()
    get().commit((p) => E.resetSection(p, scope, current, s))
  },
  applyPreset: (slug) => {
    const preset = get().presets.find((x) => x.slug === slug)
    if (!preset) return
    const { scope, current } = get()
    get().commit((p) => E.applyRecipe(p, scope, current, preset.recipe, slug))
  },
  setCrop: (crop, scope) => {
    const { current } = get()
    get().commit((p) => E.setCrop(p, scope ?? get().scope, current, crop))
  },
  copyEdit: () => {
    const { project, current } = get()
    if (!project) return
    set({ clipboard: E.copyFrom(project, current) })
    get().notify(`Copied edits from page ${current + 1}`)
  },
  pasteEdit: (target, parts = { recipe: true, crop: false }) => {
    const { clipboard, current, project } = get()
    if (!clipboard || !project) return
    get().commit((p) => E.paste(p, clipboard, target, current, parts))
    const n = target === 'page' ? 'this page' : target === 'all' ? 'all pages' : `${project.source.pages - project.excluded.length} checked pages`
    get().notify(`Pasted ${parts.recipe && parts.crop ? 'edits + crop' : parts.crop ? 'crop' : 'edits'} to ${n}`)
  },

  toggleSelected: (i) =>
    get().commit((p) => {
      const ex = new Set(p.excluded)
      if (ex.has(i)) ex.delete(i)
      else ex.add(i)
      return { ...p, excluded: [...ex].sort((a, b) => a - b) }
    }),
  selectAll: () => get().commit((p) => (p.excluded.length ? { ...p, excluded: [] } : p)),
  selectNone: () =>
    get().commit((p) => ({ ...p, excluded: Array.from({ length: p.source.pages }, (_, i) => i) })),

  updateProject: (fn) => get().commit(fn, 'settings'),
}))

// ------------------------------------------------------------------ autosave

let saveTimer: ReturnType<typeof setTimeout> | undefined
let saveAbort: AbortController | undefined

useStore.subscribe((s, prev) => {
  if (!s.book || !s.project || s.project === prev.project || s.book !== prev.book) return
  clearTimeout(saveTimer)
  saveTimer = setTimeout(async () => {
    const { book, project } = useStore.getState()
    if (!book || !project) return
    saveAbort?.abort()
    saveAbort = new AbortController()
    useStore.setState({ saveState: 'saving' })
    try {
      await api.saveProject(book.id, project, saveAbort.signal)
      if (useStore.getState().project === project) useStore.setState({ saveState: 'saved' })
    } catch (e) {
      if ((e as Error).name !== 'AbortError') useStore.setState({ saveState: 'error' })
    }
  }, 400)
})

/** Flush any pending save immediately (e.g. before export). */
export async function flushSave(): Promise<void> {
  clearTimeout(saveTimer)
  const { book, project } = useStore.getState()
  if (book && project) await api.saveProject(book.id, project)
}
