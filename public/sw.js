/* Riftvault service worker: app instalable y uso sin conexión */
const VERSION = 'rv-2'
const SHELL = `${VERSION}-shell`
const IMAGES = `${VERSION}-img`
const MAX_IMAGES = 1500

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(['./', './index.html', './manifest.webmanifest', './icon-192.png'])).then(() => self.skipWaiting()))
})

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('message', (e) => {
  if (e.data?.type !== 'precache') return
  const urls = (e.data.urls || []).filter((u) => new URL(u).origin === location.origin)
  e.waitUntil(
    caches.open(SHELL).then((c) =>
      Promise.all(urls.map((u) => c.match(u, { ignoreVary: true }).then((hit) => hit || c.add(u).catch(() => {})))),
    ),
  )
})

async function trim(cache, max) {
  const keys = await cache.keys()
  for (let i = 0; i < keys.length - max; i++) await cache.delete(keys[i])
}

self.addEventListener('fetch', (e) => {
  const req = e.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)

  // Imágenes de cartas (otros dominios): cache-first
  if (req.destination === 'image' && url.origin !== location.origin) {
    e.respondWith(
      caches.open(IMAGES).then(async (c) => {
        const hit = await c.match(req, { ignoreVary: true })
        if (hit) return hit
        const res = await fetch(req)
        if (res.ok || res.type === 'opaque') {
          c.put(req, res.clone())
          trim(c, MAX_IMAGES)
        }
        return res
      }),
    )
    return
  }

  if (url.origin !== location.origin) return

  // Navegación: red primero, caché si no hay conexión
  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req)
        .then((res) => {
          caches.open(SHELL).then((c) => c.put('./index.html', res.clone()))
          return res
        })
        .catch(() => caches.match('./index.html', { ignoreVary: true })),
    )
    return
  }

  // Assets con hash: cache-first. Datos (cards/prices.json): stale-while-revalidate
  const immutable = url.pathname.includes('/assets/')
  e.respondWith(
    caches.open(SHELL).then(async (c) => {
      const hit = await c.match(req, { ignoreVary: true })
      if (hit && immutable) return hit
      const net = fetch(req)
        .then((res) => {
          if (res.ok) c.put(req, res.clone())
          return res
        })
        .catch(() => hit)
      return hit || net
    }),
  )
})
