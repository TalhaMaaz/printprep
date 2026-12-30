import clsx from 'clsx'
import { ChevronDown, ClipboardPaste, Copy, Files, FolderOpen, SquareCheck, StickyNote } from 'lucide-react'
import { useState } from 'react'
import { api } from '../lib/api'
import { useSession } from '../hooks/useSession'
import { useStore } from '../store'
import { Kbd, MenuItem, MenuLabel, MenuSep, Popover, Switch } from './ui'

export function CopyPaste() {
  const clip = useStore((s) => s.clipboard)
  const copy = useStore((s) => s.copyEdit)
  const paste = useStore((s) => s.pasteEdit)
  const notify = useStore((s) => s.notify)
  const book = useStore((s) => s.book)!
  const project = useStore((s) => s.project)!
  const [open, setOpen] = useState(false)
  const [withCrop, setWithCrop] = useState(false)
  const [busy, setBusy] = useState(false)
  const session = useSession()
  const hosted = !!session?.hosted || !!session?.local
  const checked = project.source.pages - project.excluded.length
  const parts = { recipe: true, crop: withCrop }

  const toFolder = async () => {
    if (!clip) return
    setBusy(true)
    try {
      const res = await api.applyToFolder(book.id, clip.recipe, clip.crop, parts)
      paste('all', parts) // this book too (undoable here)
      notify(`Applied to this book + ${res.updated.length} other${res.updated.length === 1 ? '' : 's'} ${hosted ? 'uploaded' : 'in the folder'}` +
        (res.failed.length ? ` (${res.failed.length} couldn’t be opened)` : ''))
    } catch (e) {
      notify(`Batch failed: ${(e as Error).message}`)
    } finally {
      setBusy(false)
      setOpen(false)
    }
  }

  return (
    <div className="flex gap-1">
      <button type="button" onClick={copy} title="Copy this page’s edits (C)"
        className="flex h-8 items-center gap-1.5 rounded-lg px-2 text-[12px] font-medium text-muted transition-colors hover:bg-sunken hover:text-text">
        <Copy className="size-3.5" /> Copy
      </button>
      <div className="relative">
        <button type="button" disabled={!clip} onClick={() => setOpen((v) => !v)} aria-haspopup="menu" aria-expanded={open}
          title={clip ? `Paste edits copied from page ${clip.from + 1}` : 'Copy a page’s edits first'}
          className={clsx('flex h-8 items-center gap-1 rounded-lg px-2 text-[12px] font-medium transition-colors disabled:opacity-35',
            open ? 'bg-sunken text-text' : 'text-muted hover:bg-sunken hover:text-text')}>
          <ClipboardPaste className="size-3.5" /> Paste <ChevronDown className="size-3" />
        </button>
        <Popover open={open} onClose={() => setOpen(false)} className="w-64">
          <MenuLabel>Paste edits from page {clip ? clip.from + 1 : ''} to…</MenuLabel>
          <MenuItem icon={<StickyNote className="size-3.5" />} hint={<Kbd>V</Kbd>} onClick={() => { paste('page', parts); setOpen(false) }}>This page</MenuItem>
          <MenuItem icon={<SquareCheck className="size-3.5" />} hint={checked} onClick={() => { paste('checked', parts); setOpen(false) }}>Checked pages</MenuItem>
          <MenuItem icon={<Files className="size-3.5" />} onClick={() => { paste('all', parts); setOpen(false) }}>All pages (book default)</MenuItem>
          <MenuItem icon={<FolderOpen className="size-3.5" />} disabled={busy} onClick={toFolder}>{session?.local ? 'All my books' : hosted ? 'All uploaded books' : 'All books in this folder'}</MenuItem>
          <MenuSep />
          <label className="flex items-center justify-between px-2.5 py-1.5 text-[12.5px] text-muted">
            Include crop
            <Switch label="Include crop" checked={withCrop} onChange={setWithCrop} />
          </label>
        </Popover>
      </div>
    </div>
  )
}
