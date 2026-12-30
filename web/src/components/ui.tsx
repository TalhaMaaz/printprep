import clsx from 'clsx'
import { useEffect, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react'

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger'

export function Button({ variant = 'secondary', size = 'md', className, ...rest }:
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: 'sm' | 'md' }) {
  return (
    <button
      type="button"
      {...rest}
      className={clsx(
        'inline-flex items-center justify-center gap-1.5 rounded-lg font-medium whitespace-nowrap transition-[background,color,box-shadow,opacity] duration-150',
        'disabled:opacity-40 disabled:pointer-events-none',
        size === 'sm' ? 'h-7 px-2.5 text-[12px]' : 'h-8 px-3 text-[13px]',
        variant === 'primary' && 'bg-accent text-white hover:brightness-110 active:brightness-95 shadow-[inset_0_1px_0_rgba(255,255,255,.15)]',
        variant === 'secondary' && 'bg-elevated text-text ring-1 ring-line-strong hover:bg-sunken',
        variant === 'ghost' && 'text-muted hover:bg-sunken hover:text-text',
        variant === 'danger' && 'bg-danger/10 text-danger hover:bg-danger/15',
        className,
      )}
    />
  )
}

export function IconButton({ label, active, className, children, ...rest }:
  ButtonHTMLAttributes<HTMLButtonElement> & { label: string; active?: boolean; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...rest}
      className={clsx(
        'inline-flex size-8 items-center justify-center rounded-lg transition-colors duration-150 disabled:opacity-40',
        active ? 'bg-accent-soft text-accent' : 'text-muted hover:bg-sunken hover:text-text',
        className,
      )}
    >
      {children}
    </button>
  )
}

export function Segmented<T extends string>({ value, options, onChange, size = 'md', className }: {
  value: T
  options: { value: T; label: ReactNode; title?: string }[]
  onChange: (v: T) => void
  size?: 'sm' | 'md'
  className?: string
}) {
  return (
    <div role="radiogroup" className={clsx('inline-flex rounded-lg bg-sunken p-0.5', className)}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          title={o.title}
          onClick={() => onChange(o.value)}
          className={clsx(
            'flex-1 rounded-md px-2.5 font-medium whitespace-nowrap transition-all duration-150',
            size === 'sm' ? 'h-6 text-[11.5px]' : 'h-7 text-[12.5px]',
            o.value === value ? 'bg-elevated text-text shadow-[0_1px_2px_rgba(0,0,0,.12)] ring-1 ring-line' : 'text-muted hover:text-text',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={clsx(
        'relative h-[18px] w-[30px] shrink-0 rounded-full transition-colors duration-200',
        checked ? 'bg-accent' : 'bg-line-strong',
      )}
    >
      <span
        className={clsx(
          'absolute top-[2px] left-[2px] size-[14px] rounded-full bg-white shadow transition-transform duration-200',
          checked && 'translate-x-[12px]',
        )}
      />
    </button>
  )
}

export function Modal({ open, onClose, children, className, labelledBy }: {
  open: boolean; onClose: () => void; children: ReactNode; className?: string; labelledBy?: string
}) {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, onClose])
  if (!open) return null
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center" role="dialog" aria-modal aria-labelledby={labelledBy}>
      <div className="anim-fade absolute inset-0 bg-black/40 backdrop-blur-[2px]" onClick={onClose} />
      <div className={clsx('anim-pop relative w-full rounded-t-2xl bg-panel shadow-pop ring-1 ring-line sm:max-w-md sm:rounded-2xl', className)}>
        {children}
      </div>
    </div>
  )
}

/** Anchored popover: click-outside / Escape to close. */
export function Popover({ open, onClose, children, align = 'end', className }: {
  open: boolean; onClose: () => void; children: ReactNode; align?: 'start' | 'end'; className?: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const down = (e: PointerEvent) => {
      const el = ref.current
      // ignore clicks on the trigger (it toggles itself) and inside the popover
      if (el && !el.contains(e.target as Node) && !el.parentElement?.contains(e.target as Node)) onClose()
    }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }
    document.addEventListener('pointerdown', down, true)
    window.addEventListener('keydown', key, true)
    return () => {
      document.removeEventListener('pointerdown', down, true)
      window.removeEventListener('keydown', key, true)
    }
  }, [open, onClose])
  if (!open) return null
  return (
    <div
      ref={ref}
      role="menu"
      className={clsx(
        'anim-pop absolute top-full z-40 mt-1.5 min-w-56 overflow-hidden rounded-xl bg-elevated p-1 shadow-pop ring-1 ring-line-strong',
        align === 'end' ? 'right-0' : 'left-0',
        className,
      )}
    >
      {children}
    </div>
  )
}

export function MenuItem({ children, onClick, disabled, danger, hint, icon }: {
  children: ReactNode; onClick?: () => void; disabled?: boolean; danger?: boolean; hint?: ReactNode; icon?: ReactNode
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onClick}
      className={clsx(
        'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] transition-colors disabled:opacity-35',
        danger ? 'text-danger hover:bg-danger/10' : 'text-text hover:bg-accent hover:text-white',
        'group',
      )}
    >
      {icon && <span className="flex size-4 items-center justify-center text-muted group-hover:text-white/90">{icon}</span>}
      <span className="flex-1 truncate">{children}</span>
      {hint && <span className="text-[11px] text-faint group-hover:text-white/70">{hint}</span>}
    </button>
  )
}

export function MenuLabel({ children }: { children: ReactNode }) {
  return <div className="px-2.5 pt-2 pb-1 text-[10.5px] font-semibold tracking-[0.06em] text-faint uppercase">{children}</div>
}

export function MenuSep() {
  return <div className="my-1 h-px bg-line" />
}

export function Spinner({ className }: { className?: string }) {
  return (
    <svg className={clsx('animate-spin', className ?? 'size-4')} viewBox="0 0 24 24" fill="none" aria-hidden>
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity=".2" strokeWidth="2.5" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
    </svg>
  )
}

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="rounded border border-line-strong bg-sunken px-1 font-mono text-[10.5px] text-muted">{children}</kbd>
  )
}
