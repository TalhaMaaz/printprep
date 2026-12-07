// PrintPrep offline support (in-browser build only; registered from main.tsx).
// Every file of the app is downloaded on the first visit (the list below is filled in by
// the build), so it then works with no internet at all. The files have content hashes in
// their names, so they can be served from the cache forever; the page itself is fetched
// fresh when online, which is how updates arrive.
const CACHE = 'printprep-1796646431292'
const SHELL = ["./","./manifest.webmanifest","./icons/icon-192.png","./icons/icon-512.png","./icons/apple-touch-icon.png","./assets/index-Dh1S4kHy.css","./assets/index-6ekXdZ5z.js","./assets/cv-BXAVxrtM.js","./assets/exporter-B1FDKODQ.js","./assets/pipeline-CYUGXmso.js","./assets/__vite-browser-external-Ckx8KI8k.js","./assets/mupdf-wasm-Cl33UkGy.wasm","./assets/worker-DqrY6XMA.js"]

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)))
  self.skipWaiting()
})

self.addEventListener('activate', (e) => {
  // keep the previous version's files too: a page that was already open still asks for them
  e.waitUntil(caches.keys()
    .then((keys) => {
      const old = keys.filter((k) => k.startsWith('printprep-') && k !== CACHE).sort()
      return Promise.all(old.slice(0, -1).map((k) => caches.delete(k)))
    })
    .then(() => self.clients.claim()))
})

self.addEventListener('fetch', (e) => {
  const req = e.request
  const url = new URL(req.url)
  if (req.method !== 'GET' || url.origin !== self.location.origin) return
  if (req.mode === 'navigate') {
    // newest app when online, the cached one when offline
    e.respondWith(fetch(req)
      .then((r) => { const copy = r.clone(); caches.open(CACHE).then((c) => c.put('./', copy)); return r })
      .catch(() => caches.match('./')))
    return
  }
  e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((r) => {
    if (r.ok && (url.pathname.includes('/assets/') || url.pathname.includes('/icons/'))) {
      const copy = r.clone()
      caches.open(CACHE).then((c) => c.put(req, copy))
    }
    return r
  })))
})
