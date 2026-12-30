import { ChevronLeft, ChevronRight, Columns2, Eye, ZoomIn, ZoomOut } from 'lucide-react'
import { useState } from 'react'
import { useStore } from '../store'
import { CropStage } from './CropStage'
import { DocumentView } from './DocumentView'
import { SheetPreview } from './SheetPreview'
import { IconButton } from './ui'

const ZOOMS = [0.25, 0.33, 0.5, 0.67, 0.8, 1, 1.25, 1.5, 2]
const FIT = ZOOMS.indexOf(1)

export function Viewer() {
  const view = useStore((s) => s.view)
  const book = useStore((s) => s.book)!
  const current = useStore((s) => s.current)
  const step = useStore((s) => s.step)
  const compare = useStore((s) => s.compare)
  const setCompare = useStore((s) => s.setCompare)
  const [zoomIdx, setZoomIdx] = useState(FIT)
  const [split, setSplit] = useState(false)

  if (view === 'sheets') {
    return <div className="relative h-full bg-canvas"><SheetPreview /></div>
  }
  const cropping = view === 'crop'

  return (
    <div className="relative flex h-full flex-col bg-canvas">
      <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-center justify-between p-3">
        <div className="pointer-events-auto flex items-center gap-1.5 rounded-full bg-panel/85 py-1 pr-3 pl-1 shadow-pop ring-1 ring-line backdrop-blur">
          <IconButton label="Previous page (←)" onClick={() => step(-1)} disabled={current === 0} className="size-7 rounded-full">
            <ChevronLeft className="size-4" />
          </IconButton>
          <IconButton label="Next page (→)" onClick={() => step(1)} disabled={current === book.pages.length - 1} className="size-7 rounded-full">
            <ChevronRight className="size-4" />
          </IconButton>
          <span className="tabular text-[12px] whitespace-nowrap text-muted">
            <span className="hidden sm:inline">Page </span><span className="font-medium text-text">{current + 1}</span> / {book.pages.length}
          </span>
        </div>
        {!cropping && (
          <div className="pointer-events-auto flex items-center gap-0.5 rounded-full bg-panel/85 p-1 shadow-pop ring-1 ring-line backdrop-blur">
            <IconButton label="Zoom out" onClick={() => setZoomIdx((z) => Math.max(0, z - 1))} disabled={zoomIdx === 0} className="size-7 rounded-full">
              <ZoomOut className="size-4" />
            </IconButton>
            <button type="button" onClick={() => setZoomIdx(FIT)} title="Fit width"
              className="tabular w-11 rounded-full py-1 text-[11.5px] text-muted hover:bg-sunken hover:text-text">
              {Math.round(ZOOMS[zoomIdx] * 100)}%
            </button>
            <IconButton label="Zoom in" onClick={() => setZoomIdx((z) => Math.min(ZOOMS.length - 1, z + 1))} disabled={zoomIdx === ZOOMS.length - 1} className="size-7 rounded-full">
              <ZoomIn className="size-4" />
            </IconButton>
            <span className="mx-0.5 h-4 w-px bg-line" />
            <IconButton label="Split before/after on the current page" active={split} onClick={() => setSplit((v) => !v)} className="size-7 rounded-full">
              <Columns2 className="size-4" />
            </IconButton>
            <IconButton
              label="Hold to see the original (Space)"
              active={compare}
              onPointerDown={() => setCompare(true)}
              onPointerUp={() => setCompare(false)}
              onPointerLeave={() => setCompare(false)}
              onPointerCancel={() => setCompare(false)}
              className="size-7 rounded-full"
            >
              <Eye className="size-4" />
            </IconButton>
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1">
        {cropping ? (
          // on phones the controls sheet covers the bottom of this area: keep the page above it
          <div className="flex size-full flex-col p-6 pt-16 sm:p-10 sm:pt-16"
            style={{ paddingBottom: 'calc(var(--sheet-h, 1rem) + 1rem)' }}><CropStage /></div>
        ) : (
          <DocumentView zoom={ZOOMS[zoomIdx]} split={split} />
        )}
      </div>

    </div>
  )
}
