import clsx from 'clsx'
import { AlertCircle, CheckCircle2, Download, Share, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { api, formatBytes, type Imposition, type JobFeed, type JobState, type Project } from '../lib/api'
import { useSession } from '../hooks/useSession'
import { flushSave, useStore } from '../store'
import { Button, IconButton, Modal, Segmented } from './ui'

const STAGE_LABEL: Record<string, string> = {
  open: 'Opening PDF',
  pages: 'Processing pages',
  assemble: 'Assembling',
  compress: 'Compressing images',
  ghostscript: 'Final cleanup',
  done: 'Done',
}

export function ExportDialog() {
  const open = useStore((s) => s.exportOpen)
  const setOpen = useStore((s) => s.setExportOpen)
  const book = useStore((s) => s.book)
  const project = useStore((s) => s.project)
  const update = useStore((s) => s.updateProject)
  const [job, setJob] = useState<JobState | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [scope, setScope] = useState<'book' | 'folder'>('book')
  const hosted = !!useSession()?.hosted
  const [others, setOthers] = useState(0)
  const es = useRef<JobFeed | null>(null)

  useEffect(() => () => es.current?.close(), [])
  useEffect(() => { if (!open && job && job.status !== 'running') setJob(null) }, [open, job])
  useEffect(() => {
    // the in-browser version exports one book at a time
    if (open && book && !api.isLocal) api.siblings(book.id).then((x) => setOthers(x.length)).catch(() => setOthers(0))
  }, [open, book])

  if (!book || !project) return null
  const running = job?.status === 'running' || job?.status === 'queued'
  const selected = project.source.pages - project.excluded.length
  const imp = project.imposition
  const setImp = (patch: Partial<Imposition>) => update((p) => ({ ...p, imposition: { ...p.imposition, ...patch } }))
  const setComp = (patch: Partial<Project['compression']>) => update((p) => ({ ...p, compression: { ...p.compression, ...patch } }))

  const padded = imp.mode === 'booklet' ? Math.ceil(selected / 4) * 4 : selected
  const sheets = imp.mode === 'booklet' ? padded / 4 : imp.mode === '2up' ? Math.ceil(selected / 2) : selected

  const start = async () => {
    setErr(null)
    try {
      await flushSave()
      const j = scope === 'folder' ? await api.exportFolder(book.id, project) : await api.startExport(book.id, project)
      setJob(j)
      es.current?.close()
      const src = api.jobEvents(j.id)
      es.current = src
      src.onmessage = (ev) => {
        const s = JSON.parse(ev.data) as JobState
        setJob(s)
        if (s.status !== 'running' && s.status !== 'queued') src.close()
      }
      src.onerror = () => {
        src.close()
        // connection dropped: poll until the job finishes
        const poll = async () => {
          try {
            const s = await api.job(j.id)
            setJob(s)
            if (s.status === 'running' || s.status === 'queued') setTimeout(poll, 500)
          } catch { /* server gone */ }
        }
        poll()
      }
    } catch (e) {
      setErr((e as Error).message)
    }
  }

  const cancel = async () => {
    if (job) setJob(await api.cancelJob(job.id))
  }

  const close = () => { if (!running) setOpen(false) }
  const pct = job && job.total ? Math.round((job.done / job.total) * 100) : 0

  return (
    <Modal open={open} onClose={close} labelledBy="export-title">
      <div className="flex items-center justify-between px-5 pt-4 pb-2">
        <h2 id="export-title" className="text-[15px] font-semibold">Export</h2>
        <IconButton label="Close" onClick={close} disabled={running}><X className="size-4" /></IconButton>
      </div>

      {!job || job.status === 'cancelled' || job.status === 'error' ? (
        <div className="space-y-4 px-5 pb-5">
          {others > 0 && (
            <Field label="What to export">
              <Segmented className="w-full" value={scope} onChange={setScope}
                options={[{ value: 'book', label: 'This book' }, { value: 'folder', label: hosted ? `All uploaded (${others + 1} books)` : `Whole folder (${others + 1} books)` }]} />
              {scope === 'folder' && (
                <p className="mt-1.5 text-[11.5px] leading-snug text-muted">
                  {hosted ? 'Every book you uploaded' : 'Every PDF in this book’s folder'}, using the layout and compression below. Each book keeps its own edits;
                  books you never edited print as they are. You get one .zip.
                </p>
              )}
            </Field>
          )}
          <Field label="Layout">
            <Segmented
              className="w-full"
              value={imp.mode}
              onChange={(mode) => setImp({ mode })}
              options={[
                { value: 'none', label: 'Single pages' },
                { value: '2up', label: '2-up' },
                { value: 'booklet', label: 'Booklet' },
              ]}
            />
          </Field>
          {imp.mode !== 'none' && (
            <div className="anim-fade grid grid-cols-2 gap-3">
              <Field label="Paper">
                <Segmented className="w-full" size="sm" value={imp.paper === 'custom' ? 'A4' : imp.paper}
                  onChange={(paper) => setImp({ paper })}
                  options={[{ value: 'A4', label: 'A4' }, { value: 'Letter', label: 'Letter' }, { value: 'A3', label: 'A3' }]} />
              </Field>
              {imp.mode === 'booklet' && (
                <Field label="Printer flips on">
                  <Segmented className="w-full" size="sm" value={imp.duplex} onChange={(duplex) => setImp({ duplex })}
                    options={[{ value: 'short', label: 'Short edge' }, { value: 'long', label: 'Long edge' }]} />
                </Field>
              )}
            </div>
          )}
          <Field label="Compression">
            <Segmented
              className="w-full"
              value={project.compression.preset}
              onChange={(preset) => setComp({ preset })}
              options={[
                { value: 'none', label: 'None' },
                { value: 'small', label: 'Small' },
                { value: 'balanced', label: 'Balanced' },
                { value: 'high', label: 'High quality' },
              ]}
            />
          </Field>

          <div className="rounded-xl bg-sunken px-3.5 py-3 text-[12.5px] text-muted">
            <span className="font-medium text-text">{selected}</span> page{selected === 1 ? '' : 's'}
            {imp.mode === 'booklet' && <> → <span className="font-medium text-text">{sheets}</span> sheet{sheets === 1 ? '' : 's'} double-sided{padded > selected && <> ({padded - selected} blank added)</>}</>}
            {imp.mode === '2up' && <> → <span className="font-medium text-text">{sheets}</span> sheet{sheets === 1 ? '' : 's'}</>}
          </div>

          {(err || job?.status === 'error') && (
            <div className="flex items-start gap-2 rounded-lg bg-danger/10 px-3 py-2 text-[12px] text-danger">
              <AlertCircle className="mt-px size-4 shrink-0" /> {err ?? job?.error}
            </div>
          )}
          {job?.status === 'cancelled' && <div className="text-[12px] text-muted">Export cancelled.</div>}

          <Button variant="primary" className="h-10 w-full text-[14px]" onClick={start} disabled={scope === 'book' && selected === 0}>
            {scope === 'folder' ? `Export ${others + 1} books` : selected === 0 ? 'No pages selected' : 'Export PDF'}
          </Button>
        </div>
      ) : job.status === 'done' && job.result ? (
        <div className="space-y-4 px-5 pb-5">
          <div className="flex items-center gap-3 rounded-xl bg-ok/10 px-4 py-3">
            <CheckCircle2 className="size-5 text-ok" />
            <div>
              <div className="font-medium">{job.file}</div>
              <div className="text-[12px] text-muted">
                {job.result.books ? `${job.result.books.length} books · ` : ''}{job.result.pages_out} PDF pages · {job.result.seconds}s
              </div>
            </div>
          </div>
          <SizeBars original={job.result.size_original} final={job.result.size_final} />
          {job.result.books && (
            <ul className="scroll-thin max-h-36 space-y-1 overflow-y-auto rounded-lg bg-sunken p-2 text-[11.5px]">
              {job.result.books.map((b) => (
                <li key={b.name} className="flex justify-between gap-3"><span className="truncate">{b.name}</span><span className="tabular shrink-0 text-muted">{formatBytes(b.size_final)}</span></li>
              ))}
              {job.result.failed?.map((f) => (
                <li key={f.name} className="flex justify-between gap-3 text-danger"><span className="truncate">{f.name}</span><span className="shrink-0">failed</span></li>
              ))}
            </ul>
          )}
          {job.result.notes.length > 0 && (
            <details className="text-[11.5px] text-muted">
              <summary className="cursor-default">Notes</summary>
              <ul className="mt-1 list-disc space-y-0.5 pl-4">{job.result.notes.map((n) => <li key={n}>{n}</li>)}</ul>
            </details>
          )}
          <div className="flex gap-2">
            <Button className="h-10 flex-1" onClick={() => setJob(null)}>Back</Button>
            {canShare && (
              <Button className="h-10 flex-[2] text-[14px]" onClick={() => share(api.jobFileUrl(job.id), job.file)}>
                <Share className="size-4" /> Share / Print
              </Button>
            )}
            <a href={api.jobFileUrl(job.id)} download={job.file} className="flex-[2]">
              <Button variant="primary" className="h-10 w-full text-[14px]"><Download className="size-4" /> {canShare ? 'Save' : 'Download'}</Button>
            </a>
          </div>
        </div>
      ) : (
        <div className="space-y-4 px-5 pb-5">
          <div>
            <div className="mb-2 flex justify-between text-[12.5px]">
              <span className="truncate pr-3 font-medium">{STAGE_LABEL[job.stage] ?? (job.stage || 'Starting…')}</span>
              <span className="tabular text-muted">{job.total ? (scope === 'folder' ? `${pct}%` : `${job.done} / ${job.total}`) : ''}</span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-sunken">
              <div className={clsx('h-full rounded-full bg-accent transition-[width] duration-200', !job.total && 'w-1/4 animate-pulse')}
                style={job.total ? { width: `${pct}%` } : undefined} />
            </div>
          </div>
          <Button variant="danger" className="h-9 w-full" onClick={cancel}>Cancel</Button>
        </div>
      )}
    </Modal>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[11.5px] font-medium text-muted">{label}</span>
      {children}
    </label>
  )
}

function SizeBars({ original, final }: { original: number; final: number }) {
  const max = Math.max(original, final)
  const saved = original > 0 ? Math.round((1 - final / original) * 100) : 0
  const rows = [
    { label: 'Original', v: original, cls: 'bg-faint' },
    { label: 'Final', v: final, cls: 'bg-accent' },
  ]
  return (
    <div className="space-y-2">
      {rows.map((r) => (
        <div key={r.label} className="flex items-center gap-3 text-[12px]">
          <span className="w-14 text-muted">{r.label}</span>
          <div className="h-2 flex-1 overflow-hidden rounded-full bg-sunken">
            <div className={clsx('h-full rounded-full', r.cls)} style={{ width: `${Math.max(2, (r.v / max) * 100)}%` }} />
          </div>
          <span className="tabular w-16 text-right">{formatBytes(r.v)}</span>
        </div>
      ))}
      <div className="text-right text-[11.5px] text-muted">
        {saved > 0 ? <><span className="font-medium text-ok">{saved}% smaller</span> than the original</> : 'Same size or larger than the original'}
      </div>
    </div>
  )
}

// phones (and some desktops) can hand the PDF to the system share sheet: Print, Save to Files, AirDrop...
const canShare = api.isLocal && typeof navigator !== 'undefined' && !!navigator.canShare &&
  (() => { try { return navigator.canShare({ files: [new File([''], 'x.pdf', { type: 'application/pdf' })] }) } catch { return false } })()

async function share(url: string, name: string) {
  try {
    const blob = await fetch(url).then((r) => r.blob())
    await navigator.share({ files: [new File([blob], name, { type: 'application/pdf' })], title: name })
  } catch { /* cancelled */ }
}
