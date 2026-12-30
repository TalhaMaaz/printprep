import clsx from 'clsx'
import { RotateCcw } from 'lucide-react'
import { fitAspect, fractionAspect } from '../lib/crop'
import { IDENTITY_CROP, isIdentityCrop } from '../lib/edits'
import { ASPECTS, useStore, type AspectKey } from '../store'
import { ScopeSwitch } from './ControlPanel'
import { Slider } from './Slider'
import { Button } from './ui'

export function CropPanel() {
  const book = useStore((s) => s.book)!
  const current = useStore((s) => s.current)
  const draft = useStore((s) => s.cropDraft)
  const aspect = useStore((s) => s.cropAspect)
  const scope = useStore((s) => s.scope)
  const setDraft = useStore((s) => s.setCropDraft)
  const setAspect = useStore((s) => s.setCropAspect)
  const apply = useStore((s) => s.applyCropDraft)
  const setView = useStore((s) => s.setView)
  const page = book.pages[current]
  const pageAspect = page.width / page.height

  const pick = (k: AspectKey) => {
    setAspect(k)
    const a = ASPECTS.find((x) => x.key === k)!
    // a paper shape is remembered with the crop, so pages of other sizes get the same shape;
    // Free and Original need nothing (Original = each page's own shape)
    const ratio = typeof a.ratio === 'number' ? a.ratio : null
    if (a.ratio === null) { setDraft({ ...draft, ratio }); return }
    const paper = a.ratio === 'page' ? pageAspect : a.ratio
    setDraft({ ...fitAspect(draft, fractionAspect(paper, pageAspect)), ratio })
  }

  const wMm = (page.width * draft.w * 25.4) / 72
  const hMm = (page.height * draft.h * 25.4) / 72

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="scroll-thin min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-4 py-4">
        <div className="space-y-2">
          <Label>Apply to</Label>
          <ScopeSwitch />
          <p className="text-[11.5px] leading-snug text-muted">
            {scope === 'book'
              ? 'One crop for every page. Digital pages are cropped losslessly.'
              : `Only page ${current + 1}. Overrides the book crop for this page.`}
          </p>
        </div>

        <div className="space-y-2">
          <Label>Aspect ratio</Label>
          <div className="grid grid-cols-4 gap-1.5">
            {ASPECTS.map((a) => (
              <button key={a.key} type="button" onClick={() => pick(a.key)}
                className={clsx('h-7 rounded-md text-[12px] font-medium ring-1 transition-colors',
                  aspect === a.key ? 'bg-accent-soft text-accent ring-accent/40' : 'text-muted ring-line hover:text-text hover:ring-line-strong')}>
                {a.label}
              </button>
            ))}
          </div>
        </div>

        <Slider label="Straighten" unit="°" min={-15} max={15} step={0.1} value={draft.angle}
          hint="Rotate to level the page (applied on top of auto-deskew)"
          onChange={(angle) => setDraft({ ...draft, angle })} />

        <div className="tabular rounded-lg bg-sunken px-3 py-2 text-[11.5px] text-muted">
          Result: {wMm.toFixed(0)} × {hMm.toFixed(0)} mm
          {!isIdentityCrop(draft) && <> · {Math.round(draft.w * 100)}% × {Math.round(draft.h * 100)}% of page</>}
        </div>
        <button type="button" onClick={() => { setDraft(IDENTITY_CROP); setAspect('free') }}
          disabled={isIdentityCrop(draft)}
          className="flex items-center gap-1.5 text-[12px] text-muted hover:text-text disabled:opacity-35">
          <RotateCcw className="size-3.5" /> Reset crop
        </button>
      </div>
      <div className="flex gap-2 border-t border-line p-3">
        <Button className="flex-1" onClick={() => setView('edit')}>Cancel</Button>
        <Button variant="primary" className="flex-[2]" onClick={apply}>Apply crop</Button>
      </div>
    </div>
  )
}

function Label({ children }: { children: React.ReactNode }) {
  return <div className="text-[11px] font-semibold tracking-[0.06em] text-muted uppercase">{children}</div>
}
