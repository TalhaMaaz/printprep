import { useEffect, useState } from 'react'
import { api, type Session } from '../lib/api'

let cached: Promise<Session> | null = null

/** Server session info (PIN, hosted mode), fetched once and shared. */
export function loadSession(force = false): Promise<Session> {
  if (!cached || force) {
    cached = api.session()
    cached.catch(() => { cached = null })
  }
  return cached
}

export function useSession(): Session | null {
  const [s, setS] = useState<Session | null>(null)
  useEffect(() => {
    let live = true
    loadSession().then((x) => { if (live) setS(x) }).catch(() => undefined)
    return () => { live = false }
  }, [])
  return s
}
