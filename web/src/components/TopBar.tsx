import { Check, ChevronLeft, CloudOff, Monitor, Moon, PanelLeft, PanelRight, Printer, Redo2, Smartphone, Sun, Undo2 } from 'lucide-react'
import { api } from '../lib/api'
import { useState } from 'react'
import { PhoneDialog } from './PhoneDialog'
import { useStore, type Theme } from '../store'
import { Button, IconButton, Spinner } from './ui'

export function TopBar({ showGrid, showPanel, onToggleGrid, onTogglePanel }: {
  showGrid: boolean; showPanel: boolean; onToggleGrid: () => void; onTogglePanel: () => void
}) {
  const book = useStore((s) => s.book)!
  const save = useStore((s) => s.saveState)
  const closeBook = useStore((s) => s.closeBook)
  const setExportOpen = useStore((s) => s.setExportOpen)
  const canUndo = useStore((s) => s.past.length > 0)
  const canRedo = useStore((s) => s.future.length > 0)
  const undo = useStore((s) => s.undo)
  const redo = useStore((s) => s.redo)

  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line bg-panel px-2 pt-[env(safe-area-inset-top)]">
      <IconButton label="Back to library" onClick={closeBook}><ChevronLeft className="size-4.5" /></IconButton>
      <IconButton label="Toggle pages" active={showGrid} onClick={onToggleGrid}><PanelLeft className="size-4" /></IconButton>
      <div className="min-w-0 flex-1 px-1">
        <div className="truncate text-[13px] font-semibold" title={book.path}>{book.name}</div>
      </div>
      <div className="hidden items-center gap-1 text-[11.5px] text-faint sm:flex" aria-live="polite">
        {save === 'saving' && <><Spinner className="size-3" /> Saving</>}
        {save === 'saved' && <><Check className="size-3" /> Saved</>}
        {save === 'error' && <span className="flex items-center gap-1 text-danger"><CloudOff className="size-3" /> Not saved</span>}
      </div>
      <IconButton label="Undo (Ctrl+Z)" onClick={undo} disabled={!canUndo}><Undo2 className="size-4" /></IconButton>
      <span className="hidden sm:contents">
        <IconButton label="Redo (Ctrl+Shift+Z)" onClick={redo} disabled={!canRedo}><Redo2 className="size-4" /></IconButton>
        <PhoneButton />
        <ThemeToggle />
        <IconButton label="Toggle adjustments" active={showPanel} onClick={onTogglePanel}><PanelRight className="size-4" /></IconButton>
      </span>
      <Button variant="primary" onClick={() => setExportOpen(true)} className="ml-1">
        <Printer className="size-4" /> <span className="hidden sm:inline">Export</span>
      </Button>
    </header>
  )
}

export function PhoneButton() {
  const [open, setOpen] = useState(false)
  if (api.isLocal) return null // runs on the phone itself: nothing to connect to
  return (
    <>
      <IconButton label="Open on your phone" onClick={() => setOpen(true)}><Smartphone className="size-4" /></IconButton>
      <PhoneDialog open={open} onClose={() => setOpen(false)} />
    </>
  )
}

const NEXT: Record<Theme, Theme> = { system: 'light', light: 'dark', dark: 'system' }
const ICON = { system: Monitor, light: Sun, dark: Moon }

export function ThemeToggle() {
  const theme = useStore((s) => s.theme)
  const setTheme = useStore((s) => s.setTheme)
  const Icon = ICON[theme]
  return (
    <IconButton label={`Theme: ${theme}`} onClick={() => setTheme(NEXT[theme])}>
      <Icon className="size-4" />
    </IconButton>
  )
}
