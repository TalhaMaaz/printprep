import { useEffect, useState } from 'react'
import { api } from '../lib/api'

// On the server backend an image address can go straight into <img src>. In the
// in-browser build the picture is made on the device, so it is turned into a
// blob: URL first. Shared cache, oldest dropped first.
const cache = new Map<string, Promise<string>>()
const LIMIT = 500

function objectUrl(url: string): Promise<string> {
  let p = cache.get(url)
  if (p) { cache.delete(url); cache.set(url, p); return p }
  p = api.loadImage(url).then((b) => URL.createObjectURL(b))
  p.catch(() => cache.delete(url))
  cache.set(url, p)
  while (cache.size > LIMIT) {
    const [k, old] = cache.entries().next().value as [string, Promise<string>]
    cache.delete(k)
    // let anything still showing it finish first
    old.then((u) => setTimeout(() => URL.revokeObjectURL(u), 60_000)).catch(() => undefined)
  }
  return p
}

/** `<img src>` value for an image address (null while it is being made). */
export function useImageSrc(url: string | null): string | null {
  const [src, setSrc] = useState<string | null>(api.isLocal ? null : url)
  useEffect(() => {
    if (!url) { setSrc(null); return }
    if (!api.isLocal) { setSrc(url); return }
    let live = true
    objectUrl(url).then((u) => { if (live) setSrc(u) }).catch(() => undefined)
    return () => { live = false }
  }, [url])
  return src
}
