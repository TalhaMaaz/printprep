import { useVirtualizer } from '@tanstack/react-virtual'
import clsx from 'clsx'
import { AlertCircle, Check, Columns2, EyeOff } from 'lucide-react'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useImageSrc } from '../hooks/useImageSrc'
import { usePreview } from '../hooks/usePreview'
import { api, type BookMeta, type PageMeta } from '../lib/api'
import * as E from '../lib/edits'
import { DEFAULT_RECIPE, renderParam, type Crop, type Recipe } from '../lib/recipe'
import { hasOverride, pageCrop, pageRecipe, useStore } from '../store'
import { Spinner } from './ui'

const GAP = 28
const HEADER = 28
const MAX_FIT = 980

/**
 * Continuous, document-viewer style view of every page with its edits.
 * The page nearest the top third of the view is the "current" page, which
 * the edit panel targets. Only pages near the viewport are mounted.
 */
export function DocumentView({ zoom, split }: { zoom: number; split: boolean }) {
  const book = useStore((s) => s.book)!
  const project = useStore((s) => s.project)!
  const current = useStore((s) => s.current)
  const setCurrent = useStore((s) => s.setCurrent)
  const toggleSelected = useStore((s) => s.toggleSelected)
  const compare = useStore((s) => s.compare)
  const live = useStore((s) => s.live)
  const scope = useStore((s) => s.scope)
  // while a dial is dragged, show the pages as they would be (nothing is saved yet)
  const shown = useMemo(() => (live ? E.setRecipeValue(project, scope, current, live.path, live.value) : project),
    [live, project, scope, current])

  const scrollRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(800)
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const pageW = Math.round(Math.min(width - 48, MAX_FIT) * zoom)

  const sizes = useMemo(() => book.pages.map((p) => {
    const c = pageCrop(project, p.index, p)
    const aspect = (p.width * (c?.w ?? 1)) / (p.height * (c?.h ?? 1))
    return { w: pageW, h: Math.round(pageW / aspect) }
  }), [book.pages, project, pageW])

  const v = useVirtualizer({
    count: book.pages.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => sizes[i].h + HEADER + GAP,
    overscan: 1,
    paddingStart: 64,
    paddingEnd: 48,
    scrollPaddingStart: 60, // keep the "Page N" label clear of the floating toolbar
  })
  useEffect(() => { v.measure() }, [sizes, v])

  // scroll position -> current page (without scrolling back)
  const fromScroll = useRef(-1)
  const onScroll = () => {
    const el = scrollRef.current
    if (!el) return
    const probe = el.scrollTop + el.clientHeight * 0.33
    const hit = v.getVirtualItems().find((it) => it.start <= probe && probe < it.end)
    if (hit && hit.index !== useStore.getState().current) {
      fromScroll.current = hit.index
      setCurrent(hit.index)
    }
  }
  // current page changed elsewhere (thumbnail click, arrow keys) -> scroll to it
  useEffect(() => {
    if (fromScroll.current === current) return
    fromScroll.current = -1
    v.scrollToIndex(current, { align: 'start' })
  }, [current, v])

  const excluded = useMemo(() => new Set(project.excluded), [project.excluded])

  return (
    <div ref={scrollRef} onScroll={onScroll} className="scroll-thin size-full overflow-auto">
      <div style={{ height: v.getTotalSize(), position: 'relative', minWidth: pageW + 48 }}>
        {v.getVirtualItems().map((it) => {
          const i = it.index
          return (
            <div key={it.key} className="absolute inset-x-0 flex justify-center" style={{ top: it.start }}>
              <PageCard
                book={book}
                page={book.pages[i]}
                w={sizes[i].w}
                h={sizes[i].h}
                recipe={pageRecipe(shown, i)}
                draft={!!live}
                crop={pageCrop(project, i, book.pages[i])}
                current={i === current}
                printed={!excluded.has(i)}
                ownEdits={hasOverride(project, i)}
                showOriginal={compare && i === current}
                split={split && i === current}
                onSelect={setCurrent}
                onTogglePrint={toggleSelected}
              />
            </div>
          )
        })}
      </div>
    </div>
  )
}

interface CardProps {
  book: BookMeta
  page: PageMeta
  w: number
  h: number
  recipe: Recipe
  crop: Crop | null
  current: boolean
  printed: boolean
  ownEdits: boolean
  showOriginal: boolean
  split: boolean
  draft: boolean
  onSelect: (i: number) => void
  onTogglePrint: (i: number) => void
}

const PageCard = memo(function PageCard({ book, page, w, h, recipe, crop, current, printed, ownEdits, showOriginal, split, draft, onSelect, onTogglePrint }: CardProps) {
  const i = page.index
  const url = api.previewUrl(book, i, renderParam(recipe, crop), draft)
  const originalUrl = api.previewUrl(book, i, renderParam(DEFAULT_RECIPE, crop))
  const original = useImageSrc(showOriginal || split ? originalUrl : null)
  const { src, loading, error } = usePreview(url, `${book.id}:${i}`)
  const [splitPos, setSplitPos] = useState(50)
  const box = useRef<HTMLDivElement>(null)
  const dragging = useRef(false)
  const move = (x: number) => {
    const r = box.current?.getBoundingClientRect()
    if (r) setSplitPos(Math.max(0, Math.min(100, ((x - r.left) / r.width) * 100)))
  }

  return (
    <div style={{ width: w }}>
      <div className="flex items-center gap-2 text-[11.5px]" style={{ height: HEADER }}>
        <span className={clsx('tabular', current ? 'font-semibold text-text' : 'text-faint')}>Page {i + 1}</span>
        {ownEdits && <span className="rounded-full bg-warn/15 px-1.5 py-px text-[10.5px] font-medium text-warn">Own edits</span>}
        {loading && <Spinner className="size-3 text-faint" />}
        {/* phones: a plain checkbox right on the page (no need to open the page list) */}
        <button
          type="button"
          role="checkbox"
          aria-checked={printed}
          aria-label={`Print page ${i + 1}`}
          onClick={() => onTogglePrint(i)}
          className="-my-1.5 ml-auto flex h-9 items-center gap-2 pl-2 md:hidden"
        >
          <span className={clsx('text-[12px] font-medium', printed ? 'text-muted' : 'text-warn')}>{printed ? 'Print' : 'Not printed'}</span>
          <span className={clsx('flex size-[22px] items-center justify-center rounded-[5px] transition-colors',
            printed ? 'bg-accent text-white' : 'text-transparent ring-[1.5px] ring-warn')}>
            <Check className="size-3.5" strokeWidth={3} />
          </span>
        </button>
        <button
          type="button"
          onClick={() => onTogglePrint(i)}
          aria-pressed={printed}
          title={printed ? 'This page will be printed. Click to skip it.' : 'This page is skipped. Click to print it.'}
          className={clsx('ml-auto hidden h-6 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium ring-1 transition-colors md:flex',
            printed ? 'text-muted ring-line hover:text-text hover:ring-line-strong' : 'bg-warn/15 text-warn ring-warn/40 hover:bg-warn/25')}
        >
          {printed ? <><Check className="size-3" strokeWidth={3} /> Printed</> : <><EyeOff className="size-3" /> Skipped</>}
        </button>
      </div>
      <div
        ref={box}
        onClick={() => onSelect(i)}
        onPointerMove={(e) => dragging.current && move(e.clientX)}
        onPointerUp={() => { dragging.current = false }}
        className={clsx('relative overflow-hidden bg-white transition-shadow duration-150 select-none',
          current ? 'shadow-[0_0_0_2px_var(--accent),0_8px_30px_rgba(0,0,0,.3)]' : 'shadow-[0_1px_3px_rgba(0,0,0,.25),0_8px_24px_rgba(0,0,0,.18)]')}
        style={{ width: w, height: h }}
      >
        {error && !src ? (
          <div className="flex size-full flex-col items-center justify-center gap-1 text-[12px] text-black/50">
            <AlertCircle className="size-5" /> Couldn’t render this page
          </div>
        ) : !src ? (
          <div className="skeleton size-full" />
        ) : (
          <img src={src} alt={`Page ${i + 1}`} draggable={false} className="size-full object-fill" />
        )}
        {(showOriginal || split) && original && (
          <img src={original} alt="" draggable={false} className="absolute inset-0 size-full object-fill"
            style={split && !showOriginal ? { clipPath: `inset(0 ${100 - splitPos}% 0 0)` } : undefined} />
        )}
        {showOriginal && (
          <span className="absolute top-2 left-1/2 -translate-x-1/2 rounded-full bg-black/70 px-2.5 py-0.5 text-[11px] font-medium text-white">Original</span>
        )}
        {split && !showOriginal && (
          <div
            className="absolute inset-y-0 z-10 flex w-6 -translate-x-1/2 cursor-ew-resize touch-none justify-center"
            style={{ left: `${splitPos}%` }}
            onPointerDown={(e) => { e.stopPropagation(); dragging.current = true; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId) }}
            onPointerMove={(e) => dragging.current && move(e.clientX)}
          >
            <div className="h-full w-[2px] bg-white shadow-[0_0_4px_rgba(0,0,0,.5)]" />
            <div className="absolute top-1/2 flex size-7 -translate-y-1/2 items-center justify-center rounded-full bg-white text-black shadow-lg">
              <Columns2 className="size-3.5" />
            </div>
            <span className="absolute top-2 right-4 rounded bg-black/60 px-1.5 text-[10px] text-white">Before</span>
            <span className="absolute top-2 left-4 rounded bg-black/60 px-1.5 text-[10px] text-white">After</span>
          </div>
        )}
      </div>
    </div>
  )
})
