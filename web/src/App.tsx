import clsx from 'clsx'
import { useEffect, useState } from 'react'
import { BottomSheet } from './components/BottomSheet'
import { ControlPanel } from './components/ControlPanel'
import { ExportDialog } from './components/ExportDialog'
import { Home } from './components/Home'
import { MobileDock } from './components/MobileAdjust'
import { PageSidebar } from './components/PageSidebar'
import { PinScreen } from './components/PinScreen'
import { TopBar } from './components/TopBar'
import { Spinner } from './components/ui'
import { Viewer } from './components/Viewer'
import { loadSession } from './hooks/useSession'
import { api } from './lib/api'
import { useStore } from './store'

function useIsWide(px = 768) {
  const q = `(min-width: ${px}px)`
  const [wide, setWide] = useState(() => window.matchMedia(q).matches)
  useEffect(() => {
    const m = window.matchMedia(q)
    const fn = () => setWide(m.matches)
    m.addEventListener('change', fn)
    return () => m.removeEventListener('change', fn)
  }, [q])
  return wide
}

export default function App() {
  const book = useStore((s) => s.book)
  const openBook = useStore((s) => s.openBook)
  const loadPresets = useStore((s) => s.loadPresets)
  const [restoring, setRestoring] = useState(() => /^#\/book\//.test(location.hash))
  const [locked, setLocked] = useState(false)
  const [hosted, setHosted] = useState(false)

  useEffect(() => { loadPresets().catch(() => undefined) }, [loadPresets])

  // optional PIN (phones on the LAN): ask once, then everything works as usual
  useEffect(() => {
    loadSession(true).then((s) => { setLocked(s.pin_required && !s.authed); setHosted(!!s.hosted) }).catch(() => undefined)
    const onAuth = () => setLocked(true)
    window.addEventListener('pp-auth-required', onAuth)
    return () => window.removeEventListener('pp-auth-required', onAuth)
  }, [])

  // reopen the book from the URL after a reload
  useEffect(() => {
    const m = location.hash.match(/^#\/book\/([0-9a-f]+)/)
    if (!m) return
    api.book(m[1]).then(openBook).catch(() => history.replaceState(null, '', '#/')).finally(() => setRestoring(false))
  }, [openBook])

  if (locked) return <PinScreen hosted={hosted} onDone={() => location.reload()} />
  if (restoring) {
    return <div className="flex h-full items-center justify-center"><Spinner className="size-6 text-muted" /></div>
  }
  return book ? <Editor /> : <Home />
}

function Editor() {
  const wide = useIsWide()
  const [showGrid, setShowGrid] = useState(true)
  const [showPanel, setShowPanel] = useState(true)
  const current = useStore((s) => s.current)
  const view = useStore((s) => s.view)
  useKeyboard()

  // on phones the page list is an overlay (closed by default) that closes once a page is picked
  const [phoneGrid, setPhoneGrid] = useState(false)
  useEffect(() => { setPhoneGrid(false) }, [current])
  const gridVisible = wide ? showGrid : phoneGrid

  return (
    <div className="flex h-full flex-col">
      <TopBar showGrid={gridVisible} showPanel={showPanel}
        onToggleGrid={() => (wide ? setShowGrid((v) => !v) : setPhoneGrid((v) => !v))}
        onTogglePanel={() => setShowPanel((v) => !v)} />
      <div className="relative flex min-h-0 flex-1 flex-row">
        {gridVisible && (
          <aside className={clsx('border-line bg-panel', wide ? 'w-[208px] shrink-0 border-r' : 'anim-fade absolute inset-0 z-40')}>
            <PageSidebar />
          </aside>
        )}
        <main className="min-h-0 min-w-0 flex-1">
          <Viewer />
        </main>
        {showPanel && (wide ? (
          <aside className="w-[300px] shrink-0 border-l border-line bg-panel">
            <ControlPanel />
          </aside>
        ) : view !== 'edit' && (
          <BottomSheet><ControlPanel /></BottomSheet>
        ))}
      </div>
      {/* phones: Photos-style adjust dock under the page (crop / layout keep the bottom sheet) */}
      {showPanel && !wide && view === 'edit' && <MobileDock />}
      <ExportDialog />
      <Toast />
    </div>
  )
}

function Toast() {
  const toast = useStore((s) => s.toast)
  if (!toast) return null
  return (
    <div key={toast.id} role="status"
      className="anim-pop pointer-events-none fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-full bg-text px-4 py-2 text-[12.5px] font-medium text-bg shadow-pop">
      {toast.text}
    </div>
  )
}

function useKeyboard() {
  useEffect(() => {
    const isTyping = (t: EventTarget | null) =>
      t instanceof HTMLElement && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))
    const down = (e: KeyboardEvent) => {
      const s = useStore.getState()
      if (s.exportOpen || isTyping(e.target)) return
      const mod = e.metaKey || e.ctrlKey
      // undo / redo work everywhere (including while a slider has focus)
      if (mod && !e.altKey && (e.key === 'z' || e.key === 'Z')) {
        e.preventDefault()
        if (e.shiftKey) s.redo()
        else s.undo()
        return
      }
      if (mod && (e.key === 'y' || e.key === 'Y')) { e.preventDefault(); s.redo(); return }
      if (mod || e.altKey) return
      if (s.view === 'crop') {
        if (e.key === 'Enter') { e.preventDefault(); s.applyCropDraft(); return }
        if (e.key === 'Escape') { e.preventDefault(); s.setView('edit'); return }
      }
      if ((e.target as HTMLElement)?.getAttribute?.('role') === 'slider') return
      if (e.key === 'c' || e.key === 'C') { s.copyEdit(); return }
      if ((e.key === 'v' || e.key === 'V') && s.clipboard) { s.pasteEdit('page'); return }
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); s.step(1) }
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); s.step(-1) }
      else if (e.key === ' ') { e.preventDefault(); if (!e.repeat) s.setCompare(true) }
      else if (e.key === 'x' || e.key === 'X') s.toggleSelected(s.current)
    }
    const up = (e: KeyboardEvent) => { if (e.key === ' ') useStore.getState().setCompare(false) }
    const blur = () => useStore.getState().setCompare(false)
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', blur)
    }
  }, [])
}
