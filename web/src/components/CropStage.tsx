import clsx from 'clsx'
import { useLayoutEffect, useRef, useState } from 'react'
import { usePreview } from '../hooks/usePreview'
import { dragCrop, fractionAspect, type Handle } from '../lib/crop'
import { api } from '../lib/api'
import { renderParam } from '../lib/recipe'
import { ASPECTS, pageRecipe, useStore } from '../store'
import { Spinner } from './ui'

const HANDLES: { h: Handle; cls: string; cursor: string }[] = [
  { h: 'nw', cls: '-top-1.5 -left-1.5', cursor: 'nwse-resize' },
  { h: 'ne', cls: '-top-1.5 -right-1.5', cursor: 'nesw-resize' },
  { h: 'sw', cls: '-bottom-1.5 -left-1.5', cursor: 'nesw-resize' },
  { h: 'se', cls: '-bottom-1.5 -right-1.5', cursor: 'nwse-resize' },
  { h: 'n', cls: '-top-1.5 left-1/2 -translate-x-1/2', cursor: 'ns-resize' },
  { h: 's', cls: '-bottom-1.5 left-1/2 -translate-x-1/2', cursor: 'ns-resize' },
  { h: 'w', cls: 'top-1/2 -left-1.5 -translate-y-1/2', cursor: 'ew-resize' },
  { h: 'e', cls: 'top-1/2 -right-1.5 -translate-y-1/2', cursor: 'ew-resize' },
]

/**
 * Crop mode: shows the edited page UNCROPPED with the draft crop box on top.
 * Straighten is previewed instantly with a CSS rotation (the engine rotates
 * about the centre on the same canvas, then crops - identical geometry).
 * The page is sized to the space it is given (on phones: above the controls
 * sheet), so the whole page and every handle can always be seen and reached.
 */
export function CropStage() {
  const book = useStore((s) => s.book)!
  const project = useStore((s) => s.project)!
  const current = useStore((s) => s.current)
  const draft = useStore((s) => s.cropDraft)
  const setDraft = useStore((s) => s.setCropDraft)
  const aspectKey = useStore((s) => s.cropAspect)
  const page = book.pages[current]
  const url = api.previewUrl(book, current, renderParam(pageRecipe(project, current), null))
  const { src, loading } = usePreview(url, `${book.id}:${current}:crop`)
  const box = useRef<HTMLDivElement>(null)
  const area = useRef<HTMLDivElement>(null)
  const [space, setSpace] = useState({ w: 0, h: 0 })
  useLayoutEffect(() => {
    const el = area.current
    if (!el) return
    const measure = () => setSpace({ w: el.clientWidth, h: el.clientHeight })
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const drag = useRef<null | { handle: Handle; x: number; y: number; start: typeof draft }>(null)

  const a = ASPECTS.find((x) => x.key === aspectKey)!
  const pageAspect = page.width / page.height
  const fr = a.ratio === null ? null : fractionAspect(a.ratio === 'page' ? pageAspect : a.ratio, pageAspect)

  const down = (handle: Handle) => (e: React.PointerEvent) => {
    e.preventDefault()
    e.stopPropagation()
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    drag.current = { handle, x: e.clientX, y: e.clientY, start: draft }
  }
  const move = (e: React.PointerEvent) => {
    const d = drag.current
    const r = box.current?.getBoundingClientRect()
    if (!d || !r) return
    const c = dragCrop(d.start, d.handle, (e.clientX - d.x) / r.width, (e.clientY - d.y) / r.height, fr)
    setDraft({ ...c, ratio: typeof a.ratio === 'number' ? a.ratio : null })
  }
  const up = () => { drag.current = null }

  const pct = (v: number) => `${v * 100}%`
  // the largest page that fits the space
  const dispW = Math.max(0, Math.min(space.w, space.h * pageAspect))
  const size = { width: dispW, height: dispW / pageAspect }

  return (
    <div ref={area} className="flex size-full min-h-0 items-center justify-center">
      {!src || !dispW ? (
        <div className="skeleton rounded" style={size} />
      ) : (
        <div ref={box} className="relative shrink-0 touch-none select-none" style={size}
          onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
          {/* only the page picture is clipped (it turns when straightened); the handles may stick out */}
          <div className="absolute inset-0 overflow-hidden bg-white">
            <img src={src} alt="Page" draggable={false} className="block size-full"
              style={{ transform: `rotate(${-draft.angle}deg)`, transition: drag.current ? undefined : 'transform 60ms linear' }} />
          </div>
          {/* dim outside the crop */}
          <div className="pointer-events-none absolute inset-0">
            <div className="absolute bg-black/55" style={{ left: 0, top: 0, right: 0, height: pct(draft.y) }} />
            <div className="absolute bg-black/55" style={{ left: 0, bottom: 0, right: 0, height: pct(1 - draft.y - draft.h) }} />
            <div className="absolute bg-black/55" style={{ left: 0, top: pct(draft.y), width: pct(draft.x), height: pct(draft.h) }} />
            <div className="absolute bg-black/55" style={{ right: 0, top: pct(draft.y), width: pct(1 - draft.x - draft.w), height: pct(draft.h) }} />
          </div>
          {/* crop box */}
          <div
            className="absolute cursor-move ring-1 ring-white shadow-[0_0_0_1px_rgba(0,0,0,.4)]"
            style={{ left: pct(draft.x), top: pct(draft.y), width: pct(draft.w), height: pct(draft.h) }}
            onPointerDown={down('move')}
            aria-label="Crop area"
          >
            {/* rule of thirds */}
            <div className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3">
              {Array.from({ length: 9 }, (_, i) => <div key={i} className="border-[0.5px] border-white/35" />)}
            </div>
            {HANDLES.map(({ h, cls, cursor }) => (
              <div key={h} onPointerDown={down(h)} style={{ cursor }}
                className={clsx("absolute z-10 rounded-[3px] bg-white shadow-[0_0_0_1px_rgba(0,0,0,.35)] before:absolute before:-inset-3 before:content-['']",
                  h.length === 2 ? 'size-3.5' : h === 'n' || h === 's' ? 'h-2 w-6' : 'h-6 w-2', cls)} />
            ))}
          </div>
          {loading && <Spinner className="absolute top-2 right-2 size-4 text-black/50" />}
        </div>
      )}
    </div>
  )
}
