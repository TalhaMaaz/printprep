// On-device storage (IndexedDB): books, their settings, presets and a cache of
// rendered pages. Nothing leaves the device.

export interface StoredBook {
  id: string            // first 16 hex chars of the PDF's SHA-256 (same as the server)
  sha256: string
  name: string
  size: number
  pages: [number, number][] // page sizes in PDF points
  added: number
  opened: number
  data: Blob            // the PDF itself
}

export interface StoredPage {
  key: string           // `${bookId}:${page}`
  proxy: Blob           // ~1000 px JPEG of the unedited page (input to the edit pipeline)
  thumb: Blob           // ~360 px JPEG for the page list
}

const DB_NAME = 'printprep'
const VERSION = 1
type Store = 'books' | 'projects' | 'presets' | 'pages'

let dbp: Promise<IDBDatabase> | null = null

function open(): Promise<IDBDatabase> {
  dbp ??= new Promise((resolve, reject) => {
    const r = indexedDB.open(DB_NAME, VERSION)
    r.onupgradeneeded = () => {
      const db = r.result
      if (!db.objectStoreNames.contains('books')) db.createObjectStore('books', { keyPath: 'id' })
      if (!db.objectStoreNames.contains('projects')) db.createObjectStore('projects') // key: book id
      if (!db.objectStoreNames.contains('presets')) db.createObjectStore('presets', { keyPath: 'slug' })
      if (!db.objectStoreNames.contains('pages')) db.createObjectStore('pages', { keyPath: 'key' })
    }
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
  })
  return dbp
}

function done<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function tx(store: Store, mode: IDBTransactionMode) {
  return (await open()).transaction(store, mode).objectStore(store)
}

export const db = {
  get: async <T>(store: Store, key: IDBValidKey): Promise<T | undefined> => done((await tx(store, 'readonly')).get(key)),
  all: async <T>(store: Store): Promise<T[]> => done((await tx(store, 'readonly')).getAll()),
  keys: async (store: Store, range?: IDBKeyRange): Promise<IDBValidKey[]> => done((await tx(store, 'readonly')).getAllKeys(range)),
  put: async (store: Store, value: unknown, key?: IDBValidKey) => { await done((await tx(store, 'readwrite')).put(value, key)) },
  del: async (store: Store, key: IDBValidKey | IDBKeyRange) => { await done((await tx(store, 'readwrite')).delete(key)) },
  /** delete every cached page of a book */
  dropPages: async (bookId: string) => db.del('pages', IDBKeyRange.bound(`${bookId}:`, `${bookId}:￿`)),
}

/** Ask the browser not to evict our data under storage pressure (best effort). */
export async function keepData(): Promise<void> {
  try { await navigator.storage?.persist?.() } catch { /* not supported */ }
}

export async function sha256(data: ArrayBuffer): Promise<string> {
  const h = await crypto.subtle.digest('SHA-256', data)
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** key range of every cached page of a book */
export const bookPages = (bookId: string) => IDBKeyRange.bound(`${bookId}:`, `${bookId}:\uffff`)
