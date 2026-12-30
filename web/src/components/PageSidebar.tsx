import { useVirtualizer } from '@tanstack/react-virtual'
import clsx from 'clsx'
import { Check } from 'lucide-react'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useImageSrc } from '../hooks/useImageSrc'
import { useDebounced } from '../hooks/usePreview'
import { api, type BookMeta, type PageMeta, type Project } from '../lib/api'
import { renderParam } from '../lib/recipe'
import { hasOverride, pageCrop, pageRecipe, useStore } from '../store'

const PAD = 16
const LABEL = 26
const GAP = 14

/** Document-viewer style page list: one column of large thumbnails. */
export function PageSidebar() {
  const book = useStore((s) => s.book)!
  const project = useStore((s) => s.project)!
  const current = useStore((s) => s.current)
  const setCurrent = useStore((s) => s.setCurrent)
  const toggleSelected = useStore((s) => s.toggleSelected)
  const selectAll = useStore((s) => s.selectAll)
  const selectNone = useStore((s) => s.selectNone)
  const thumbProject = useDebounced(project, 450) // follow edits once sliders settle

  const scrollRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(200)
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const thumbW = Math.max(80, width - PAD * 2)

  const heights = useMemo(() => book.pages.map((p) => {
    const c = pageCrop(thumbProject, p.index, p)
    const aspect = (p.width * (c?.w ?? 1)) / (p.height * (c?.h ?? 1))
    return Math.round(thumbW / aspect) + LABEL + GAP
  }), [book.pages, thumbProject, thumbW])

  const v = useVirtualizer({
    count: book.pages.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => heights[i],
    overscan: 4,
    paddingStart: PAD,
    paddingEnd: PAD,
  })
  useEffect(() => { v.measure() }, [heights, v])
  useEffect(() => { v.scrollToIndex(current, { align: 'auto' }) }, [current, v])

  const excluded = useMemo(() => new Set(project.excluded), [project.excluded])
  const printing = book.pages.length - excluded.size

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between border-b border-line px-3 py-2.5">
        <span className="tabular text-[12px] text-muted" title="Pages that will be printed">
          <span className="font-medium text-text">{printing}</span> of {book.pages.length} pages
        </span>
        <div className="flex gap-0.5">
          <button type="button" onClick={selectAll} className="rounded-md px-2 py-1 text-[12px] text-muted hover:bg-sunken hover:text-text">All</button>
          <button type="button" onClick={selectNone} className="rounded-md px-2 py-1 text-[12px] text-muted hover:bg-sunken hover:text-text">None</button>
        </div>
      </div>
      <div ref={scrollRef} className="scroll-thin flex-1 overflow-y-auto" role="listbox" aria-label="Pages">
        <div style={{ height: v.getTotalSize(), position: 'relative' }}>
          {v.getVirtualItems().map((row) => (
            <div key={row.key} className="absolute left-0 w-full" style={{ top: row.start, paddingLeft: PAD, paddingRight: PAD }}>
              <Thumb
                book={book}
                page={book.pages[row.index]}
                width={thumbW}
                height={heights[row.index] - LABEL - GAP}
                project={thumbProject}
                active={row.index === current}
                included={!excluded.has(row.index)}
                override={hasOverride(project, row.index)}
                onSelect={setCurrent}
                onToggle={toggleSelected}
              />
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

interface ThumbProps {
  book: BookMeta
  page: PageMeta
  width: number
  height: number
  project: Project
  active: boolean
  included: boolean
  override: boolean
  onSelect: (i: number) => void
  onToggle: (i: number) => void
}

const Thumb = memo(function Thumb({ book, page, width, height, project, active, included, override, onSelect, onToggle }: ThumbProps) {
  const i = page.index
  const url = api.thumbUrl(book, i, renderParam(pageRecipe(project, i), pageCrop(project, i, page)))
  const [loaded, setLoaded] = useState<string | null>(null)
  const src = useImageSrc(url)

  return (
    <div>
      <div
        role="option"
        aria-selected={active}
        aria-label={`Page ${i + 1}`}
        onClick={() => onSelect(i)}
        className={clsx(
          'relative overflow-hidden rounded-[4px] bg-white transition-shadow duration-150',
          active ? 'ring-[2.5px] ring-accent ring-offset-2 ring-offset-panel' : 'ring-1 ring-line hover:ring-line-strong',
        )}
        style={{ width, height }}
      >
        {loaded !== url && <div className="skeleton absolute inset-0" />}
        {src && <img src={src} alt="" draggable={false} decoding="async" onLoad={() => setLoaded(url)}
          className={clsx('size-full object-fill transition-opacity duration-200', loaded === url ? 'opacity-100' : 'opacity-0')} />}
        {!included && (
          <span className="absolute inset-x-0 bottom-0 bg-black/60 py-0.5 text-center text-[10.5px] font-medium text-white">Not printed</span>
        )}
      </div>
      <div className="flex h-[26px] items-center justify-between">
        <button
          type="button"
          aria-label={included ? `Don’t print page ${i + 1}` : `Print page ${i + 1}`}
          title={included ? 'Will be printed (click to skip)' : 'Skipped (click to print)'}
          onClick={() => onToggle(i)}
          className="group/cb -m-1.5 flex size-[30px] items-center justify-center rounded-md"
        >
          <span className={clsx('flex size-[18px] items-center justify-center rounded-[4px] transition-colors',
            included ? 'bg-accent text-white' : 'text-transparent ring-1 ring-line-strong group-hover/cb:ring-muted')}>
            <Check className="size-3" strokeWidth={3} />
          </span>
        </button>
        <span className={clsx('tabular text-[11.5px]', active ? 'font-semibold text-text' : 'text-muted')}>{i + 1}</span>
        <span className="flex w-4 justify-end">
          {override && <span title="This page has its own edits" className="size-2 rounded-full bg-warn" />}
        </span>
      </div>
    </div>
  )
})
