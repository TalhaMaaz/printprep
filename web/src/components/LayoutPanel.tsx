import { AlertTriangle, Printer } from 'lucide-react'
import type { Imposition, Project } from '../lib/api'
import { resolveBlanks, sideShift } from '../lib/impose'
import { useStore } from '../store'
import { Row } from './ControlPanel'
import { Slider } from './Slider'
import { Button, Segmented, Switch } from './ui'

export const PRESET_DPI = { small: 150, balanced: 200, high: 300 } as const

export function LayoutPanel() {
  const project = useStore((s) => s.project)!
  const update = useStore((s) => s.updateProject)
  const setExportOpen = useStore((s) => s.setExportOpen)
  const imp = project.imposition
  const comp = project.compression
  const setImp = (patch: Partial<Imposition>) => update((p) => ({ ...p, imposition: { ...p.imposition, ...patch } }))
  const setComp = (patch: Partial<Project['compression']>) => update((p) => ({ ...p, compression: { ...p.compression, ...patch } }))
  const selected = project.source.pages - project.excluded.length
  const padded = imp.mode === 'booklet' ? Math.ceil(selected / 4) * 4 : selected
  const sheets = imp.mode === 'booklet' ? padded / 4 : imp.mode === '2up' ? Math.ceil(selected / 2) : selected
  const defaultDpi = comp.preset === 'none' ? null : PRESET_DPI[comp.preset]

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="scroll-thin min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-4 py-4">
        <Group title="Layout">
          <Segmented className="w-full" value={imp.mode} onChange={(mode) => setImp({ mode })}
            options={[{ value: 'none', label: 'Single' }, { value: '2up', label: '2-up' }, { value: 'booklet', label: 'Booklet' }]} />
          <SpreadWarning />
          <p className="text-[11.5px] leading-snug text-muted">
            {imp.mode === 'booklet' && 'Fold the stack in half and staple the spine. Pages are reordered automatically.'}
            {imp.mode === '2up' && 'Two pages side by side per sheet, in reading order.'}
            {imp.mode === 'none' && 'Each page prints on its own sheet, as-is.'}
          </p>
        </Group>

        {imp.mode !== 'none' && (
          <>
            <Group title="Paper">
              <Segmented className="w-full" size="sm" value={imp.paper} onChange={(paper) => setImp({ paper })}
                options={[{ value: 'A4', label: 'A4' }, { value: 'Letter', label: 'Letter' }, { value: 'A3', label: 'A3' }, { value: 'custom', label: 'Custom' }]} />
              {imp.paper === 'custom' && (
                <div className="flex items-center gap-2 text-[12px] text-muted">
                  <MmInput value={imp.custom_w_mm} onChange={(v) => setImp({ custom_w_mm: v })} label="Width" />
                  ×
                  <MmInput value={imp.custom_h_mm} onChange={(v) => setImp({ custom_h_mm: v })} label="Height" />
                  mm
                </div>
              )}
              <Row label="Orientation" compact>
                <Segmented size="sm" value={imp.orientation} onChange={(orientation) => setImp({ orientation })}
                  options={[{ value: 'landscape', label: 'Landscape' }, { value: 'portrait', label: 'Portrait' }]} />
              </Row>
              {imp.mode === 'booklet' && (
                <Row label="Printer flips on" compact>
                  <Segmented size="sm" value={imp.duplex} onChange={(duplex) => setImp({ duplex })}
                    options={[{ value: 'short', label: 'Short edge' }, { value: 'long', label: 'Long edge' }]} />
                </Row>
              )}
              {imp.mode === 'booklet' && padded > selected && <BlankPlacement blankCount={padded - selected} />}
            </Group>

            <Group title="Margins">
              <Slider label="Outer margin" unit=" mm" min={0} max={30} step={0.5} defaultValue={5} value={imp.outer_mm}
                onChange={(v) => setImp({ outer_mm: v })} />
              <Slider label={imp.mode === 'booklet' ? 'Gutter (spine) margin' : 'Gap between pages'} unit=" mm" min={0} max={40} step={0.5}
                defaultValue={8} value={imp.gutter_mm} onChange={(v) => setImp({ gutter_mm: v })} />
              <Row label="Page size" compact>
                <Segmented size="sm" value={imp.fit} onChange={(fit) => setImp({ fit })}
                  options={[{ value: 'scale', label: 'Fit to sheet' }, { value: 'original', label: 'Original' }]} />
              </Row>
              <Row label="Crop marks" compact>
                <Switch label="Crop marks" checked={imp.crop_marks} onChange={(crop_marks) => setImp({ crop_marks })} />
              </Row>
            </Group>

          </>
        )}

        <Group title="Compression">
          <Segmented className="w-full" size="sm" value={comp.preset} onChange={(preset) => setComp({ preset, dpi: null })}
            options={[{ value: 'none', label: 'None' }, { value: 'small', label: 'Small' }, { value: 'balanced', label: 'Balanced' }, { value: 'high', label: 'High' }]} />
          {defaultDpi && (
            <Slider label="Image resolution" unit=" dpi" min={100} max={600} step={10} defaultValue={defaultDpi}
              value={comp.dpi ?? defaultDpi} onChange={(v) => setComp({ dpi: v === defaultDpi ? null : v })}
              hint="Images above this resolution (as printed) are downsampled" />
          )}
        </Group>
      </div>
      <div className="border-t border-line p-3">
        <div className="mb-2 text-center text-[11.5px] text-muted">
          {selected} page{selected === 1 ? '' : 's'} → {sheets} {imp.mode === 'none' ? 'page' : 'sheet'}{sheets === 1 ? '' : 's'}
          {imp.mode === 'booklet' && ' (double-sided)'}
          {padded > selected && ` · ${padded - selected} blank added`}
        </div>
        <Button variant="primary" className="h-9 w-full" onClick={() => setExportOpen(true)} disabled={!selected}>
          <Printer className="size-4" /> Export…
        </Button>
      </div>
    </div>
  )
}

/** Where the booklet's padding blanks go. Auto keeps a back cover on the outside. */
function BlankPlacement({ blankCount }: { blankCount: number }) {
  const book = useStore((s) => s.book)!
  const project = useStore((s) => s.project)!
  const update = useStore((s) => s.updateProject)
  const ex = new Set(project.excluded)
  const selected = book.pages.map((p) => p.index).filter((i) => !ex.has(i))
  const mode = project.imposition.blanks ?? 'auto'
  const resolved = resolveBlanks(mode, selected, book.pages.length)
  const last = selected[selected.length - 1] + 1
  const n = book.pages.length
  const where = resolved === 'before_last'
    ? `just before page ${last}${last === n ? ' (the back cover), so it stays on the outside of the booklet' : ''}`
    : `after page ${last}, at the end`
  return (
    <div className="space-y-1.5">
      <div className="text-[12.5px] text-muted">{blankCount} blank page{blankCount === 1 ? '' : 's'} needed (pages must be a multiple of 4)</div>
      <Segmented className="w-full" size="sm" value={mode}
        onChange={(blanks) => update((p) => ({ ...p, imposition: { ...p.imposition, blanks } }))}
        options={[{ value: 'auto', label: 'Auto' }, { value: 'end', label: 'At the end' }, { value: 'before_last', label: 'Before last page' }]} />
      <p className="text-[11.5px] leading-snug text-muted">
        {mode === 'auto' && <><b className="text-text">Auto:</b> </>}Added {where}.
      </p>
    </div>
  )
}

/** Warns when removing pages moves later pages to the other side (splits double-page pictures). */
function SpreadWarning() {
  const book = useStore((s) => s.book)!
  const project = useStore((s) => s.project)!
  const ex = new Set(project.excluded)
  const selected = book.pages.map((p) => p.index).filter((i) => !ex.has(i))
  const shift = sideShift(selected, project.imposition, book.pages.length)
  if (!shift) return null
  return (
    <div className="flex gap-2 rounded-lg bg-warn/12 px-3 py-2.5 text-[11.5px] leading-snug text-text ring-1 ring-warn/30">
      <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warn" />
      <div>
        <b>Pages {shift.from === shift.to ? shift.from : `${shift.from}–${shift.to}`}</b> will be on the opposite side compared to the
        original book (left ↔ right). Double-page pictures there will be split across a page turn.
        <span className="text-muted"> Removing an even number of pages before page {shift.from} keeps them together.</span>
      </div>
    </div>
  )
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2.5">
      <div className="text-[11px] font-semibold tracking-[0.06em] text-muted uppercase">{title}</div>
      {children}
    </section>
  )
}

function MmInput({ value, onChange, label }: { value: number; onChange: (v: number) => void; label: string }) {
  return (
    <input aria-label={label} inputMode="decimal" defaultValue={value}
      onBlur={(e) => { const n = Number(e.target.value); if (n > 10 && n < 2000) onChange(n); else e.target.value = String(value) }}
      onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
      className="tabular h-7 w-16 rounded-md bg-sunken px-2 text-right text-text ring-1 ring-line outline-none focus:ring-accent" />
  )
}
