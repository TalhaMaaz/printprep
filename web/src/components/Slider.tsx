import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'

interface Props {
  label: string
  value: number
  min: number
  max: number
  defaultValue?: number
  hint?: string
  onChange: (v: number) => void
  disabled?: boolean
  /** value granularity (default 1) */
  step?: number
  /** unit suffix shown after the number, e.g. '°' */
  unit?: string
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/**
 * iOS-Photos-style slider.
 * - drag anywhere on the track (pointer events: mouse, pen, touch)
 * - bipolar ranges fill from the centre
 * - double-click (or double-tap) the slider to reset
 * - click the number to type a value
 * - arrow keys +/-1, Shift+arrow +/-10, Home/End/0 to reset
 */
export function Slider({ label, value, min, max, defaultValue = 0, hint, onChange, disabled, step = 1, unit = '' }: Props) {
  const snap = (v: number) => Number((Math.round(v / step) * step).toFixed(4))
  const decimals = step < 1 ? Math.max(0, -Math.floor(Math.log10(step))) : 0
  const shown = value.toFixed(decimals)
  const track = useRef<HTMLDivElement>(null)
  const [dragging, setDragging] = useState(false)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const lastTap = useRef(0)
  const bipolar = min < 0
  const changed = value !== defaultValue

  const fromClientX = (x: number) => {
    const el = track.current
    if (!el) return value
    const r = el.getBoundingClientRect()
    const t = clamp((x - r.left) / r.width, 0, 1)
    let v = snap(min + t * (max - min))
    // gentle detent at the default so it's easy to hit zero
    if (Math.abs(v - defaultValue) <= (max - min) * 0.012) v = defaultValue
    return v
  }

  const onPointerDown = (e: React.PointerEvent) => {
    if (disabled || e.button !== 0) return
    const now = Date.now()
    if (now - lastTap.current < 300) {
      onChange(defaultValue)
      lastTap.current = 0
      return
    }
    lastTap.current = now
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    setDragging(true)
    const v = fromClientX(e.clientX)
    if (v !== value) onChange(v)
  }
  const onPointerMove = (e: React.PointerEvent) => {
    if (!dragging) return
    const v = fromClientX(e.clientX)
    if (v !== value) onChange(v)
  }
  const endDrag = () => setDragging(false)

  const onKeyDown = (e: React.KeyboardEvent) => {
    const inc = (e.shiftKey ? 10 : 1) * step
    let v: number | null = null
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') v = snap(value + inc)
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') v = snap(value - inc)
    else if (e.key === 'Home' || e.key === '0' || e.key === 'Backspace') v = defaultValue
    else if (e.key === 'End') v = max
    if (v !== null) {
      e.preventDefault()
      e.stopPropagation()
      onChange(clamp(v, min, max))
    }
  }

  const pct = (v: number) => ((v - min) / (max - min)) * 100
  const zero = bipolar ? pct(0) : 0
  const pos = pct(value)
  const fillLeft = Math.min(zero, pos)
  const fillWidth = Math.abs(pos - zero)

  const commitDraft = () => {
    const n = Number(draft)
    if (draft.trim() !== '' && Number.isFinite(n)) onChange(clamp(snap(n), min, max))
    setEditing(false)
  }

  return (
    <div className={clsx('group select-none', disabled && 'opacity-40 pointer-events-none')} title={hint}>
      <div className="flex items-baseline justify-between pb-1.5">
        <span className={clsx('text-[12.5px] transition-colors', changed ? 'text-text' : 'text-muted')}>{label}</span>
        {editing ? (
          <NumberInput value={draft} onChange={setDraft} onCommit={commitDraft} onCancel={() => setEditing(false)} />
        ) : (
          <button
            type="button"
            tabIndex={-1}
            onClick={() => { setDraft(shown); setEditing(true) }}
            className={clsx(
              'tabular min-w-9 rounded px-1 text-right text-[12px] transition-colors hover:bg-sunken',
              changed ? 'text-accent' : 'text-faint',
            )}
          >
            {value > 0 && bipolar ? `+${shown}` : shown}{unit}
          </button>
        )}
      </div>
      <div
        ref={track}
        role="slider"
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        tabIndex={0}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onKeyDown={onKeyDown}
        onDoubleClick={() => onChange(defaultValue)}
        className="relative flex h-6 cursor-grab touch-none items-center outline-none active:cursor-grabbing"
      >
        <div className="relative h-[3px] w-full rounded-full bg-line-strong">
          {bipolar && <div className="absolute top-1/2 h-2 w-px -translate-y-1/2 bg-faint" style={{ left: `${zero}%` }} />}
          <div
            className={clsx('absolute h-full rounded-full', dragging ? 'bg-accent' : 'bg-accent/85')}
            style={{ left: `${fillLeft}%`, width: `${fillWidth}%` }}
          />
        </div>
        <div
          className={clsx(
            'absolute top-1/2 size-[15px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-[0_0_0_0.5px_rgba(0,0,0,.15),0_1px_3px_rgba(0,0,0,.3)] transition-transform',
            'group-focus-within:ring-2 group-focus-within:ring-accent/50',
            dragging ? 'scale-115' : 'group-hover:scale-105',
          )}
          style={{ left: `${pos}%` }}
        />
      </div>
    </div>
  )
}

function NumberInput({ value, onChange, onCommit, onCancel }: {
  value: string; onChange: (v: string) => void; onCommit: () => void; onCancel: () => void
}) {
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => { ref.current?.select() }, [])
  return (
    <input
      ref={ref}
      autoFocus
      inputMode="numeric"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onBlur={onCommit}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') onCommit()
        if (e.key === 'Escape') onCancel()
      }}
      className="tabular w-12 rounded bg-sunken px-1 text-right text-[12px] text-text outline-none ring-1 ring-accent"
    />
  )
}
