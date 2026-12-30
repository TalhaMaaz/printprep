import clsx from 'clsx'
import { Check, ChevronDown, Download, Pencil, Plus, Trash2, Upload, Wand2 } from 'lucide-react'
import { useRef, useState } from 'react'
import { api, type Preset } from '../lib/api'
import { DEFAULT_RECIPE, deepMerge, diff, isDefault, type Recipe } from '../lib/recipe'
import { pageRecipe, useStore } from '../store'
import { MenuItem, MenuLabel, MenuSep, Popover } from './ui'

function download(name: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `${name.replace(/[^\w\- ]+/g, '_') || 'preset'}.printprep.json`
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

const sameRecipe = (a: Recipe, b: Recipe) => Object.keys(diff(deepMerge(DEFAULT_RECIPE, a), deepMerge(DEFAULT_RECIPE, b))).length === 0

export function PresetMenu() {
  const project = useStore((s) => s.project)!
  const current = useStore((s) => s.current)
  const presets = useStore((s) => s.presets)
  const applyPreset = useStore((s) => s.applyPreset)
  const loadPresets = useStore((s) => s.loadPresets)
  const notify = useStore((s) => s.notify)
  const [open, setOpen] = useState(false)
  const [naming, setNaming] = useState<null | { slug?: string; value: string }>(null)
  const [error, setError] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const recipe = pageRecipe(project, current)
  // which preset (if any) the current look equals
  const active = presets.find((p) => sameRecipe(p.recipe, recipe))
  const label = active ? active.name : isDefault(recipe) ? 'No preset' : 'Custom'

  const close = () => { setOpen(false); setNaming(null); setError(null) }

  const submitName = async () => {
    if (!naming) return
    const name = naming.value.trim()
    if (!name) return
    try {
      if (naming.slug) await api.renamePreset(naming.slug, name)
      else await api.createPreset(name, recipe)
      await loadPresets()
      notify(naming.slug ? `Renamed to “${name}”` : `Saved preset “${name}”`)
      setNaming(null)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const remove = async (p: Preset) => {
    await api.deletePreset(p.slug)
    await loadPresets()
    notify(`Deleted “${p.name}”`)
  }

  const importFile = async (f: File | undefined) => {
    if (!f) return
    try {
      const d = JSON.parse(await f.text())
      const name = d.name ?? f.name.replace(/(\.printprep)?\.json$/i, '')
      await api.createPreset(name, d.recipe ?? d)
      await loadPresets()
      notify(`Imported “${name}”`)
    } catch (e) {
      setError(`Couldn’t import: ${(e as Error).message}`)
    }
  }

  return (
    <div className="relative flex-1">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        className={clsx(
          'flex h-8 w-full items-center gap-2 rounded-lg bg-sunken pr-2 pl-2.5 text-left text-[12.5px] font-medium ring-1 ring-line transition-colors hover:ring-line-strong',
          open && 'ring-accent',
        )}
      >
        <Wand2 className="size-3.5 text-muted" />
        <span className="flex-1 truncate">{label}</span>
        <ChevronDown className="size-3.5 text-muted" />
      </button>
      <Popover open={open} onClose={close} align="start" className="w-[268px]">
        <MenuLabel>Presets</MenuLabel>
        <div className="scroll-thin max-h-64 overflow-y-auto">
          {presets.map((p) =>
            naming?.slug === p.slug ? (
              <NameInput key={p.slug} value={naming.value} onChange={(v) => setNaming({ ...naming, value: v })} onSubmit={submitName} onCancel={() => setNaming(null)} />
            ) : (
              <div key={p.slug} className="group/row relative">
                <MenuItem onClick={() => { applyPreset(p.slug); close() }} icon={active?.slug === p.slug ? <Check className="size-3.5" /> : null}>
                  {p.name}
                </MenuItem>
                {!p.builtin && (
                  <div className="absolute top-1/2 right-1.5 hidden -translate-y-1/2 gap-0.5 group-hover/row:flex">
                    <RowBtn label={`Rename ${p.name}`} onClick={() => setNaming({ slug: p.slug, value: p.name })}><Pencil className="size-3" /></RowBtn>
                    <RowBtn label={`Delete ${p.name}`} onClick={() => remove(p)}><Trash2 className="size-3" /></RowBtn>
                  </div>
                )}
              </div>
            ),
          )}
        </div>
        <MenuSep />
        {naming && !naming.slug ? (
          <NameInput value={naming.value} placeholder="Preset name" onChange={(v) => setNaming({ value: v })} onSubmit={submitName} onCancel={() => setNaming(null)} />
        ) : (
          <MenuItem icon={<Plus className="size-3.5" />} disabled={isDefault(recipe)} onClick={() => setNaming({ value: '' })}>
            Save current look as preset…
          </MenuItem>
        )}
        <MenuItem icon={<Upload className="size-3.5" />} onClick={() => fileRef.current?.click()}>Import preset…</MenuItem>
        <MenuItem icon={<Download className="size-3.5" />} disabled={isDefault(recipe)}
          onClick={() => { download(active?.name ?? 'My preset', { name: active?.name ?? 'My preset', recipe }); close() }}>
          Export current look
        </MenuItem>
        {error && <div className="px-2.5 py-1.5 text-[11.5px] text-danger">{error}</div>}
        <input ref={fileRef} type="file" accept=".json,application/json" className="hidden"
          onChange={(e) => { importFile(e.target.files?.[0]); e.target.value = '' }} />
      </Popover>
    </div>
  )
}

function RowBtn({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label}
      onClick={(e) => { e.stopPropagation(); onClick() }}
      className="flex size-6 items-center justify-center rounded-md bg-elevated text-muted ring-1 ring-line hover:text-text">
      {children}
    </button>
  )
}

function NameInput({ value, placeholder, onChange, onSubmit, onCancel }: {
  value: string; placeholder?: string; onChange: (v: string) => void; onSubmit: () => void; onCancel: () => void
}) {
  return (
    <form className="flex gap-1 p-1" onSubmit={(e) => { e.preventDefault(); onSubmit() }}>
      <input
        autoFocus
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') onCancel() }}
        className="h-7 min-w-0 flex-1 rounded-md bg-sunken px-2 text-[12.5px] ring-1 ring-accent outline-none"
      />
      <button type="submit" className="h-7 rounded-md bg-accent px-2.5 text-[12px] font-medium text-white">Save</button>
    </form>
  )
}
