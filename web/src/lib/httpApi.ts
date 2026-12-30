// Talks to the PrintPrep Python server over HTTP (the original backend).
import type { Crop, Recipe } from './recipe'
import { ApiError, type BookMeta, type JobState, type LibraryItem, type Preset, type JobFeed, type Project, type Session } from './api'

async function req<T>(method: string, url: string, body?: unknown, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body !== undefined && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : undefined,
    body: body instanceof FormData ? body : body !== undefined ? JSON.stringify(body) : undefined,
    ...init,
  })
  if (!res.ok) {
    if (res.status === 401) window.dispatchEvent(new Event('pp-auth-required'))
    let msg = res.statusText
    try {
      const j = await res.json()
      msg = typeof j.detail === 'string' ? j.detail : JSON.stringify(j.detail)
    } catch { /* not json */ }
    throw new ApiError(res.status, msg)
  }
  return res.json() as Promise<T>
}



export const httpApi = {
  isLocal: false as boolean,
  /** image bytes for a preview/thumb URL */
  loadImage: async (url: string, signal?: AbortSignal): Promise<Blob> => {
    const res = await fetch(url, { signal })
    if (!res.ok) throw new ApiError(res.status, `${res.status} ${res.statusText}`)
    return res.blob()
  },
  session: () => req<Session>('GET', '/api/session'),
  auth: (pin: string) => req<{ ok: boolean }>('POST', '/api/auth', { pin }),
  exportFolder: (id: string, project: Project) => req<JobState>('POST', `/api/books/${id}/export-folder`, { project }),
  library: () => req<{ recent: LibraryItem[]; files: LibraryItem[]; library_dir: string }>('GET', '/api/library'),
  openPath: (path: string) => req<BookMeta>('POST', '/api/books/open', { path }),
  upload: (file: File) => {
    const fd = new FormData()
    fd.append('file', file)
    return req<BookMeta>('POST', '/api/books/upload', fd)
  },
  book: (id: string) => req<BookMeta>('GET', `/api/books/${id}`),
  /** in-browser build only: delete a book (and its edits) from the device */
  removeBook: (_id: string): Promise<{ ok: boolean }> => Promise.reject(new ApiError(501, 'not available on the server')),
  saveProject: (id: string, p: Project, signal?: AbortSignal) =>
    req<Project>('PUT', `/api/books/${id}/project`, p, { signal }),
  presets: () => req<Preset[]>('GET', '/api/presets'),
  createPreset: (name: string, recipe: Recipe) => req<Preset>('POST', '/api/presets', { name, recipe }),
  renamePreset: (slug: string, name: string) => req<Preset>('PATCH', `/api/presets/${slug}`, { name }),
  deletePreset: (slug: string) => req<{ ok: boolean }>('DELETE', `/api/presets/${slug}`),
  siblings: (id: string) => req<{ path: string; name: string }[]>('GET', `/api/books/${id}/siblings`),
  applyToFolder: (id: string, recipe: Recipe, crop: Crop | null, parts: { recipe: boolean; crop: boolean }) =>
    req<{ updated: string[]; failed: { name: string; error: string }[] }>('POST', `/api/books/${id}/apply-to-folder`, { recipe, crop, parts }),
  startExport: (id: string, project: Project) => req<JobState>('POST', `/api/books/${id}/export`, { project }),
  job: (jid: string) => req<JobState>('GET', `/api/jobs/${jid}`),
  cancelJob: (jid: string) => req<JobState>('DELETE', `/api/jobs/${jid}`),
  jobEvents: (jid: string): JobFeed => new EventSource(`/api/jobs/${jid}/events`) as unknown as JobFeed,
  jobFileUrl: (jid: string) => `/api/jobs/${jid}/file`,
  // `e` = engine revision: cached images are invalidated when the pipeline changes
  thumbUrl: (b: BookMeta, n: number, r: string) => `/api/books/${b.id}/pages/${n}/thumb?r=${r}&e=${b.engine}`,
  // `low`: small, lighter JPEG while a slider is being dragged (sharp one on release)
  previewUrl: (b: BookMeta, n: number, r: string, low = false) => `/api/books/${b.id}/pages/${n}/preview?r=${r}&e=${b.engine}${low ? '&q=low' : ''}`,
  originalUrl: (b: BookMeta, n: number) => `/api/books/${b.id}/pages/${n}/original?e=${b.engine}`,
}


/** the backend this build uses (see the @backend alias in vite.config.ts) */
export const api = httpApi
