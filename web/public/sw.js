// Impulse's service worker: notifications for Chat (issue #172), and the start of the app kept on the phone.
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))

// The start of the app, kept on the phone (owner, 2026-12-08). The installed app waited about 1.5 seconds on black
// for the server while WhatsApp opened at once. Now its start (/) and the Chats list (/chats) are answered from the
// last copy the server sent, and the server's answer is kept behind it for the next start. The page carries the
// time it was made, so the app asks again at once for anything older (web/src/lib/boot.ts).
//
// Only those two pages: a chat opened at launch has the list beneath it, and an iPhone pictures that list for its
// swipe back, which must be the server's current one (src/web/boot.ts). Never the API, a file of a person's or the
// live stream. A kept page is one person's data, and the worker cannot tell who is signed in, so it is dropped when
// the sign-in page opens and whenever the server answers the start with anything but a page (a redirect, an error).
// Files of the app are kept too, by build: a new build drops the old ones, and a file the server no longer has drops
// the kept pages, so a page from an old build never strands the app. Anything that goes wrong here falls back to the
// server, as if there were no worker.
const PAGES = 'impulse-pages-v1'
const FILES = 'impulse-files-v1'
const FROM_PHONE = ['/', '/chats']
const BUILD = '/__impulse-build'

const dropPages = () => caches.delete(PAGES)

self.addEventListener('fetch', (e) => {
  const req = e.request
  if (req.method !== 'GET') return
  let url
  try {
    url = new URL(req.url)
  } catch {
    return
  }
  if (url.origin !== self.location.origin) return
  if (req.mode === 'navigate') {
    if (/^\/(signin|start)\/?$/.test(url.pathname)) return void e.waitUntil(dropPages().catch(() => {}))
    if (!FROM_PHONE.includes(url.pathname) || url.search) return
    e.respondWith(page(e, url.pathname).catch(() => fetch(req)))
    return
  }
  if (/^\/(assets|fonts)\//.test(url.pathname)) e.respondWith(file(req).catch(() => fetch(req)))
})

async function page(e, path) {
  const cache = await caches.open(PAGES)
  const kept = await cache.match(path)
  const fresh = fetch(e.request).then(async (r) => {
    if (r.status === 200 && r.type === 'basic' && /^text\/html/.test(r.headers.get('content-type') || '')) await keep(cache, path, r.clone())
    else await dropPages()
    return r
  })
  if (!kept) return fresh
  // No network leaves the kept page as it is.
  e.waitUntil(fresh.catch(() => {}))
  return kept
}

/** Keeps a page, and drops the files of the build before it when its build is new. */
async function keep(cache, path, r) {
  const html = await r.clone().text()
  const build = (/<meta name="impulse-build" content="([^"]*)"/.exec(html) || [])[1] || ''
  const was = await cache.match(BUILD)
  if (!was || (await was.text()) !== build) {
    await caches.delete(FILES)
    await cache.put(BUILD, new Response(build))
  }
  await cache.put(path, r)
}

async function file(req) {
  const cache = await caches.open(FILES)
  const kept = await cache.match(req)
  if (kept) return kept
  const r = await fetch(req)
  if (r.status === 200 && r.type === 'basic') await cache.put(req, r.clone())
  else if (r.status === 404 && new URL(req.url).pathname.startsWith('/assets/')) await dropPages()
  return r
}

// A message from Impulse. iOS shows every push received (the server sends none while the chat is open).
self.addEventListener('push', (e) => {
  let n = {}
  try {
    n = e.data ? e.data.json() : {}
  } catch {
    n = { body: e.data ? e.data.text() : '' }
  }
  const title = n.title || 'Impulse'
  const url = n.url || '/chat'
  e.waitUntil(
    (async () => {
      // The number on the icon, where the phone shows one.
      if (self.navigator.setAppBadge) await (typeof n.badge === 'number' ? self.navigator.setAppBadge(n.badge) : self.navigator.setAppBadge()).catch(() => {})
      await self.registration.showNotification(title, {
        body: n.body || 'New message',
        icon: '/brand/icon-192.png',
        badge: '/brand/icon-192.png',
        tag: n.tag || 'impulse',
        // A new message under the same tag alerts again, as a messenger does.
        renotify: true,
        // Android and computers show a button under it, as WhatsApp's (issue #242); an iPhone shows none.
        actions: [{ action: 'read', title: 'Mark as read' }],
        data: { url },
      })
    })(),
  )
})

// Tapping it opens the chat: the app's window if it is open, else a new one. "Mark as read" reads the chat
// without opening anything, and sets the icon's number to what is still unread.
self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  const url = (e.notification.data && e.notification.data.url) || '/chat'
  if (e.action === 'read') {
    const m = /^\/chat\/([^/?#]+)/.exec(url)
    const post = (path, body) => fetch(path, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    e.waitUntil(
      (async () => {
        await post('/api/chat/read', m ? { thread: decodeURIComponent(m[1]) } : {}).catch(() => {})
        // The count alone, as the app's own badge reads it (muted and archived chats left out on the server).
        const r = await fetch('/api/chat/unread', { credentials: 'include' }).catch(() => undefined)
        const d = r && r.ok ? await r.json().catch(() => undefined) : undefined
        const left = d && typeof d.unread === 'number' ? d.unread : undefined
        if (self.navigator.setAppBadge && left !== undefined) await (left ? self.navigator.setAppBadge(left) : self.navigator.clearAppBadge()).catch(() => {})
      })(),
    )
    return
  }
  e.waitUntil(
    (async () => {
      const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      for (const c of all) {
        if (new URL(c.url).origin === self.location.origin) {
          await c.focus()
          if ('navigate' in c && !c.url.endsWith(url)) await c.navigate(url).catch(() => {})
          return
        }
      }
      await self.clients.openWindow(url)
    })(),
  )
})

// The push service replaced the subscription: hand the new one to the server.
self.addEventListener('pushsubscriptionchange', (e) => {
  e.waitUntil(
    (async () => {
      const old = e.oldSubscription
      const key = old && old.options && old.options.applicationServerKey
      if (!key) return
      const sub = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
      await fetch('/api/push/subscribe', { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(sub.toJSON()) })
    })(),
  )
})
