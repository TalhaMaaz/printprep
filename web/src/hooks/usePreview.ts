import { useEffect, useRef, useState } from 'react'
import { api } from '../lib/api'

/**
 * Latest-wins image loader for slider drags.
 *
 * At most ONE request is in flight. While it runs, newer URLs just replace a
 * single "pending" slot; when the request lands, the newest pending URL is
 * fetched next. So the preview never queues stale frames, yet always converges
 * on the final slider value. Switching to a different page (key) aborts the
 * in-flight request immediately. The previous image stays on screen until the
 * next one is decoded, so there is no flicker.
 */
export function usePreview(url: string | null, key: string) {
  const [src, setSrc] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const st = useRef({
    inflight: null as null | { url: string; key: string; ctrl: AbortController },
    pending: null as null | string,
    objectUrl: null as string | null,
    shownKey: '',
    alive: true,
  })

  useEffect(() => {
    const s = st.current
    s.alive = true
    return () => {
      s.alive = false
      s.inflight?.ctrl.abort()
      if (s.objectUrl) URL.revokeObjectURL(s.objectUrl)
    }
  }, [])

  useEffect(() => {
    const s = st.current
    if (!url) return

    const run = async (u: string) => {
      const ctrl = new AbortController()
      s.inflight = { url: u, key, ctrl }
      setLoading(true)
      try {
        const blob = await api.loadImage(u, ctrl.signal)
        const obj = URL.createObjectURL(blob)
        const img = new Image()
        img.src = obj
        // pre-decode to avoid flicker, but never wait long: background tabs
        // can defer decode() indefinitely
        await Promise.race([img.decode().catch(() => undefined), new Promise((r) => setTimeout(r, 150))])
        if (!s.alive || ctrl.signal.aborted) {
          URL.revokeObjectURL(obj)
          return
        }
        const old = s.objectUrl
        s.objectUrl = obj
        s.shownKey = key
        setSrc(obj)
        setError(null)
        if (old) setTimeout(() => URL.revokeObjectURL(old), 1000)
      } catch (e) {
        if ((e as Error).name !== 'AbortError' && s.alive) setError((e as Error).message)
      } finally {
        if (s.inflight?.ctrl === ctrl) s.inflight = null
        const next = s.pending
        s.pending = null
        if (s.alive && next && next !== u) run(next)
        else if (s.alive && !s.inflight) setLoading(false)
      }
    }

    // a request cancelled by an unmount (React may remount right away) no longer counts
    if (s.inflight?.ctrl.signal.aborted) { s.inflight = null; s.pending = null }
    if (s.inflight) {
      if (s.inflight.key !== key) {
        // different page: drop the stale request right away
        s.inflight.ctrl.abort()
        s.inflight = null
        s.pending = null
        run(url)
      } else if (s.inflight.url !== url) {
        s.pending = url
      }
    } else {
      run(url)
    }
  }, [url, key])

  return { src, loading, error, isCurrentKey: st.current.shownKey === key }
}

export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return v
}
