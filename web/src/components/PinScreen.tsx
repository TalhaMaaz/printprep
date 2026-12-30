import { Lock } from 'lucide-react'
import { useState } from 'react'
import { api } from '../lib/api'
import { Button } from './ui'

export function PinScreen({ onDone, hosted = false }: { onDone: () => void; hosted?: boolean }) {
  const [pin, setPin] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setErr(null)
    try {
      await api.auth(pin)
      onDone()
    } catch (e) {
      setErr((e as { status?: number }).status === 429 ? 'Too many wrong tries. Wait 15 minutes.' : hosted ? 'Wrong password' : 'Wrong PIN')
      setPin('')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flex h-full items-center justify-center px-6">
      <form onSubmit={submit} className="anim-pop w-full max-w-xs space-y-4 text-center">
        <div className="mx-auto flex size-12 items-center justify-center rounded-full bg-accent-soft text-accent"><Lock className="size-5" /></div>
        <div>
          <h1 className="text-[16px] font-semibold">PrintPrep</h1>
          <p className="text-[12.5px] text-muted">{hosted ? 'Enter the password you were given' : 'Enter the PIN shown when PrintPrep was started'}</p>
        </div>
        {hosted ? (
          <input autoFocus type="password" autoComplete="current-password" value={pin} onChange={(e) => setPin(e.target.value)}
            aria-label="Password" className="h-11 w-full rounded-xl bg-panel px-3 text-center text-[15px] ring-1 ring-line outline-none focus:ring-accent" />
        ) : (
          <input autoFocus inputMode="numeric" autoComplete="off" value={pin} onChange={(e) => setPin(e.target.value)}
            aria-label="PIN" className="tabular h-11 w-full rounded-xl bg-panel text-center text-[18px] tracking-[0.3em] ring-1 ring-line outline-none focus:ring-accent" />
        )}
        {err && <div className="text-[12.5px] text-danger">{err}</div>}
        <Button type="submit" variant="primary" className="h-10 w-full" disabled={!pin || busy}>Unlock</Button>
      </form>
    </div>
  )
}
