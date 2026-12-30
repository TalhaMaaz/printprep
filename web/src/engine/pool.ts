// A small pool of engine threads. Work is queued by priority (the page you are
// looking at before background prefetching), and each request for the same page
// is only rendered once.
import type { Imposition } from '../lib/api'
import type { PageJob, PageOut } from './exporter'
import type { EngineRequest, RenderResult } from './worker'

export const PRIORITY = { now: 0, soon: 1, background: 2 } as const

interface Job { key: string; prio: number; bookId: string; run: (w: Thread) => Promise<void>; cancel: () => void; thread?: number }

const KEEP_BOOKS = 2 // must match worker.ts

class Thread {
  readonly worker: Worker
  busy = false
  books: string[] = [] // open books, most recent last
  private rid = 0
  private waiting = new Map<number, { res: (v: any) => void; rej: (e: Error) => void }>()
  private ready: Promise<void>

  constructor() {
    this.worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
    let markReady!: () => void
    this.ready = new Promise((r) => { markReady = r })
    this.worker.onmessage = (e) => {
      if (e.data?.ready) { markReady(); return }
      const w = this.waiting.get(e.data.rid)
      if (!w) return
      this.waiting.delete(e.data.rid)
      if (e.data.ok) w.res(e.data.data)
      else w.rej(new Error(e.data.error))
    }
    this.worker.onerror = (e) => {
      for (const w of this.waiting.values()) w.rej(new Error(e.message || 'engine thread crashed'))
      this.waiting.clear()
    }
  }

  async call<T>(msg: EngineRequest, transfer: Transferable[] = []): Promise<T> {
    await this.ready
    const rid = ++this.rid
    return new Promise<T>((res, rej) => {
      this.waiting.set(rid, { res, rej })
      this.worker.postMessage({ ...msg, rid }, transfer)
    })
  }

  noteOpen(id: string) {
    this.books = [...this.books.filter((b) => b !== id), id].slice(-KEEP_BOOKS)
  }
}

export class EnginePool {
  private threads: Thread[]
  private queue: Job[] = []
  private inflight = new Map<string, { job: Job; promise: Promise<unknown> }>()

  /** `bookData(id)` returns the PDF bytes (from on-device storage) */
  constructor(private bookData: (id: string) => Promise<ArrayBuffer>, size?: number) {
    const n = size ?? Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 2) - 1))
    this.threads = Array.from({ length: n }, () => new Thread())
  }

  private async ensureOpen(t: Thread, id: string): Promise<[number, number][] | null> {
    if (t.books.includes(id)) { t.noteOpen(id); return null }
    const buf = (await this.bookData(id)).slice(0) // each thread gets its own copy
    const sizes = await t.call<[number, number][]>({ type: 'open', id, data: buf }, [buf])
    t.noteOpen(id)
    return sizes
  }

  /** Open a book (on one thread) and return its page sizes. */
  sizes(id: string): Promise<[number, number][]> {
    return this.enqueue(`sizes:${id}`, PRIORITY.now, id, async (t) => {
      const s = await this.ensureOpen(t, id)
      return s ?? (await t.call<[number, number][]>({ type: 'open', id, data: new ArrayBuffer(0) }))
    })
  }

  /** Render a page: ~1000 px proxy + thumbnail. */
  render(id: string, page: number, prio: number, long = 1000, thumb = 360): Promise<RenderResult> {
    return this.enqueue(`render:${id}:${page}`, prio, id, async (t) => {
      await this.ensureOpen(t, id)
      return t.call<RenderResult>({ type: 'render', id, page, long, thumb })
    })
  }

  /** Apply edits to a page (on the thread that edited it before: its caches are warm). */
  edit(req: Omit<Extract<EngineRequest, { type: 'edit' }>, 'type'>, prio: number, key: string): Promise<Blob> {
    let h = 0
    for (const ch of `${req.id}:${req.page}`) h = (h * 31 + ch.charCodeAt(0)) | 0
    return this.enqueue(`edit:${key}`, prio, req.id, async (t) => {
      await this.ensureOpen(t, req.id)
      return t.call<Blob>({ type: 'edit', ...req })
    }, Math.abs(h) % this.threads.length)
  }

  /** Export: process one page at print resolution (any thread). */
  exportPage(id: string, job: PageJob): Promise<PageOut> {
    return this.enqueue(`export:${id}:${job.page}:${Math.random()}`, PRIORITY.now, id, async (t) => {
      await this.ensureOpen(t, id)
      return t.call<PageOut>({ type: 'exportPage', id, job })
    })
  }

  /** Export: put the processed pages together and impose them (one thread). */
  assemble(id: string, outs: PageOut[], imposition: Imposition): Promise<{ pdf: Uint8Array; pages: number }> {
    return this.enqueue(`assemble:${id}:${Math.random()}`, PRIORITY.now, id, async (t) => {
      await this.ensureOpen(t, id)
      const transfer = outs.flatMap((o) => (o.kind === 'image' ? [o.data.buffer] : []))
      return t.call<{ pdf: Uint8Array; pages: number }>({ type: 'assemble', id, outs, imposition }, transfer)
    })
  }

  /** Drop queued background work for a book (e.g. when another book is opened). */
  cancelBackground(exceptBook?: string) {
    const drop = this.queue.filter((j) => j.prio >= PRIORITY.background && j.bookId !== exceptBook)
    this.queue = this.queue.filter((j) => !drop.includes(j))
    for (const j of drop) j.cancel()
  }

  private enqueue<T>(key: string, prio: number, bookId: string, fn: (t: Thread) => Promise<T>, thread?: number): Promise<T> {
    const existing = this.inflight.get(key)
    if (existing) {
      existing.job.prio = Math.min(existing.job.prio, prio) // asked for sooner: move it up
      return existing.promise as Promise<T>
    }
    let job!: Job
    const promise = new Promise<T>((res, rej) => {
      job = {
        key, prio, bookId, thread,
        run: async (t) => {
          try { res(await fn(t)) } catch (e) { rej(e as Error) } finally { this.inflight.delete(key) }
        },
        cancel: () => { this.inflight.delete(key); rej(new DOMException('cancelled', 'AbortError')) },
      }
    })
    this.inflight.set(key, { job, promise })
    this.queue.push(job)
    this.pump()
    return promise
  }

  private pump() {
    this.threads.forEach((t, ti) => {
      if (t.busy || !this.queue.length) return
      // highest priority first; jobs pinned to another thread wait for it;
      // among equals prefer a job whose book this thread already has open
      this.queue.sort((a, b) => a.prio - b.prio)
      const mine = this.queue.filter((j) => j.thread === undefined || j.thread === ti)
      if (!mine.length) return
      const best = mine[0].prio
      let pick = mine.find((j) => j.prio === best && t.books.includes(j.bookId)) ?? mine[0]
      const i = this.queue.indexOf(pick)
      const [job] = this.queue.splice(i, 1)
      t.busy = true
      job.run(t).finally(() => { t.busy = false; this.pump() })
    })
  }
}
