import clsx from 'clsx'
import {
  Aperture, Blend, Brush, CircleDot, CloudSun, Contrast, Droplet, Eraser, Focus, Gauge, Grid3x3, Moon, Palette,
  PenLine, Pipette, RotateCcw, Ruler, Scan, Sparkle, Sparkles, Sun, SunMedium, Thermometer, Triangle, Waves,
  type LucideIcon,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { bookRecipe } from '../lib/edits'
import { DEFAULT_RECIPE, isDefault, SECTIONS, type Recipe } from '../lib/recipe'
import { pageRecipe, useStore, type ViewMode } from '../store'
import { ScopeSwitch } from './ControlPanel'
import { CopyPaste } from './PasteMenu'
import { PresetMenu } from './PresetMenu'
import { Segmented } from './ui'

/**
 * Phone editing, like the Photos app: a row of round tools, the chosen one is
 * adjusted with a single ruler you slide left and right. Switches (Auto,
 * Grayscale, Straighten, Black & white) flip on tap.
 */

const ICONS: Record<string, LucideIcon> = {
  exposure: Sun, brilliance: Sparkle, highlights: CloudSun, shadows: Moon, contrast: Contrast,
  brightness: SunMedium, black_point: CircleDot, saturation: Droplet, vibrance: Palette, warmth: Thermometer,
  tint: Pipette, sharpness: Triangle, definition: Focus, noise_reduction: Waves, vignette: Aperture,
  whiten_background: Eraser, line_darken: PenLine, despeckle: Brush,
}

type SliderTool = { kind: 'slider'; id: string; label: string; icon: LucideIcon; path: string[]; min: number; max: number; value: number; def: number }
type ToggleTool = { kind: 'toggle'; id: string; label: string; icon: LucideIcon; on: boolean; set: (on: boolean) => void }
type Tool = SliderTool | ToggleTool

function useTools(): Tool[] {
  const project = useStore((s) => s.project)!
  const current = useStore((s) => s.current)
  const scope = useStore((s) => s.scope)
  const setValue = useStore((s) => s.setRecipeValue)
  const recipe = scope === 'page' ? pageRecipe(project, current) : bookRecipe(project)
  const base: Recipe = scope === 'page' ? bookRecipe(project) : DEFAULT_RECIPE

  const tools: Tool[] = [
    { kind: 'toggle', id: 'auto', label: 'Auto', icon: Sparkles, on: recipe.auto_enhance, set: (v) => setValue(['auto_enhance'], v) },
  ]
  for (const sec of SECTIONS) {
    for (const d of sec.sliders) {
      tools.push({
        kind: 'slider', id: d.key, label: d.label, icon: ICONS[d.key] ?? Sun, path: [sec.key, d.key], min: d.min, max: d.max,
        value: (recipe[sec.key] as Record<string, number>)[d.key], def: (base[sec.key] as Record<string, number>)[d.key],
      })
    }
    if (sec.key === 'color') {
      tools.push({ kind: 'toggle', id: 'grayscale', label: 'Grayscale', icon: Blend, on: recipe.color.grayscale, set: (v) => setValue(['color', 'grayscale'], v) })
    }
  }
  const deskew = recipe.print.deskew === 'auto'
  tools.push({ kind: 'toggle', id: 'deskew', label: 'Straighten', icon: Ruler, on: deskew, set: (v) => setValue(['print', 'deskew'], v ? 'auto' : 'off') })
  const th = recipe.print.threshold
  tools.push({ kind: 'toggle', id: 'bw', label: 'Black & white', icon: Scan, on: th.enabled, set: (v) => setValue(['print', 'threshold', 'enabled'], v) })
  if (th.enabled) {
    tools.push({ kind: 'slider', id: 'th_block', label: 'Area', icon: Grid3x3, path: ['print', 'threshold', 'block'], min: 3, max: 151, value: th.block, def: 31 })
    tools.push({ kind: 'slider', id: 'th_offset', label: 'Sensitivity', icon: Gauge, path: ['print', 'threshold', 'offset'], min: -50, max: 50, value: th.offset, def: 10 })
  }
  return tools
}

/** Bottom dock on phones while the Adjust tab is open (replaces the bottom sheet). */
export function MobileDock() {
  const view = useStore((s) => s.view)
  const setView = useStore((s) => s.setView)
  const toView: Record<string, ViewMode> = { adjust: 'edit', crop: 'crop', layout: 'sheets' }
  // like the Crop / Print layout sheet: drag the handle down (or tap it) to tuck the
  // controls away and see more of the page; drag up or tap again to bring them back
  const [open, setOpen] = useState(true)
  const drag = useRef<{ y: number; moved: boolean } | null>(null)
  const handle = {
    onPointerDown: (e: React.PointerEvent) => {
      ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
      drag.current = { y: e.clientY, moved: false }
    },
    onPointerMove: (e: React.PointerEvent) => {
      const d = drag.current
      if (!d) return
      const dy = e.clientY - d.y
      if (Math.abs(dy) > 24 && !d.moved) { d.moved = true; setOpen(dy < 0) }
    },
    onPointerUp: () => {
      if (drag.current && !drag.current.moved) setOpen((v) => !v) // a tap toggles
      drag.current = null
    },
  }
  return (
    <div className="shrink-0 rounded-t-2xl border-t border-line bg-panel pb-[env(safe-area-inset-bottom)] shadow-[0_-8px_30px_rgba(0,0,0,.25)]">
      <div role="button" tabIndex={0} aria-label={open ? 'Hide the controls' : 'Show the controls'} aria-expanded={open}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen((v) => !v) } }}
        {...handle} onPointerCancel={() => { drag.current = null }}
        className="flex h-6 cursor-grab touch-none items-center justify-center">
        <span className="h-1.5 w-10 rounded-full bg-line-strong" />
      </div>
      <div className="px-3">
        <Segmented className="w-full" value={view === 'edit' ? 'adjust' : view === 'crop' ? 'crop' : 'layout'}
          onChange={(t) => { setView(toView[t]); setOpen(true) }}
          options={[{ value: 'adjust', label: 'Adjust' }, { value: 'crop', label: 'Crop' }, { value: 'layout', label: 'Print layout' }]} />
      </div>
      {/* stays mounted while hidden, so the chosen tool is remembered */}
      <div className={open ? undefined : 'hidden'}><MobileAdjust /></div>
      {!open && <div className="h-2.5" />}
    </div>
  )
}

function MobileAdjust() {
  const project = useStore((s) => s.project)!
  const current = useStore((s) => s.current)
  const scope = useStore((s) => s.scope)
  const setValue = useStore((s) => s.setRecipeValue)
  const resetSection = useStore((s) => s.resetSection)
  const setLive = useStore((s) => s.setLive)
  const endLive = useStore((s) => s.endLive)
  const live = useStore((s) => s.live)
  const tools = useTools()
  const [selected, setSelected] = useState('exposure')
  const tool = tools.find((t) => t.id === selected && t.kind === 'slider') as SliderTool | undefined
    ?? (tools.find((t) => t.kind === 'slider') as SliderTool)
  const nothingToReset = scope === 'page' ? !project.pages[String(current)]?.override : isDefault(bookRecipe(project))

  // keep the chosen tool in view in the strip
  const strip = useRef<HTMLDivElement>(null)
  const first = useRef(true)
  useEffect(() => {
    const el = strip.current
    const btn = el?.querySelector<HTMLElement>(`[data-tool="${tool.id}"]`)
    if (!el || !btn) return
    // scroll only the strip (scrollIntoView could also move the page)
    el.scrollTo({ left: btn.offsetLeft - (el.clientWidth - btn.offsetWidth) / 2, behavior: first.current ? 'auto' : 'smooth' })
    first.current = false
  }, [tool.id])

  // the value being dragged right now (not saved until the finger lifts)
  const isLive = (t: SliderTool) => live !== null && live.path.join('.') === t.path.join('.')
  const valueOf = (t: SliderTool) => (isLive(t) ? (live!.value as number) : t.value)
  const value = valueOf(tool)
  const changed = value !== tool.def
  const shown = value > 0 && tool.min < 0 ? `+${value}` : String(value)
  const commit = (v: number) => {
    // back where it started (or a tap that moved nothing): no undo step, no save
    if (v === tool.value) { if (useStore.getState().live) useStore.setState({ live: null }); return }
    if (useStore.getState().live) endLive(v)
    else setValue(tool.path, v)
  }

  return (
    <div className="pt-2">
      <div className="flex items-center gap-1.5 px-3">
        <div className="min-w-0 flex-1"><ScopeSwitch /></div>
        <PresetMenu />
        <button type="button" onClick={() => resetSection('all')} disabled={nothingToReset} aria-label="Reset all edits"
          className="flex size-8 items-center justify-center rounded-lg text-muted hover:bg-sunken hover:text-text disabled:opacity-30">
          <RotateCcw className="size-3.5" />
        </button>
      </div>
      <div className="mt-1.5 flex items-center justify-between gap-2 pr-3 pl-1.5">
        <CopyPaste />
        <div className="flex items-baseline gap-2">
          <span className="text-[11px] font-semibold tracking-[0.08em] text-muted uppercase">{tool.label}</span>
          <button type="button" onClick={() => setValue(tool.path, tool.def)} disabled={!changed}
            title={changed ? 'Tap to reset' : undefined}
            className={clsx('tabular min-w-8 text-right text-[13px] font-semibold', changed ? 'text-accent' : 'text-text')}>
            {shown}
          </button>
        </div>
      </div>
      <Dial key={`${tool.id}:${scope}`} label={tool.label} value={tool.value} min={tool.min} max={tool.max} def={tool.def}
        onLive={(v) => setLive(tool.path, v)} onCommit={commit} />

      <div ref={strip} role="toolbar" aria-label="Adjustments"
        className="no-scrollbar relative flex snap-x gap-3 overflow-x-auto px-[calc(50%-24px)] pt-1 pb-3">
        {tools.map((t) => {
          const Icon = t.icon
          const active = t.kind === 'slider' && t.id === tool.id
          const v = t.kind === 'slider' ? valueOf(t) : 0
          const on = t.kind === 'toggle' ? t.on : v !== t.def
          return (
            <button key={t.id} type="button" data-tool={t.id} aria-label={t.label} aria-pressed={t.kind === 'toggle' ? t.on : active}
              onClick={() => (t.kind === 'toggle' ? t.set(!t.on) : setSelected(t.id))}
              className="flex w-12 shrink-0 snap-center flex-col items-center gap-1">
              <span className={clsx('relative flex size-11 items-center justify-center rounded-full transition-colors',
                active ? 'bg-text text-bg' : t.kind === 'toggle' && t.on ? 'bg-accent text-white' : 'bg-sunken text-text')}>
                {t.kind === 'slider' && <Ring value={v} min={t.min} max={t.max} def={t.def} active={active} />}
                <Icon className="size-[18px]" strokeWidth={1.75} />
              </span>
              <span className={clsx('w-16 truncate text-center text-[9.5px] leading-tight', active || on ? 'text-text' : 'text-muted')}>{t.label}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

/** Thin ring around a tool icon showing how far it is set (like Photos). */
function Ring({ value, min, max, def, active }: { value: number; min: number; max: number; def: number; active: boolean }) {
  if (value === def) return null
  const span = value > def ? max - def : def - min
  const frac = Math.min(1, Math.abs(value - def) / (span || 1))
  const r = 20.5
  const c = 2 * Math.PI * r
  return (
    <svg className="pointer-events-none absolute inset-0 -rotate-90" viewBox="0 0 44 44" aria-hidden>
      <circle cx="22" cy="22" r={r} fill="none" strokeWidth="2" className={active ? 'stroke-accent' : 'stroke-accent/80'}
        strokeDasharray={`${frac * c} ${c}`} transform={value < def ? 'scale(1,-1) translate(0,-44)' : undefined} strokeLinecap="round" />
    </svg>
  )
}

const PX_PER_UNIT = 3
const FRICTION = 0.0035 // momentum decay per ms (higher = stops sooner)
const RUBBER = 0.35 // how far the ruler follows past the ends

/**
 * Ruler that slides under a fixed centre mark, like Photos.
 * Smoothness: the ruler is moved by setting a CSS transform directly in
 * requestAnimationFrame (the GPU composites it), not through React. React only
 * hears about whole-number value changes (onLive, at most once a frame) and
 * the final value (onCommit) when the finger lifts or the glide ends.
 * Flicks keep gliding with friction, the ends stretch and spring back, and the
 * default value is a soft stop (with a tick on phones that can vibrate).
 */
export function Dial({ label, value, min, max, def, onLive, onCommit }: {
  label: string; value: number; min: number; max: number; def: number
  onLive: (v: number) => void; onCommit: (v: number) => void
}) {
  const ruler = useRef<HTMLDivElement>(null)
  const bar = useRef<SVGLineElement>(null)
  const pos = useRef(value) // continuous position (units), may overshoot the ends while stretching
  const sent = useRef(value) // last whole value reported
  const drag = useRef<{ x: number; p: number; samples: { t: number; x: number }[] } | null>(null)
  const anim = useRef(0)
  const lastTap = useRef(0)
  const cb = useRef({ onLive, onCommit })
  cb.current = { onLive, onCommit }
  const clampV = (v: number) => Math.min(max, Math.max(min, v))

  const paint = () => {
    const p = pos.current
    if (ruler.current) ruler.current.style.transform = `translate3d(${-(p - min) * PX_PER_UNIT}px,0,0)`
    if (bar.current) bar.current.setAttribute('x2', String((clampV(p) - min) * PX_PER_UNIT))
  }
  const report = (final: boolean) => {
    let v = Math.round(clampV(pos.current))
    if (Math.abs(pos.current - def) < 1) v = def
    if (v !== sent.current) {
      if (v === def) navigator.vibrate?.(6)
      sent.current = v
      if (!final) cb.current.onLive(v)
    }
    if (final) cb.current.onCommit(v)
  }

  // follow outside changes (reset, undo, another page) when the finger is off
  useEffect(() => {
    if (drag.current || anim.current) return
    pos.current = value
    sent.current = value
    paint()
  })
  useEffect(() => () => {
    if (anim.current) { cancelAnimationFrame(anim.current); anim.current = 0; report(true) }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const stop = () => { if (anim.current) cancelAnimationFrame(anim.current); anim.current = 0 }

  // after release: glide with friction, then spring back inside the ends
  const glide = (velocity: number) => {
    let v = velocity // units per ms
    let last = performance.now()
    const step = (now: number) => {
      const dt = Math.min(32, now - last)
      last = now
      const p = pos.current
      if (p < min || p > max) {
        // spring back from a stretched end
        const edge = p < min ? min : max
        pos.current = edge + (p - edge) * Math.pow(0.8, dt / 16)
        v = 0
        if (Math.abs(pos.current - edge) < 0.05) pos.current = edge
      } else {
        pos.current = p + v * dt
        v *= Math.exp(-FRICTION * dt)
        if (pos.current < min || pos.current > max) v = 0 // hit an end: stop and spring
      }
      paint()
      report(false)
      const settled = Math.abs(v) < 0.002 && pos.current >= min && pos.current <= max
      if (settled) { anim.current = 0; report(true); return }
      anim.current = requestAnimationFrame(step)
    }
    anim.current = requestAnimationFrame(step)
  }

  const down = (e: React.PointerEvent) => {
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    stop()
    const now = Date.now()
    if (now - lastTap.current < 300) { // double-tap resets
      lastTap.current = 0
      drag.current = null
      pos.current = def
      paint()
      sent.current = def
      cb.current.onCommit(def)
      return
    }
    lastTap.current = now
    drag.current = { x: e.clientX, p: pos.current, samples: [{ t: performance.now(), x: e.clientX }] }
  }
  const move = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d) return
    const raw = d.p - (e.clientX - d.x) / PX_PER_UNIT
    // stretch past the ends instead of stopping dead
    pos.current = raw < min ? min - (min - raw) * RUBBER : raw > max ? max + (raw - max) * RUBBER : raw
    const t = performance.now()
    d.samples.push({ t, x: e.clientX })
    if (d.samples.length > 6) d.samples.shift()
    if (!anim.current) {
      anim.current = requestAnimationFrame(() => { anim.current = 0; paint(); report(false) })
    }
  }
  const up = () => {
    const d = drag.current
    drag.current = null
    if (!d) return
    stop()
    // finger speed over the last ~100 ms, in units per ms (dragging left = up)
    const s = d.samples.filter((x) => performance.now() - x.t < 100)
    const a = s[0]
    const b = s[s.length - 1]
    const vel = a && b && b.t > a.t ? -(b.x - a.x) / (b.t - a.t) / PX_PER_UNIT : 0
    if (Math.abs(vel) > 0.05 || pos.current < min || pos.current > max) glide(vel)
    else { paint(); report(true) }
  }

  const key = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 10 : 1
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') { e.preventDefault(); onCommit(clampV(value - step)) }
    else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { e.preventDefault(); onCommit(clampV(value + step)) }
    else if (e.key === 'Home' || e.key === '0') { e.preventDefault(); onCommit(def) }
  }

  // ticks every 5 units, taller every 25 and at the default; drawn once per tool
  const ticks: number[] = []
  for (let t = Math.ceil(min / 5) * 5; t <= max; t += 5) ticks.push(t)
  const width = (max - min) * PX_PER_UNIT

  return (
    <div role="slider" tabIndex={0} aria-label={label} aria-valuemin={min} aria-valuemax={max} aria-valuenow={value}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onKeyDown={key}
      className="relative mx-auto h-11 w-full cursor-ew-resize touch-none overflow-hidden select-none"
      style={{ maskImage: 'linear-gradient(90deg, transparent, #000 22%, #000 78%, transparent)' }}>
      <div className="absolute top-0 bottom-0 left-1/2" style={{ width }}>
        <div ref={ruler} className="absolute inset-0 will-change-transform"
          style={{ transform: `translate3d(${-(value - min) * PX_PER_UNIT}px,0,0)` }}>
          <svg width={width} height="44" className="overflow-visible" aria-hidden>
            {ticks.map((t) => {
              const major = t % 25 === 0 || t === def
              const x = (t - min) * PX_PER_UNIT
              return <line key={t} x1={x} x2={x} y1={major ? 10 : 16} y2={major ? 34 : 28}
                className={t === def ? 'stroke-text' : 'stroke-line-strong'} strokeWidth={major ? 1.5 : 1} />
            })}
            <line ref={bar} x1={(def - min) * PX_PER_UNIT} x2={(value - min) * PX_PER_UNIT} y1="40" y2="40"
              className="stroke-accent" strokeWidth="2" strokeLinecap="round" />
          </svg>
        </div>
      </div>
      <div className="pointer-events-none absolute top-1 bottom-1 left-1/2 w-[2px] -translate-x-1/2 rounded-full bg-accent" />
    </div>
  )
}
