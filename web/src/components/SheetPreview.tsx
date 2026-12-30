import clsx from 'clsx'
import { useImageSrc } from '../hooks/useImageSrc'
import { FileText, X } from 'lucide-react'
import { useMemo } from 'react'
import { useDebounced } from '../hooks/usePreview'
import { api } from '../lib/api'
import { layout as computeLayout, resolveBlanks } from '../lib/impose'
import { renderParam } from '../lib/recipe'
import { pageCrop, pageRecipe, useStore } from '../store'

/** Live preview of printed sheets (front/back), using the engine's layout. */
export function SheetPreview() {
  const book = useStore((s) => s.book)!
  const project = useStore((s) => s.project)!
  // thumbnails only need to follow edits once sliders settle; layout follows instantly
  const thumbProject = useDebounced(project, 300)
  const setCurrent = useStore((s) => s.setCurrent)
  const setView = useStore((s) => s.setView)
  const toggleSelected = useStore((s) => s.toggleSelected)
  const notify = useStore((s) => s.notify)

  const selected = useMemo(() => {
    const ex = new Set(project.excluded)
    return book.pages.map((p) => p.index).filter((i) => !ex.has(i))
  }, [book.pages, project.excluded])

  // same math as the export engine (lib/impose.ts mirrors impose.py, tested for parity)
  const layout = useMemo(() => {
    const sizes = selected.map((i): [number, number] => {
      const pg = book.pages[i]
      const c = pageCrop(project, i, pg)
      return [pg.width * (c?.w ?? 1), pg.height * (c?.h ?? 1)]
    })
    const imp = { ...project.imposition, blanks: resolveBlanks(project.imposition.blanks, selected, book.pages.length) }
    const lay = computeLayout(sizes, imp)
    for (const side of lay.sides) for (const slot of side.slots) if (slot.page !== null) slot.page = selected[slot.page]
    return lay
  }, [book.pages, project, selected])

  const imp = project.imposition
  if (imp.mode === 'none') {
    return (
      <Center>
        <FileText className="size-6 text-faint" />
        <div className="text-[13px] text-text">Single pages</div>
        <div className="max-w-xs text-center text-[12px] text-muted">
          {selected.length} page{selected.length === 1 ? '' : 's'} print one per sheet. Choose 2-up or Booklet to see sheet layouts here.
        </div>
      </Center>
    )
  }
  if (!layout.sides.length) return <Center>No pages selected</Center>

  // group sides into sheets: booklet = [front, back]; 2-up = one side per sheet
  const sheets: (typeof layout.sides)[] = []
  for (const s of layout.sides) {
    if (imp.mode === 'booklet' && s.side === 'back') sheets[sheets.length - 1].push(s)
    else sheets.push([s])
  }
  const [W, H] = layout.sheet!

  return (
    <div className="scroll-thin size-full overflow-y-auto">
      <div className="mx-auto max-w-4xl space-y-8 px-6 pt-16 pb-10">
        <div className="text-center text-[12px] text-muted">
          {imp.mode === 'booklet'
            ? <>Print double-sided, flip on the <b className="text-text">{imp.duplex} edge</b>, then fold the stack in half.</>
            : 'Print single-sided.'}
          {layout.padded > layout.pages && <> {layout.padded - layout.pages} blank page{layout.padded - layout.pages === 1 ? '' : 's'} added {imp.mode === 'booklet' && resolveBlanks(imp.blanks, selected, book.pages.length) === 'before_last' ? 'just before the last page' : 'at the end'}.</>}
        </div>
        {sheets.map((sides, k) => (
          <div key={k} className="space-y-2">
            <div className="text-[11px] font-semibold tracking-[0.06em] text-muted uppercase">Sheet {k + 1}</div>
            <div className={clsx('grid gap-5', sides.length === 2 && 'sm:grid-cols-2')}>
              {sides.map((side) => (
                <div key={side.side} className="space-y-1.5">
                  <div style={{ aspectRatio: `${W} / ${H}` }} className="relative w-full overflow-hidden bg-white shadow-[0_1px_3px_rgba(0,0,0,.2),0_8px_24px_rgba(0,0,0,.18)]">
                    {imp.mode === 'booklet' && (
                      <div className={clsx('absolute border-dashed border-black/15',
                        imp.orientation === 'landscape' ? 'inset-y-0 left-1/2 border-l' : 'inset-x-0 top-1/2 border-t')} />
                    )}
                    {side.slots.map((slot, j) => {
                      const [x0, y0, x1, y1] = slot.rect
                      const style = { left: `${(x0 / W) * 100}%`, top: `${(y0 / H) * 100}%`, width: `${((x1 - x0) / W) * 100}%`, height: `${((y1 - y0) / H) * 100}%` }
                      if (slot.page === null) {
                        return <div key={`blank-${j}`} style={style} className="absolute flex items-center justify-center text-[11px] text-black/25">blank</div>
                      }
                      const i = slot.page
                      return (
                        <div key={`p${i}`} style={style} className="group absolute">
                          <button type="button" title={`Page ${i + 1}: click to edit`}
                            onClick={() => { setCurrent(i); setView('edit') }}
                            className="size-full outline-none">
                            <Thumb url={api.thumbUrl(book, i, renderParam(pageRecipe(thumbProject, i), pageCrop(thumbProject, i, book.pages[i])))}
                              className={clsx('size-full object-fill ring-1 ring-black/5 transition-[filter] group-hover:brightness-95', slot.rotate === 180 && 'rotate-180')} />
                          </button>
                          <span className={clsx('pointer-events-none absolute bottom-1 rounded bg-black/55 px-1 text-[10px] font-medium text-white tabular',
                            slot.rotate === 180 ? 'top-1 bottom-auto left-1 rotate-180' : 'right-1')}>{i + 1}</span>
                          <button type="button" aria-label={`Don’t print page ${i + 1}`} title={`Don’t print page ${i + 1}`}
                            onClick={() => { toggleSelected(i); notify(`Page ${i + 1} won’t be printed (Ctrl+Z to undo)`) }}
                            className="absolute top-1 right-1 z-30 flex size-6 items-center justify-center rounded-full bg-black/60 text-white opacity-80 shadow transition hover:bg-danger hover:opacity-100 sm:opacity-0 sm:group-hover:opacity-100">
                            <X className="size-3.5" strokeWidth={2.5} />
                          </button>
                        </div>
                      )
                    })}
                  </div>
                  <div className="text-center text-[11px] text-faint">{side.side === 'front' ? 'Front' : 'Back'}</div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}


function Center({ children }: { children: React.ReactNode }) {
  return <div className="flex size-full flex-col items-center justify-center gap-2 text-[12.5px] text-muted">{children}</div>
}

/** a page thumbnail on a sheet (made on the device in the in-browser build) */
function Thumb({ url, className }: { url: string; className: string }) {
  const src = useImageSrc(url)
  return src ? <img src={src} alt="" draggable={false} className={className} /> : <div className={clsx(className, 'bg-white')} />
}
