// Impulse's service worker: notifications for Chat (issue #172), nothing else. It has no fetch handler, so it
// never serves a page or a file: the app always comes from the server, fresh.
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))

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
