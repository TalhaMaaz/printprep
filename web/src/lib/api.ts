import type { Crop, Recipe } from './recipe'

export interface PageMeta {
  index: number
  width: number   // page size in PDF points
  height: number
}

export interface Imposition {
  mode: 'none' | '2up' | 'booklet'
  paper: 'A4' | 'Letter' | 'A3' | 'custom'
  custom_w_mm: number
  custom_h_mm: number
  orientation: 'landscape' | 'portrait'
  duplex: 'short' | 'long'
  outer_mm: number
  gutter_mm: number
  fit: 'scale' | 'original'
  crop_marks: boolean
  /** cut off the sheet's edges: fractions of sheet height/width (applied to every sheet) */
  trim?: Trim
  /** booklet padding: 'auto' = before the back cover if the book's last page is printed, else at the end */
  blanks?: 'auto' | 'end' | 'before_last'
}

export interface Trim { top: number; bottom: number; left: number; right: number }

export interface PageState { override: Partial<Recipe> | null; crop: Crop | null }

export interface SheetSlot { page: number | null; rect: [number, number, number, number]; rotate: 0 | 180 }
export interface SheetLayout {
  sheet: [number, number] | null
  sides: { sheet: number; side: 'front' | 'back'; slots: SheetSlot[]; crop: [number, number, number, number] | null }[]
  pages: number
  padded: number
}

export interface Project {
  schema: 1
  source: { path: string; sha256: string; pages: number }
  book: { recipe: Recipe; crop: Crop | null; preset: string | null }
  pages: Record<string, PageState>
  excluded: number[]
  imposition: Imposition
  compression: { preset: 'none' | 'small' | 'balanced' | 'high'; dpi: number | null }
}

export interface BookMeta {
  id: string
  name: string
  path: string
  size: number
  engine: string
  pages: PageMeta[]
  project: Project
}

export interface Preset { slug: string; name: string; builtin: boolean; recipe: Recipe }

export interface LibraryItem { id?: string; path: string; name: string; pages?: number; size?: number; opened?: number; modified?: number }

export interface ExportResult {
  path: string
  pages_selected: number
  pages_out: number
  sheets: number
  size_original: number
  size_uncompressed: number
  size_final: number
  seconds: number
  notes: string[]
}

export interface JobState {
  id: string
  book_id: string
  status: 'queued' | 'running' | 'done' | 'error' | 'cancelled'
  stage: string
  done: number
  total: number
  result: (ExportResult & Partial<FolderResult>) | null
  error: string | null
  file: string
  elapsed: number
}

export interface Session {
  pin_required: boolean
  authed: boolean
  lan_url: string | null
  qr_svg: string | null
  /** running on the internet (uploads only, password, files deleted after keep_days) */
  hosted?: boolean
  /** everything runs in this browser (no server) */
  local?: boolean
  keep_days?: number | null
}

export interface FolderResult {
  books: (ExportResult & { name: string })[]
  failed: { name: string; error: string }[]
  zip: string
  size_original: number
  size_final: number
  pages_out: number
  seconds: number
  notes: string[]
}

/** live export progress (an EventSource on the server backend) */
export interface JobFeed {
  onmessage: ((ev: MessageEvent<string>) => void) | null
  onerror?: ((ev: Event) => void) | null
  close(): void
}

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/** The backend the app talks to: the Python server, or the in-browser engine
 * (chosen at build time with --mode device; see vite.config.ts). */
export type Api = typeof import('./httpApi').httpApi
export { api } from '@backend'

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`
  return `${(n / 1024 ** 3).toFixed(2)} GB`
}
