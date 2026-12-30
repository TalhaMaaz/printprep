import clsx from 'clsx'
import { RotateCcw, Sparkles } from 'lucide-react'
import { bookRecipe } from '../lib/edits'
import { DEFAULT_RECIPE, SECTIONS, isDefault, type Recipe } from '../lib/recipe'
import { hasOverride, pageRecipe, useStore, type ViewMode } from '../store'
import { CropPanel } from './CropPanel'
import { LayoutPanel } from './LayoutPanel'
import { CopyPaste } from './PasteMenu'
import { PresetMenu } from './PresetMenu'
import { Slider } from './Slider'
import { Segmented, Switch } from './ui'

export function ControlPanel() {
  const view = useStore((s) => s.view)
  const setView = useStore((s) => s.setView)
  const tab = view === 'edit' ? 'adjust' : view === 'crop' ? 'crop' : 'layout'
  const toView: Record<string, ViewMode> = { adjust: 'edit', crop: 'crop', layout: 'sheets' }

  return (
    <div className="flex h-full flex-col">
      <div className="border-b border-line px-3 py-2.5">
        <Segmented
          className="w-full"
          value={tab}
          onChange={(t) => setView(toView[t])}
          options={[
            { value: 'adjust', label: 'Adjust' },
            { value: 'crop', label: 'Crop' },
            { value: 'layout', label: 'Print layout' },
          ]}
        />
      </div>
      {tab === 'adjust' && <AdjustPanel />}
      {tab === 'crop' && <CropPanel />}
      {tab === 'layout' && <LayoutPanel />}
    </div>
  )
}

export function ScopeSwitch() {
  const scope = useStore((s) => s.scope)
  const setScope = useStore((s) => s.setScope)
  const current = useStore((s) => s.current)
  return (
    <Segmented
      size="sm"
      className="w-full"
      value={scope}
      onChange={setScope}
      options={[
        { value: 'book', label: 'All pages', title: 'Edits apply to the whole book' },
        { value: 'page', label: `Only page ${current + 1}`, title: 'Edits apply to this page only (on top of the book’s edits)' },
      ]}
    />
  )
}

function AdjustPanel() {
  const project = useStore((s) => s.project)!
  const current = useStore((s) => s.current)
  const scope = useStore((s) => s.scope)
  const setValue = useStore((s) => s.setRecipeValue)
  const resetSection = useStore((s) => s.resetSection)

  // In page scope sliders show this page's effective values and "default"
  // means the book's value; in book scope, the book recipe vs factory default.
  const recipe = scope === 'page' ? pageRecipe(project, current) : bookRecipe(project)
  const base: Recipe = scope === 'page' ? bookRecipe(project) : DEFAULT_RECIPE
  const pageHasOwn = hasOverride(project, current)
  const nothingToReset = scope === 'page' ? !project.pages[String(current)]?.override : isDefault(recipe)

  return (
    <>
      <div className="space-y-2 border-b border-line px-3 py-2.5">
        <ScopeSwitch />
        {scope === 'page' ? (
          <p className="px-0.5 text-[11.5px] leading-snug text-muted">
            Changes here apply only to page {current + 1}, on top of the book’s edits.
          </p>
        ) : pageHasOwn ? (
          <p className="px-0.5 text-[11.5px] leading-snug text-warn">Page {current + 1} has its own edits too.</p>
        ) : null}
        <div className="flex items-center gap-1">
          <PresetMenu />
          <button type="button" onClick={() => resetSection('all')} disabled={nothingToReset}
            className="flex h-8 items-center gap-1 rounded-lg px-2 text-[12px] font-medium text-muted transition-colors hover:bg-sunken hover:text-text disabled:opacity-30"
            title={scope === 'page' ? 'Remove this page’s own edits' : 'Reset all edits'}>
            <RotateCcw className="size-3.5" />
          </button>
        </div>
        <CopyPaste />
      </div>

      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-8">
        <Row label="Auto-enhance" icon={<Sparkles className="size-3.5" />}>
          <Switch label="Auto-enhance" checked={recipe.auto_enhance} onChange={(v) => setValue(['auto_enhance'], v)} />
        </Row>

        {SECTIONS.map((sec) => (
          // one flat list: each setting's own name is enough, groups are only spaced apart
          <div key={sec.key} className="space-y-3.5 border-t border-line py-4">
            {sec.sliders.map((d) => (
              <Slider
                key={d.key}
                label={d.label}
                hint={d.hint}
                min={d.min}
                max={d.max}
                value={(recipe[sec.key] as Record<string, number>)[d.key]}
                defaultValue={(base[sec.key] as Record<string, number>)[d.key]}
                onChange={(v) => setValue([sec.key, d.key], v)}
              />
            ))}
            {sec.key === 'color' && (
              <Row label="Grayscale" compact>
                <Switch label="Grayscale" checked={recipe.color.grayscale} onChange={(v) => setValue(['color', 'grayscale'], v)} />
              </Row>
            )}
            {sec.key === 'print' && <PrintExtras recipe={recipe} setValue={setValue} />}
          </div>
        ))}
      </div>
    </>
  )
}

export function PrintExtras({ recipe, setValue }: { recipe: Recipe; setValue: (p: string[], v: unknown) => void }) {
  const deskew = typeof recipe.print.deskew === 'string' ? recipe.print.deskew : 'off'
  const th = recipe.print.threshold
  return (
    <>
      <Row label="Straighten (deskew)" compact>
        <Segmented size="sm" value={deskew as 'off' | 'auto'} onChange={(v) => setValue(['print', 'deskew'], v)}
          options={[{ value: 'off', label: 'Off' }, { value: 'auto', label: 'Auto' }]} />
      </Row>
      <Row label="Black & white" compact>
        <Switch label="Black and white threshold" checked={th.enabled} onChange={(v) => setValue(['print', 'threshold', 'enabled'], v)} />
      </Row>
      {th.enabled && (
        <div className="anim-fade space-y-3.5 rounded-lg bg-sunken/60 p-3">
          <Slider label="Neighbourhood" hint="Area used to decide black vs white (larger = smoother)"
            min={3} max={151} defaultValue={31} value={th.block} onChange={(v) => setValue(['print', 'threshold', 'block'], v)} />
          <Slider label="Sensitivity" hint="Higher keeps only darker ink"
            min={-50} max={50} defaultValue={10} value={th.offset} onChange={(v) => setValue(['print', 'threshold', 'offset'], v)} />
        </div>
      )}
    </>
  )
}

export function Row({ label, icon, compact, children }: { label: string; icon?: React.ReactNode; compact?: boolean; children: React.ReactNode }) {
  return (
    <div className={clsx('flex items-center justify-between gap-3', compact ? 'py-0.5' : 'py-3')}>
      <span className="flex items-center gap-1.5 text-[12.5px] text-muted">{icon}{label}</span>
      {children}
    </div>
  )
}
