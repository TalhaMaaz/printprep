// The in-browser backend: answers the same calls as the Python server, using
// on-device storage (db.ts) and engine threads (pool.ts). No network.
import { ApiError, type Api, type BookMeta, type JobFeed, type JobState, type LibraryItem, type Preset, type Project, type Session } from '../lib/api'
import { DEFAULT_RECIPE, deepMerge, isDefault, type Crop, type Recipe } from '../lib/recipe'
import { bookPages, db, keepData, sha256, type StoredBook, type StoredPage } from './db'
import { BUILTIN_PRESETS, newProject, normalizeProject, slugify } from './defaults'
import { needsPixels, planExport, type PageOut } from './exporter'
import { EnginePool, PRIORITY } from './pool'

/** bumps when the image pipeline changes, so cached pictures are not reused */
export const ENGINE_REV = 'L1'
const PROXY_LONG = 1000
const THUMB_LONG = 360

// ---------------------------------------------------------------- book bytes
let current: { id: string; buf: ArrayBuffer } | null = null
async function bookData(id: string): Promise<ArrayBuffer> {
  if (current?.id === id) return current.buf
  const b = await db.get<StoredBook>('books', id)
  if (!b) throw new ApiError(404, 'book not found')
  current = { id, buf: await b.data.arrayBuffer() }
  return current.buf
}

let pool: EnginePool | null = null
// each engine thread holds its own PDF engine + OpenCV; phones get two threads
// (iPhone Safari closes tabs that use too much memory), computers up to three
const isPhone = typeof navigator !== 'undefined' && /iPhone|iPad|iPod|Android/i.test(navigator.userAgent)
const engine = () => (pool ??= new EnginePool(bookData, isPhone ? 2 : undefined))

// ---------------------------------------------------------------- pages (render once, keep on the device)
const memPages = new Map<string, StoredPage>() // small in-memory layer over IndexedDB
const MEM_PAGES = 60

async function page(id: string, n: number, prio: number): Promise<StoredPage> {
  const key = `${id}:${n}`
  const hit = memPages.get(key)
  if (hit) { memPages.delete(key); memPages.set(key, hit); return hit }
  let p = await db.get<StoredPage>('pages', key)
  if (!p) {
    const r = await engine().render(id, n, prio, PROXY_LONG, THUMB_LONG)
    p = { key, proxy: r.proxy, thumb: r.thumb }
    db.put('pages', p).catch(() => undefined) // storage full: still show it
  }
  memPages.set(key, p)
  while (memPages.size > MEM_PAGES) memPages.delete(memPages.keys().next().value!)
  return p
}

/** Render every page not yet on the device, in the background. */
async function prefetch(id: string, count: number) {
  engine().cancelBackground(id)
  const have = new Set((await db.keys('pages', bookPages(id))).map(String))
  for (let n = 0; n < count; n++) {
    if (!have.has(`${id}:${n}`)) page(id, n, PRIORITY.background).catch(() => undefined)
  }
}

// ---------------------------------------------------------------- books
const pageSizes = new Map<string, [number, number][]>() // book id -> page sizes (pt)

async function meta(b: StoredBook): Promise<BookMeta> {
  pageSizes.set(b.id, b.pages)
  const saved = await db.get<Project>('projects', b.id)
  const project = saved ? normalizeProject(saved) : newProject(`local:${b.id}`, b.sha256, b.pages.length)
  return {
    id: b.id, name: b.name, path: `local:${b.id}`, size: b.size, engine: ENGINE_REV, project,
    pages: b.pages.map(([w, h], index) => ({ index, width: Math.round(w * 100) / 100, height: Math.round(h * 100) / 100 })),
  }
}

async function openById(id: string): Promise<BookMeta> {
  const b = await db.get<StoredBook>('books', id)
  if (!b) throw new ApiError(404, 'This book is no longer on this device. Add it again.')
  if (!b.pages.length) {
    // the upload was interrupted before the pages were counted (tab closed): finish it now
    try { b.pages = await engine().sizes(id) } catch (e) { throw new ApiError(400, `could not open PDF: ${(e as Error).message}`) }
  }
  b.opened = Date.now()
  await db.put('books', b)
  prefetch(id, b.pages.length)
  return meta(b)
}

const idFromPath = (path: string) => path.replace(/^local:/, '')

// ---------------------------------------------------------------- image URLs
// local:/book/<id>/<thumb|preview|original>/<page>?r=<recipe>&e=<rev>[&q=low]
function imageUrl(b: BookMeta, kind: string, n: number, r = '', low = false) {
  return `local:/book/${b.id}/${kind}/${n}?r=${r}&e=${b.engine}${low ? '&q=low' : ''}`
}

/** base64url(JSON) -> {r: recipe changes, c: crop} (see renderParam in lib/recipe.ts) */
function decodeParam(r: string): { r?: Partial<Recipe>; c?: Crop } {
  if (!r) return {}
  const b64 = r.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((r.length + 3) % 4)
  const bin = atob(b64)
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0))))
}

// recently made edited pictures (undo, flipping back and forth: instant)
const edited = new Map<string, Promise<Blob>>()
const EDITED = 80

async function loadImage(url: string, signal?: AbortSignal): Promise<Blob> {
  const m = url.match(/^local:\/book\/([0-9a-f]+)\/(thumb|preview|original)\/(\d+)\?r=([^&]*)/)
  if (!m) throw new ApiError(400, `not an image address: ${url}`)
  const [, id, kind, n, r] = m
  const low = url.includes('&q=low')
  const abort = () => new DOMException('aborted', 'AbortError')
  if (signal?.aborted) throw abort()
  const race = <T>(work: Promise<T>) => signal
    ? Promise.race([work, new Promise<never>((_, rej) => signal.addEventListener('abort', () => rej(abort()), { once: true }))])
    : work
  // work keeps going (and is cached) even if this caller gives up
  const prio = kind === 'thumb' ? PRIORITY.soon : PRIORITY.now
  const p = await race(page(id, Number(n), prio))
  const d = kind === 'original' ? {} : decodeParam(r)
  const recipe = deepMerge(DEFAULT_RECIPE, d.r ?? {})
  const crop = d.c ?? null
  if (isDefault(recipe) && !crop) return kind === 'thumb' ? p.thumb : p.proxy // unedited: the stored picture
  const key = url
  let job = edited.get(key)
  if (job) { edited.delete(key); edited.set(key, job) } else {
    const w = pageSizes.get(id)?.[Number(n)]?.[0] ?? 612
    job = engine().edit({ id, page: Number(n), proxy: p.proxy, pageWidthPt: w, recipe, crop, out: kind === 'thumb' ? 'thumb' : 'preview', low }, prio, key)
    job.catch(() => edited.delete(key))
    edited.set(key, job)
    while (edited.size > EDITED) edited.delete(edited.keys().next().value!)
  }
  return race(job)
}

// ---------------------------------------------------------------- presets
async function presets(): Promise<Preset[]> {
  const user = await db.all<Preset>('presets')
  const slugs = new Set(user.map((p) => p.slug))
  return [...BUILTIN_PRESETS.filter((p) => !slugs.has(p.slug)), ...user]
}

// ---------------------------------------------------------------- export jobs (all on the device)
interface LocalJob { state: JobState; cancelled: boolean; listeners: Set<(s: JobState) => void>; url: string }
const jobs = new Map<string, LocalJob>()

function update(j: LocalJob, patch: Partial<JobState>, started: number) {
  j.state = { ...j.state, ...patch, elapsed: Math.round((Date.now() - started) / 100) / 10 }
  for (const f of j.listeners) f(j.state)
}

async function startExport(id: string, project: Project): Promise<JobState> {
  await db.put('projects', project, id)
  const book = await db.get<StoredBook>('books', id)
  if (!book) throw new ApiError(404, 'book not found')
  const { jobs: pages, imposition } = planExport(project, book.pages)
  if (!pages.length) throw new ApiError(400, 'no pages selected')
  const jid = Math.random().toString(36).slice(2, 14)
  const started = Date.now()
  const j: LocalJob = {
    state: { id: jid, book_id: id, status: 'running', stage: 'pages', done: 0, total: pages.length, result: null, error: null, file: `${book.name}.print.pdf`, elapsed: 0 },
    cancelled: false, listeners: new Set(), url: '',
  }
  jobs.set(jid, j)
  ;(async () => {
    try {
      const outs: PageOut[] = new Array(pages.length)
      let done = 0
      // edited pages are rendered at print resolution on every engine thread at once
      await Promise.all(pages.map(async (job, k) => {
        if (j.cancelled) return
        outs[k] = needsPixels(job.recipe, job.crop) ? await engine().exportPage(id, job) : { page: job.page, kind: 'copy', crop: job.crop }
        done++
        if (!j.cancelled) update(j, { done }, started)
      }))
      if (j.cancelled) return
      update(j, { stage: 'assemble' }, started)
      const { pdf, pages: count } = await engine().assemble(id, outs, imposition)
      if (j.cancelled) return
      j.url = URL.createObjectURL(new Blob([pdf as BlobPart], { type: 'application/pdf' }))
      const seconds = Math.round((Date.now() - started) / 100) / 10
      update(j, {
        status: 'done', stage: 'done',
        result: {
          path: j.state.file, pages_selected: pages.length, pages_out: count,
          sheets: imposition.mode === 'booklet' ? count / 2 : count, size_original: book.size,
          size_uncompressed: pdf.length, size_final: pdf.length, seconds, notes: [],
        },
      }, started)
    } catch (e) {
      if (!j.cancelled) update(j, { status: 'error', error: (e as Error).message || String(e) }, started)
    }
  })()
  return j.state
}

const jobOr404 = (jid: string) => {
  const j = jobs.get(jid)
  if (!j) throw new ApiError(404, 'job not found')
  return j
}

const notYet = () => Promise.reject(new ApiError(501, 'Exporting several books at once isn’t available in this version yet.'))

export const localApi: Api = {
  isLocal: true,
  loadImage,
  session: async (): Promise<Session> => ({ pin_required: false, authed: true, lan_url: null, qr_svg: null, hosted: false, local: true }),
  auth: async () => ({ ok: true }),

  library: async () => {
    const books = await db.all<StoredBook>('books')
    const recent: LibraryItem[] = books
      .sort((a, b) => b.opened - a.opened)
      .map((b) => ({ id: b.id, path: `local:${b.id}`, name: b.name, pages: b.pages.length, size: b.size, opened: b.opened / 1000 }))
    return { recent, files: [], library_dir: 'this device' }
  },

  openPath: (path: string) => openById(idFromPath(path)),
  book: (id: string) => openById(id),
  removeBook: async (id: string) => {
    await db.del('books', id)
    await db.del('projects', id)
    await db.dropPages(id)
    for (const k of [...memPages.keys()]) if (k.startsWith(`${id}:`)) memPages.delete(k)
    if (current?.id === id) current = null
    return { ok: true }
  },

  upload: async (file: File) => {
    if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') throw new ApiError(400, 'only PDF files are supported')
    const buf = await file.arrayBuffer()
    const sha = await sha256(buf)
    const id = sha.slice(0, 16)
    const existing = await db.get<StoredBook>('books', id)
    if (existing) return openById(id)
    const book: StoredBook = {
      id, sha256: sha, name: file.name.replace(/\.pdf$/i, '') || 'Book', size: buf.byteLength,
      pages: [], added: Date.now(), opened: Date.now(), data: new Blob([buf], { type: 'application/pdf' }),
    }
    await db.put('books', book)
    current = { id, buf }
    try {
      book.pages = await engine().sizes(id)
      if (!book.pages.length) throw new Error('the PDF has no pages')
    } catch (e) {
      await db.del('books', id)
      current = null
      throw new ApiError(400, `could not open PDF: ${(e as Error).message}`)
    }
    await db.put('books', book)
    keepData()
    return openById(id)
  },

  saveProject: async (id: string, p: Project) => {
    await db.put('projects', p, id)
    return p
  },

  presets,
  createPreset: async (name: string, recipe: Recipe) => {
    const p: Preset = { slug: slugify(name), name: name.trim(), builtin: false, recipe: deepMerge(DEFAULT_RECIPE, recipe) }
    await db.put('presets', p)
    return p
  },
  renamePreset: async (slug: string, name: string) => {
    const p = await db.get<Preset>('presets', slug)
    if (!p) throw new ApiError(400, 'built-in presets can’t be renamed')
    p.name = name.trim()
    await db.put('presets', p)
    return p
  },
  deletePreset: async (slug: string) => {
    if (!(await db.get<Preset>('presets', slug))) throw new ApiError(400, 'built-in presets can’t be deleted')
    await db.del('presets', slug)
    return { ok: true }
  },

  // "folder" = every book on this device
  siblings: async (id: string) =>
    (await db.all<StoredBook>('books')).filter((b) => b.id !== id).map((b) => ({ path: `local:${b.id}`, name: b.name })),
  applyToFolder: async (id: string, recipe: Recipe, crop: Crop | null, parts: { recipe: boolean; crop: boolean }) => {
    const updated: string[] = []
    for (const b of await db.all<StoredBook>('books')) {
      if (b.id === id) continue
      const p = (await meta(b)).project
      if (parts.recipe) { p.book.recipe = deepMerge(DEFAULT_RECIPE, recipe); p.book.preset = null }
      if (parts.crop) p.book.crop = crop
      await db.put('projects', p, b.id)
      updated.push(b.name)
    }
    return { updated, failed: [] }
  },

  startExport,
  exportFolder: (): Promise<JobState> => notYet(),
  job: async (jid: string) => jobOr404(jid).state,
  cancelJob: async (jid: string) => {
    const j = jobOr404(jid)
    if (j.state.status === 'running') {
      j.cancelled = true
      j.state = { ...j.state, status: 'cancelled' }
      for (const f of j.listeners) f(j.state)
    }
    return j.state
  },
  jobEvents: (jid: string): JobFeed => {
    const j = jobs.get(jid)
    const feed: JobFeed = { onmessage: null, close: () => { if (j) j.listeners.delete(send) } }
    const send = (s: JobState) => feed.onmessage?.(new MessageEvent('message', { data: JSON.stringify(s) }))
    if (j) { j.listeners.add(send); setTimeout(() => send(j.state), 0) }
    return feed
  },
  jobFileUrl: (jid: string) => jobs.get(jid)?.url ?? '',

  thumbUrl: (b: BookMeta, n: number, r: string) => imageUrl(b, 'thumb', n, r),
  previewUrl: (b: BookMeta, n: number, r: string, low = false) => imageUrl(b, 'preview', n, r, low),
  originalUrl: (b: BookMeta, n: number) => imageUrl(b, 'original', n),
}

/** the backend this build uses (see the @backend alias in vite.config.ts) */
export const api = localApi
