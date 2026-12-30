import clsx from 'clsx'
import { AlertCircle, BookOpen, Clock, FolderOpen, Trash2, Upload } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, formatBytes, type BookMeta, type LibraryItem } from '../lib/api'
import { useSession } from '../hooks/useSession'
import { useStore } from '../store'
import { PhoneButton, ThemeToggle } from './TopBar'
import { Button, Spinner } from './ui'

function timeAgo(ts?: number) {
  if (!ts) return ''
  const s = Date.now() / 1000 - ts
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  return `${Math.floor(s / 86400)} d ago`
}

export function Home() {
  const openBook = useStore((s) => s.openBook)
  const [lib, setLib] = useState<{ recent: LibraryItem[]; files: LibraryItem[]; library_dir: string } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [path, setPath] = useState('')
  const [drag, setDrag] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const session = useSession()
  const touch = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches // phones: no dragging files
  const hosted = !!session?.hosted
  const onDevice = !!session?.local // in-browser build: no server, no file paths
  const keepDays = session?.keep_days ?? 7

  useEffect(() => {
    api.library().then(setLib).catch((e) => setErr(`Can’t reach the PrintPrep server: ${e.message}`))
  }, [])

  const run = useCallback(async (label: string, fn: () => Promise<BookMeta>) => {
    setBusy(label)
    setErr(null)
    try {
      openBook(await fn())
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setBusy(null)
    }
  }, [openBook])

  const remove = async (id: string, name: string) => {
    if (!window.confirm(`Remove “${name}” from this device? Its edits are deleted too. The original PDF elsewhere is not touched.`)) return
    await api.removeBook(id)
    setLib(await api.library())
  }

  const onFiles = (files: FileList | null) => {
    const f = files?.[0]
    if (!f) return
    if (!f.name.toLowerCase().endsWith('.pdf')) return setErr('Please choose a PDF file.')
    run(`Opening ${f.name}…`, () => api.upload(f))
  }

  // drop anywhere on the page
  useEffect(() => {
    const over = (e: DragEvent) => { e.preventDefault(); setDrag(true) }
    const leave = (e: DragEvent) => { if (!e.relatedTarget) setDrag(false) }
    const drop = (e: DragEvent) => { e.preventDefault(); setDrag(false); onFiles(e.dataTransfer?.files ?? null) }
    window.addEventListener('dragover', over)
    window.addEventListener('dragleave', leave)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragover', over)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('drop', drop)
    }
  })

  const recentPaths = new Set(lib?.recent.map((r) => r.path))
  const libraryOnly = lib?.files.filter((f) => !recentPaths.has(f.path)) ?? []

  return (
    <div className="scroll-thin h-full overflow-y-auto">
      <div className="mx-auto max-w-3xl px-5 pt-[max(env(safe-area-inset-top),2.5rem)] pb-16">
        <header className="mb-8 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="flex size-8 items-center justify-center rounded-[9px] bg-accent text-[15px] font-bold text-white shadow-sm">P</div>
            <div>
              <h1 className="text-[17px] font-semibold tracking-tight">PrintPrep</h1>
              <p className="text-[12px] text-muted">Make PDFs print crisp, dark and booklet-ready.{hosted ? '' : onDevice ? ' Everything stays on this device.' : ' Everything stays on this computer.'}</p>
            </div>
          </div>
          <div className="flex gap-1"><PhoneButton /><ThemeToggle /></div>
        </header>

        <button
          type="button"
          onClick={() => fileInput.current?.click()}
          disabled={!!busy}
          className={clsx(
            'group flex w-full flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed px-6 py-12 transition-all duration-200',
            drag ? 'scale-[1.01] border-accent bg-accent-soft' : 'border-line-strong bg-panel hover:border-accent/60 hover:bg-accent-soft/40',
          )}
        >
          {busy ? (
            <><Spinner className="size-6 text-accent" /><span className="text-[13px] text-muted">{busy}</span></>
          ) : (
            <>
              <div className="flex size-11 items-center justify-center rounded-full bg-accent-soft text-accent transition-transform group-hover:scale-105">
                <Upload className="size-5" />
              </div>
              <span className="text-[14px] font-medium">{touch ? 'Tap to choose a PDF' : 'Drop a PDF here, or click to choose'}</span>
              <span className="text-[12px] text-muted">Scanned, digital or mixed — the original is never changed</span>
            </>
          )}
        </button>
        <input ref={fileInput} type="file" accept="application/pdf,.pdf" className="hidden" onChange={(e) => { onFiles(e.target.files); e.target.value = '' }} />

        {!hosted && !onDevice && <form
          className="mt-3 flex gap-2"
          onSubmit={(e) => { e.preventDefault(); if (path.trim()) run('Opening…', () => api.openPath(path.trim())) }}
        >
          <div className="relative flex-1">
            <FolderOpen className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" />
            <input
              value={path}
              onChange={(e) => setPath(e.target.value)}
              placeholder="…or open a file on this computer by path, e.g. ~/Downloads/book.pdf"
              className="h-9 w-full rounded-lg bg-panel pr-3 pl-9 text-[13px] ring-1 ring-line outline-none placeholder:text-faint focus:ring-accent"
            />
          </div>
          <Button type="submit" disabled={!path.trim() || !!busy}>Open</Button>
        </form>}

        {err && (
          <div className="anim-fade mt-4 flex items-start gap-2 rounded-lg bg-danger/10 px-3 py-2.5 text-[12.5px] text-danger">
            <AlertCircle className="mt-px size-4 shrink-0" /> {err}
          </div>
        )}

        {!lib && !err && (
          <div className="mt-10 space-y-2">{[0, 1, 2].map((i) => <div key={i} className="skeleton h-14 rounded-xl" />)}</div>
        )}

        {lib && lib.recent.length > 0 && (
          <List title="Recent" icon={<Clock className="size-3.5" />}>
            {lib.recent.map((r) => (
              <Item key={r.path} name={r.name} sub={`${r.pages} pages · ${timeAgo(r.opened)}`} path={r.path}
                onClick={() => run(`Opening ${r.name}…`, () => api.openPath(r.path))}
                onRemove={onDevice && r.id ? () => remove(r.id!, r.name) : undefined} />
            ))}
          </List>
        )}
        {libraryOnly.length > 0 && (
          <List title="Library" icon={<BookOpen className="size-3.5" />}>
            {libraryOnly.map((f) => (
              <Item key={f.path} name={f.name} sub={formatBytes(f.size ?? 0)} path={f.path}
                onClick={() => run(`Opening ${f.name}…`, () => api.openPath(f.path))} />
            ))}
          </List>
        )}
        {lib && lib.recent.length === 0 && libraryOnly.length === 0 && (
          onDevice ? <Guide /> : <p className="mt-10 text-center text-[12.5px] text-faint">No books yet. Your recent books will appear here.</p>
        )}
        {lib && (
          <p className="mt-10 text-center text-[11px] leading-snug text-faint">
            {onDevice
              ? 'Books you add are kept in this browser, on this device only. Nothing is uploaded.'
              : hosted
              ? `Uploaded books are deleted after ${keepDays} days without use, and whenever the server restarts. Always keep your own copy of the original and the printed PDF.`
              : `Uploaded files are kept in ${lib.library_dir}`}
          {' '}<a href="https://github.com/TalhaMaaz/printprep" target="_blank" rel="noreferrer" className="underline">Source code (AGPL)</a>
          </p>
        )}
      </div>
    </div>
  )
}

function List({ title, icon, children }: { title: string; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="mt-9">
      <h2 className="mb-2 flex items-center gap-1.5 px-1 text-[11px] font-semibold tracking-[0.06em] text-muted uppercase">{icon}{title}</h2>
      <div className="overflow-hidden rounded-xl bg-panel ring-1 ring-line">{children}</div>
    </section>
  )
}

function Item({ name, sub, path, onClick, onRemove }: { name: string; sub: string; path: string; onClick: () => void; onRemove?: () => void }) {
  return (
    <div className="group/item relative border-b border-line last:border-b-0">
    <button
      type="button"
      onClick={onClick}
      title={path}
      className="flex w-full items-center gap-3 px-4 py-3 pr-12 text-left transition-colors hover:bg-sunken"
    >
      <div className="flex h-10 w-8 shrink-0 items-center justify-center rounded bg-sunken ring-1 ring-line">
        <BookOpen className="size-4 text-faint" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px] font-medium">{name}</div>
        <div className="truncate text-[11.5px] text-muted">{sub}</div>
      </div>
    </button>
    {onRemove && (
      <button type="button" onClick={onRemove} aria-label={`Remove ${name} from this device`} title="Remove from this device"
        className="absolute top-1/2 right-2 flex size-9 -translate-y-1/2 items-center justify-center rounded-lg text-faint transition-colors hover:bg-danger/10 hover:text-danger">
        <Trash2 className="size-4" />
      </button>
    )}
    </div>
  )
}

/** first visit to the in-browser app: what to do, in three steps */
function Guide() {
  const touch = window.matchMedia?.('(pointer: coarse)').matches
  const steps = [
    ['Add a PDF', touch ? 'Tap the box above and pick it from Files. It stays on this device.' : 'Drop it above or click to choose. It stays on this device.'],
    ['Make it print well', 'Darken faint lines, whiten the paper, crop, or pick a preset. Untick pages you don’t want.'],
    ['Export', 'Choose single pages, 2-up or a folded booklet, then save, share or print the PDF.'],
  ]
  return (
    <ol className="mt-8 space-y-3">
      {steps.map(([title, text], i) => (
        <li key={title} className="flex gap-3 rounded-xl bg-panel p-3.5 ring-1 ring-line">
          <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[12px] font-semibold text-accent">{i + 1}</span>
          <div>
            <div className="text-[13px] font-medium">{title}</div>
            <div className="text-[12px] leading-snug text-muted">{text}</div>
          </div>
        </li>
      ))}
    </ol>
  )
}
