import clsx from 'clsx'
import { useEffect, useRef, useState, type ReactNode } from 'react'

const SNAPS = [0.12, 0.5, 0.88] // fraction of the screen height

/** Phone-only draggable sheet for the controls: peek / half / full. */
export function BottomSheet({ children }: { children: ReactNode }) {
  const [snap, setSnap] = useState(1)
  const [dragH, setDragH] = useState<number | null>(null)
  const start = useRef<{ y: number; h: number } | null>(null)
  const vh = () => window.innerHeight

  // tell the page area how much of it the sheet covers (the crop view stays above it)
  useEffect(() => {
    const root = document.documentElement.style
    root.setProperty('--sheet-h', `${SNAPS[snap] * 100}dvh`)
    return () => { root.removeProperty('--sheet-h') }
  }, [snap])

  const down = (e: React.PointerEvent) => {
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    start.current = { y: e.clientY, h: SNAPS[snap] * vh() }
  }
  const move = (e: React.PointerEvent) => {
    if (!start.current) return
    setDragH(Math.max(60, Math.min(vh() * 0.92, start.current.h + (start.current.y - e.clientY))))
  }
  const up = (e: React.PointerEvent) => {
    const s = start.current
    start.current = null
    if (!s) return
    if (dragH === null || Math.abs(e.clientY - s.y) < 6) {
      setSnap((v) => (v + 1) % SNAPS.length) // tap cycles sizes
    } else {
      const frac = dragH / vh()
      setSnap(SNAPS.reduce((best, v, i) => (Math.abs(v - frac) < Math.abs(SNAPS[best] - frac) ? i : best), 0))
    }
    setDragH(null)
  }

  const height = dragH ?? SNAPS[snap] * vh()
  return (
    <div
      className={clsx('absolute inset-x-0 bottom-0 z-30 flex flex-col rounded-t-2xl bg-panel shadow-[0_-8px_30px_rgba(0,0,0,.35)] ring-1 ring-line',
        dragH === null && 'transition-[height] duration-200 ease-out')}
      style={{ height }}
    >
      <div
        role="button"
        aria-label="Resize controls"
        tabIndex={0}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        className="flex h-6 shrink-0 cursor-grab touch-none items-center justify-center"
      >
        <span className="h-1.5 w-10 rounded-full bg-line-strong" />
      </div>
      {/* absolute box = a definite height, so inner lists scroll on iPhone Safari too */}
      <div className="relative min-h-0 flex-1">
        <div className="absolute inset-0 pb-[env(safe-area-inset-bottom)]">{children}</div>
      </div>
    </div>
  )
}
